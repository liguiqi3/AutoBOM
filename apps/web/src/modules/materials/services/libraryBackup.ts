import { createHash } from 'node:crypto'

import { APIError } from 'payload'
import type { Payload } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { recordAudit } from '@/modules/platform'

import { createLibrary } from './libraries'
import {
  captureLibrarySnapshot,
  writeLibrarySnapshotContents,
  type LibrarySnapshot,
  type SnapshotAlias,
  type SnapshotMaterial,
  type SnapshotParameter,
} from './libraryRevisions'

// 物料库的备份与恢复（清单第 208 节，数据自服务）：把一个账号自己建的私有库整体导出成一份 JSON 备份，
// 之后可以再恢复成新的私有库（不覆盖现有库）。备份里是名称、说明与每只物料的完整数据（物料、参数、别名）：
// 恢复时按备份内容算出摘要记在库的 content_hash 上，同一份备份再恢复一次会跳过（幂等）；同名但内容不同的库
// 自动加序号（名称 (2)）避免覆盖。只含自己建立的私有库；系统库与共享给自己的库不在备份里

export const LIBRARY_BACKUP_FORMAT = 'autobom-material-libraries-backup'
export const LIBRARY_BACKUP_VERSION = 1
export const LIBRARY_BACKUP_MAX_LIBRARIES = 50
export const LIBRARY_BACKUP_MAX_MATERIALS = 20_000
export const LIBRARY_BACKUP_MAX_ROWS = 50_000
export const LIBRARY_BACKUP_MAX_BYTES = 20 * 1024 * 1024

export const LIBRARY_BACKUP_INVALID = '备份文件格式不对：不是 AutoBOM 物料库备份（format / version / libraries 不匹配）。'
export const LIBRARY_BACKUP_TOO_LARGE = '备份文件过大：最多 50 个物料库、每个库 20,000 只物料，文件不超过 20 MB。'
export const LIBRARY_BACKUP_FAILED = '恢复物料库备份失败：写入物料库数据时出错。'

export type LibraryBackupEntry = {
  name: string
  description: string
  revision: number
  materialCount: number
  digest: string
  materials: SnapshotMaterial[]
  parameters: SnapshotParameter[]
  aliases: SnapshotAlias[]
}

export type LibraryBackup = {
  format: typeof LIBRARY_BACKUP_FORMAT
  version: typeof LIBRARY_BACKUP_VERSION
  exportedAt: string
  libraries: LibraryBackupEntry[]
}

export type LibraryBackupRestoreItem = {
  name: string
  originalName: string
  action: 'restored' | 'skipped' | 'failed'
  libraryId?: string
  revision?: number
  materialCount?: number
  message?: string
}

export type LibraryBackupRestoreResult = {
  restored: number
  skipped: number
  failed: number
  libraries: LibraryBackupRestoreItem[]
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const textField = (value: unknown, max: number): string | null => {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  return text.length <= max ? text : null
}

const numberOrNull = (value: unknown): number | string | null => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.length <= 60) return value
  return null
}

const LIFECYCLE = new Set(['active', 'trial', 'eol', 'unknown'])
const PROCESS = new Set(['smt', 'mi', 'ri', 'ai', 'rivet', 'other', 'unknown'])
const COST_BASIS = new Set(['split', 'no-rule', 'placeholder', 'none'])
const ALIAS_TYPES = new Set(['manufacturerPN', 'supplierPN', 'customerPN', 'legacyName'])

