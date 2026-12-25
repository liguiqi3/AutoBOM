// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { StoredFile, User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { type AdminImportJobData, processMaterialImport } from '@/modules/conversion'
import {
  LIBRARY_BACKUP_FORMAT,
  LIBRARY_BACKUP_INVALID,
  LIBRARY_BACKUP_VERSION,
  SYSTEM_MATERIAL_LIBRARY_ID,
  createLibrary,
  exportLibrariesBackup,
  restoreLibrariesBackup,
} from '@/modules/materials'
import { roleId } from '../helpers/roles'

// 物料库的备份与恢复（清单第 208 节，真实数据库）：把账号自己建的私有库整体导出成 JSON 备份（物料、参数、别名），
// 另一个账号恢复出同样的私有库（修订 2、修订记录与物料数据都在），同一份备份再恢复一次跳过，同名不同内容自动加序号
type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('物料库备份与恢复', () => {
  const stamp = Date.now().toString(36).toUpperCase()
  const marker = `int-backup-${stamp.toLowerCase()}`
  const pool = getDbPool()
  let payload: Payload
  let owner: Account
  let other: Account
  const libraryIds: string[] = []
  const userIds: string[] = []
  const jobIds: string[] = []
  const storedObjectKeys: string[] = []
  let dir = ''
  let ownerLibraryId = ''
  let backup: Awaited<ReturnType<typeof exportLibrariesBackup>>['backup']

  const account = async (role: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-${userIds.length + 1}@autobom.test`, password: PASSWORD, role, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    return { ...(await payload.findByID({ collection: 'users', id: String(user.id), depth: 0, overrideAccess: true })), collection: 'users' as const }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-library-backup-'))
    const role = await roleId(payload, 'user')
    owner = await account(role)
    other = await account(role)

    const library = await createLibrary(payload, { user: owner, name: `备份源 ${marker}`, description: '备份测试' })
    ownerLibraryId = String(library.id)
    libraryIds.push(ownerLibraryId)

    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Materials')
    sheet.addRow(['MaterialCode', 'Name', 'ManufacturerPN', 'Package', 'Category', 'Resistance'])
    sheet.addRow([`${marker}-A`, 'Resistor 10k 1%', `PN-${stamp}-A`, '0603', 'Resistor', '10kΩ'])
    sheet.addRow([`${marker}-B`, 'Capacitor 100nF 50V', `PN-${stamp}-B`, '0603', 'Capacitor', ''])
    const file = path.join(dir, 'materials.xlsx')
    await book.xlsx.writeFile(file)

    const stored = await putObject({ type: 'materials', originalFilename: `${marker}.xlsx`, buffer: await readFile(file), contentType: XLSX })
    storedObjectKeys.push(`${stored.bucket}/${stored.storageKey}`)
    const storedFile = (await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: `${marker}.xlsx`,
      mimeType: XLSX,
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: String(owner.id),
      sourceType: 'materials',
    })) as StoredFile
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'material_import', sourceFile: storedFile.id, sourceHash: stored.sha256, status: 'queued', retryCount: 0, triggeredBy: owner.id, library: ownerLibraryId },
      overrideAccess: true,
    })
    jobIds.push(String(job.id))
    await processMaterialImport({
      data: { importJobId: String(job.id), storedFileId: storedFile.id, triggeredBy: String(owner.id), libraryId: ownerLibraryId },
      attemptsMade: 0,
    } as unknown as Job<AdminImportJobData>)

    // 给 A 加一条别名，验证备份把别名也带走
    const material = (await pool.query<{ id: string }>('SELECT id FROM materials WHERE library_id = $1::uuid AND material_code = $2', [ownerLibraryId, `${marker}-A`])).rows[0]!
    await payload.create({
      collection: 'material-aliases',
      data: { material: material.id, aliasType: 'manufacturerPN', aliasValue: `ALIAS-${stamp}`, isPrimary: true },
      overrideAccess: true,
    })

    backup = (await exportLibrariesBackup(payload, { user: owner })).backup
  })

  afterAll(async () => {
    const materialIds = (await pool.query<{ id: string }>('SELECT id FROM materials WHERE library_id = ANY($1::uuid[])', [libraryIds])).rows.map((row) => row.id)
    const targets = [...libraryIds, ...jobIds, ...userIds, ...materialIds]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM stored_files WHERE original_filename LIKE $1', [`${marker}%`])
    await pool.query('DELETE FROM material_favorites WHERE material_id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_parameters WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_aliases WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_library_members WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM material_library_revisions WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    for (const key of storedObjectKeys) {
      const separator = key.indexOf('/')
      await deleteObject(key.slice(0, separator), key.slice(separator + 1)).catch(() => undefined)
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })

  it('导出包含自己私有库的物料、参数与别名；别人的备份看不到也不含系统库', async () => {
    expect(backup).toMatchObject({ format: LIBRARY_BACKUP_FORMAT, version: LIBRARY_BACKUP_VERSION })
    expect(backup.libraries.map((item) => item.name)).toEqual([`备份源 ${marker}`])
    const entry = backup.libraries[0]!
    expect(entry.description).toBe('备份测试')
    expect(entry.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(entry.materials.map((item) => item.materialCode).sort()).toEqual([`${marker}-A`, `${marker}-B`])
    expect(entry.parameters.some((item) => item.materialCode === `${marker}-A` && item.resistance?.includes('10k'))).toBe(true)
    expect(entry.aliases.some((item) => item.materialCode === `${marker}-A` && item.aliasValue === `ALIAS-${stamp}`)).toBe(true)
    expect(entry.materials.every((item) => item.sourceImportJob === null)).toBe(true)

    const otherBackup = (await exportLibrariesBackup(payload, { user: other })).backup
    expect(otherBackup.libraries).toEqual([])
  })

  it('恢复成新的私有库：写出物料、参数、别名与修订记录；同一份备份再恢复跳过；同名不同内容加序号', async () => {
    const restored = await restoreLibrariesBackup(payload, { user: other, backup, filename: 'backup.json' })
    expect(restored).toMatchObject({ restored: 1, skipped: 0, failed: 0 })
    const item = restored.libraries[0]!
    expect(item).toMatchObject({ name: `备份源 ${marker}`, originalName: `备份源 ${marker}`, action: 'restored', revision: 2, materialCount: 2 })
    libraryIds.push(String(item.libraryId))
    const libraryRow = (
      await pool.query<{ revision: number; material_count: number; content_hash: string; owner_id: string }>(
        'SELECT revision::int AS revision, material_count::int AS material_count, content_hash, owner_id FROM material_libraries WHERE id = $1::uuid',
        [item.libraryId],
      )
    ).rows[0]!
    expect(libraryRow).toMatchObject({ revision: 2, material_count: 2, content_hash: backup.libraries[0]!.digest, owner_id: String(other.id) })
    const materials = await pool.query<{ material_code: string }>('SELECT material_code FROM materials WHERE library_id = $1::uuid ORDER BY material_code', [item.libraryId])
    expect(materials.rows.map((row) => row.material_code)).toEqual([`${marker}-A`, `${marker}-B`])
    const params = await pool.query<{ resistance: string | null }>(
      'SELECT p.resistance FROM material_parameters p JOIN materials m ON m.id = p.material_id WHERE m.library_id = $1::uuid AND m.material_code = $2',
      [item.libraryId, `${marker}-A`],
    )
    expect(params.rows[0]?.resistance).toContain('10k')
    const aliases = await pool.query<{ alias_value: string }>(
      'SELECT a.alias_value FROM material_aliases a JOIN materials m ON m.id = a.material_id WHERE m.library_id = $1::uuid AND m.material_code = $2',
      [item.libraryId, `${marker}-A`],
    )
    expect(aliases.rows.map((row) => row.alias_value)).toContain(`ALIAS-${stamp}`)
    const revisions = await pool.query<{ revision: number; kind: string; source_filename: string; summary: { added: number } }>(
      'SELECT revision::int AS revision, kind::text AS kind, source_filename, summary FROM material_library_revisions WHERE library_id = $1::uuid ORDER BY revision',
      [item.libraryId],
    )
    expect(revisions.rows).toHaveLength(1)
    expect(revisions.rows[0]).toMatchObject({ revision: 2, kind: 'import', source_filename: 'backup.json', summary: expect.objectContaining({ added: 2 }) })

    // 同一个备份再恢复：跳过，不新建
    const again = await restoreLibrariesBackup(payload, { user: other, backup })
    expect(again).toMatchObject({ restored: 0, skipped: 1, failed: 0 })

    // 源账号再恢复同一份备份（原库还在、内容相同但来源哈希不同）：新建一个带序号的库，再恢复一次跳过
    const duplicate = await restoreLibrariesBackup(payload, { user: owner, backup })
    expect(duplicate).toMatchObject({ restored: 1, skipped: 0, failed: 0 })
    expect(duplicate.libraries[0]?.name).toBe(`备份源 ${marker} (2)`)
    libraryIds.push(String(duplicate.libraries[0]?.libraryId))
    expect(await restoreLibrariesBackup(payload, { user: owner, backup })).toMatchObject({ restored: 0, skipped: 1, failed: 0 })

    // 格式不对整份拒绝；单条物料不合法记为失败，不影响随后的合法库
    await expect(restoreLibrariesBackup(payload, { user: other, backup: { format: 'x' } })).rejects.toMatchObject({ status: 422, message: LIBRARY_BACKUP_INVALID })
    const mixed = {
      ...backup,
      libraries: [
        { ...backup.libraries[0], name: '坏备份', materials: [{ normalizedName: '缺编码' }], parameters: [], aliases: [] },
        { ...backup.libraries[0], name: `好备份 ${marker}`, digest: 'x'.repeat(64) },
      ],
    }
    const mixedResult = await restoreLibrariesBackup(payload, { user: other, backup: mixed })
    expect(mixedResult).toMatchObject({ restored: 1, failed: 1 })
    const good = mixedResult.libraries.find((row) => row.action === 'restored')
    if (good?.libraryId) libraryIds.push(good.libraryId)
    expect(mixedResult.libraries.find((row) => row.action === 'failed')?.name).toBe('坏备份')
    expect(SYSTEM_MATERIAL_LIBRARY_ID).toBeTruthy()
  }, 60_000)
})