const sanitizeSnapshot = (raw: unknown): { snapshot: LibrarySnapshot; errors: string[] } => {
  const errors: string[] = []
  const record = asRecord(raw)
  const rawMaterials = Array.isArray(record.materials) ? record.materials : null
  const rawParams = Array.isArray(record.parameters) ? record.parameters : []
  const rawAliases = Array.isArray(record.aliases) ? record.aliases : []
  if (!rawMaterials) return { snapshot: { materials: [], parameters: [], aliases: [] }, errors: ['备份里的物料列表不是数组。'] }
  if (rawMaterials.length > LIBRARY_BACKUP_MAX_MATERIALS) return { snapshot: { materials: [], parameters: [], aliases: [] }, errors: ['物料数量超过上限。'] }
  if (rawParams.length > LIBRARY_BACKUP_MAX_ROWS || rawAliases.length > LIBRARY_BACKUP_MAX_ROWS) {
    return { snapshot: { materials: [], parameters: [], aliases: [] }, errors: ['参数或别名数量超过上限。'] }
  }

  const codes = new Set<string>()
  const materials: SnapshotMaterial[] = []
  for (const item of rawMaterials) {
    const row = asRecord(item)
    const materialCode = textField(row.materialCode, 120)
    const normalizedName = textField(row.normalizedName, 500)
    if (!materialCode || !normalizedName) {
      errors.push('有物料的编码或名称为空。')
      continue
    }
    if (codes.has(materialCode)) {
      errors.push(`物料编码重复：${materialCode}。`)
      continue
    }
    codes.add(materialCode)
    const opt = (key: string, max = 500) => {
      const value = textField(row[key], max)
      if (value === null) errors.push(`物料 ${materialCode} 的字段 ${key} 不合法。`)
      return value || null
    }
    const lifecycle = textField(row.lifecycleStatus, 20)
    const processCategory = textField(row.processCategory, 20)
    const costBasis = textField(row.costBasis, 20)
    materials.push({
      materialCode,
      legacyCode: opt('legacyCode', 120),
      normalizedName,
      category: opt('category'),
      categoryNode: opt('categoryNode', 80),
      manufacturer: opt('manufacturer'),
      manufacturerRef: opt('manufacturerRef', 80),
      manufacturerPN: opt('manufacturerPN'),
      defaultPackage: opt('defaultPackage'),
      lifecycleStatus: lifecycle && LIFECYCLE.has(lifecycle) ? lifecycle : 'unknown',
      isActive: row.isActive !== false,
      processCategory: processCategory && PROCESS.has(processCategory) ? processCategory : null,
      packageFamily: opt('packageFamily'),
      processingFeeCodeRaw: opt('processingFeeCodeRaw'),
      processingFeeCodeKey: opt('processingFeeCodeKey'),
      libraryTotalCost: numberOrNull(row.libraryTotalCost),
      purchaseCost: numberOrNull(row.purchaseCost),
      costBasis: costBasis && COST_BASIS.has(costBasis) ? costBasis : null,
      costRuleVersion: opt('costRuleVersion', 120),
      costSplitRuleId: opt('costSplitRuleId', 120),
      costSplitFee: numberOrNull(row.costSplitFee),
      libraryOrder: numberOrNull(row.libraryOrder),
      // 导入任务编号不能跨部署带过去（目标库里可能没有那条任务）：恢复时一律置空
      sourceImportJob: null,
    })
  }

  const parameters: SnapshotParameter[] = []
  for (const item of rawParams) {
    const row = asRecord(item)
    const code = textField(row.materialCode, 120)
    if (!code || !codes.has(code)) continue
    const opt = (key: string, max = 300) => {
      const value = textField(row[key], max)
      return value || null
    }
    parameters.push({
      materialCode: code,
      category: opt('category'),
      package: opt('package'),
      packageKey: opt('packageKey'),
      capacitance: opt('capacitance'),
      resistance: opt('resistance'),
      tolerance: opt('tolerance'),
      voltage: opt('voltage'),
      power: opt('power'),
      inductance: opt('inductance'),
      frequency: opt('frequency'),
      temperature: opt('temperature'),
      extraParameters: row.extraParameters && typeof row.extraParameters === 'object' && !Array.isArray(row.extraParameters) ? (row.extraParameters as Record<string, unknown>) : null,
    })
  }

  const aliases: SnapshotAlias[] = []
  for (const item of rawAliases) {
    const row = asRecord(item)
    const code = textField(row.materialCode, 120)
    const aliasValue = textField(row.aliasValue, 300)
    if (!code || !codes.has(code) || !aliasValue) continue
    const aliasType = textField(row.aliasType, 40)
    aliases.push({
      materialCode: code,
      aliasType: aliasType && ALIAS_TYPES.has(aliasType) ? aliasType : 'manufacturerPN',
      aliasValue,
      vendorName: textField(row.vendorName, 300) || null,
      isPrimary: row.isPrimary === true,
    })
  }

  return { snapshot: { materials, parameters, aliases }, errors }
}

const digestOf = (name: string, description: string, snapshot: LibrarySnapshot): string =>
  createHash('sha256')
    .update(JSON.stringify({ name, description, materials: snapshot.materials, parameters: snapshot.parameters, aliases: snapshot.aliases }))
    .digest('hex')

const uniqueName = (wanted: string, taken: Set<string>): string => {
  if (!taken.has(wanted)) return wanted
  for (let index = 2; index < 10000; index += 1) {
    const suffix = ` (${index})`
    const candidate = `${wanted.slice(0, 60 - suffix.length).trimEnd()}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return `${wanted.slice(0, 48)}-${Date.now().toString(36)}`
}

export const exportLibrariesBackup = async (payload: Payload, input: { user: Actor }): Promise<{ backup: LibraryBackup; filename: string }> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  if (!can(input.user, 'libraries.own')) throw new APIError(deniedMessage('libraries.own'), 403)
  const { docs } = await payload.find({
    collection: 'material-libraries',
    where: { and: [{ owner: { equals: input.user.id } }, { kind: { equals: 'private' } }] },
    sort: 'name',
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const libraries: LibraryBackupEntry[] = []
  for (const doc of docs) {
    const row = doc as unknown as Record<string, unknown>
    const name = String(row.name ?? '').trim()
    const description = String(row.description ?? '').trim()
    const captured = await captureLibrarySnapshot(String(row.id))
    // 与恢复时用同一个归一函数：空串与 null 都归一成 null，导入任务编号不带（不能跨部署），两边的摘要才一致
    const snapshot = sanitizeSnapshot({ materials: captured.materials, parameters: captured.parameters, aliases: captured.aliases }).snapshot
    libraries.push({
      name,
      description,
      revision: typeof row.revision === 'number' ? row.revision : 1,
      materialCount: typeof row.materialCount === 'number' ? row.materialCount : snapshot.materials.length,
      digest: digestOf(name, description, snapshot),
      ...snapshot,
    })
  }
  const backup: LibraryBackup = {
    format: LIBRARY_BACKUP_FORMAT,
    version: LIBRARY_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    libraries,
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  return { backup, filename: `autobom-material-libraries-${stamp}.json` }
}

export const restoreLibrariesBackup = async (
  payload: Payload,
  input: { user: Actor; backup: unknown; filename?: string },
): Promise<LibraryBackupRestoreResult> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  if (!can(input.user, 'libraries.own')) throw new APIError(deniedMessage('libraries.own'), 403)
  const root = asRecord(input.backup)
  if (root.format !== LIBRARY_BACKUP_FORMAT || root.version !== LIBRARY_BACKUP_VERSION || !Array.isArray(root.libraries)) {
    throw new APIError(LIBRARY_BACKUP_INVALID, 422)
  }
  if (root.libraries.length > LIBRARY_BACKUP_MAX_LIBRARIES) throw new APIError(LIBRARY_BACKUP_TOO_LARGE, 422)

  const owned = await payload.find({
    collection: 'material-libraries',
    where: { and: [{ owner: { equals: input.user.id } }, { kind: { equals: 'private' } }] },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const existingDocs = owned.docs as unknown as Array<Record<string, unknown>>
  const hashes = new Set(existingDocs.map((doc) => String(doc.contentHash ?? '')).filter(Boolean))
  const takenNames = new Set(existingDocs.map((doc) => String(doc.name ?? '').trim()))

  const items: LibraryBackupRestoreItem[] = []
  for (const rawLib of root.libraries) {
    const lib = asRecord(rawLib)
    const rawName = textField(lib.name, 61) ?? textField(lib.name, 60)
    const name = textField(lib.name, 60)?.trim() ?? ''
    const description = textField(lib.description ?? '', 500) ?? ''
    if (!name || rawName === null || name.length === 0) {
      items.push({ name: String(lib.name ?? ''), originalName: String(lib.name ?? ''), action: 'failed', message: '物料库名称为空或超过 60 个字符。' })
      continue
    }
    const { snapshot, errors } = sanitizeSnapshot({ materials: lib.materials, parameters: lib.parameters, aliases: lib.aliases })
    if (errors.length > 0) {
      items.push({ name, originalName: name, action: 'failed', message: errors[0] })
      continue
    }
    const digest = digestOf(name, description, snapshot)
    if (hashes.has(digest)) {
      items.push({ name, originalName: name, action: 'skipped', materialCount: snapshot.materials.length, message: '同一个备份已经恢复过了。' })
      continue
    }
    const finalName = uniqueName(name, takenNames)
    let createdId = ''
    try {
      const library = await createLibrary(payload, { user: input.user, name: finalName, description })
      createdId = String(library.id)
      const revision = 2
      const total = snapshot.materials.length
      const added = snapshot.materials.map((item) => item.materialCode)
      const summary = {
        total,
        added: total,
        changed: 0,
        unchanged: 0,
        removed: 0,
        changes: { added: added.slice(0, 100), changed: [], removed: [] },
        ...(added.length > 100 ? { truncated: true } : {}),
      }
      const pool = getDbPool()
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await writeLibrarySnapshotContents(client, createdId, snapshot)
        await client.query(
          'UPDATE material_libraries SET revision = $1, material_count = $2, content_hash = $3, last_import_job_id = NULL, updated_at = now() WHERE id = $4',
          [revision, total, digest, createdId],
        )
        await client.query(
          `INSERT INTO material_library_revisions (id, library_id, revision, kind, restored_from, import_job_id, source_hash, source_filename, summary, snapshot, created_by_id, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, 'import', NULL, NULL, $3, $4, $5::jsonb, $6::jsonb, $7, now(), now())`,
          [createdId, revision, digest, input.filename || 'material-libraries-backup.json', JSON.stringify(summary), JSON.stringify(snapshot), input.user.id ? String(input.user.id) : null],
        )
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        await payload.delete({ collection: 'material-libraries', id: createdId, overrideAccess: true }).catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
      await recordAudit(payload, {
        actor: String(input.user.id ?? ''),
        module: 'materials',
        action: 'restore_library_backup',
        targetType: 'material-libraries',
        targetId: createdId,
        afterData: { revision, materialCount: total, source: 'backup' },
      }).catch(() => undefined)
      hashes.add(digest)
      takenNames.add(finalName)
      items.push({ name: finalName, originalName: name, action: 'restored', libraryId: createdId, revision, materialCount: total })
    } catch (error) {
      if (createdId) await payload.delete({ collection: 'material-libraries', id: createdId, overrideAccess: true }).catch(() => undefined)
      const message = error instanceof APIError ? error.message : LIBRARY_BACKUP_FAILED
      payload.logger.error({ err: error }, '[library-backup] restore failed')
      items.push({ name: finalName, originalName: name, action: 'failed', message })
    }
  }
  return {
    restored: items.filter((item) => item.action === 'restored').length,
    skipped: items.filter((item) => item.action === 'skipped').length,
    failed: items.filter((item) => item.action === 'failed').length,
    libraries: items,
  }
}
