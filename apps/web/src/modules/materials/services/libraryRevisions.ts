
import { APIError } from 'payload'
import type { Payload, PayloadRequest } from 'payload'

import type { Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { MaterialLibrary } from '@/payload-types'
import { recordAudit } from '@/modules/platform'

import {
  LIBRARY_NOT_ACCESSIBLE,
  LIBRARY_NOT_FOUND,
  canRestoreLibrary,
  canUseLibrary,
  libraryScopeOf,
} from './libraries'

// 物料库的修订历史（清单第 207 节）：
//   每成功导入一次、每回滚一次各记一条：修订号、那一版的完整快照（物料、参数、别名）与相对上一版的差异摘要。
//   快照按物料编码对齐；比较时忽略库序与来源任务这两个随导入变化的内部字段。回滚是拿目标修订的快照写成新的一个修订
//   （不删历史）：快照里的物料按编码写回（没有的新建、恢复为有效），快照里没有的物料——没被引用的删掉，被匹配候选、
//   复核结论、价格等引用的保留但停用，并在摘要里写明。库的修订号加一，匹配运行照旧记下当时用的是第几版

export const LIBRARY_REVISION_MISSING = '没有这个修订版本。'
export const LIBRARY_REVISION_CURRENT = '已经是当前修订，不需要回滚。'
export const LIBRARY_RESTORE_FAILED = '回滚没有完成：物料库的数据写回失败，请稍后再试。'

export type SnapshotMaterial = {
  materialCode: string
  legacyCode: string | null
  normalizedName: string
  category: string | null
  categoryNode: string | null
  manufacturer: string | null
  manufacturerRef: string | null
  manufacturerPN: string | null
  defaultPackage: string | null
  lifecycleStatus: string
  isActive: boolean
  processCategory: string | null
  packageFamily: string | null
  processingFeeCodeRaw: string | null
  processingFeeCodeKey: string | null
  libraryTotalCost: number | string | null
  purchaseCost: number | string | null
  costBasis: string | null
  costRuleVersion: string | null
  costSplitRuleId: string | null
  costSplitFee: number | string | null
  libraryOrder: number | string | null
  sourceImportJob: string | null
}

export type SnapshotParameter = {
  materialCode: string
  category: string | null
  package: string | null
  packageKey: string | null
  capacitance: string | null
  resistance: string | null
  tolerance: string | null
  voltage: string | null
  power: string | null
  inductance: string | null
  frequency: string | null
  temperature: string | null
  extraParameters: Record<string, unknown> | null
}

export type SnapshotAlias = {
  materialCode: string
  aliasType: string
  aliasValue: string
  vendorName: string | null
  isPrimary: boolean
}

export type LibrarySnapshot = {
  materials: SnapshotMaterial[]
  parameters: SnapshotParameter[]
  aliases: SnapshotAlias[]
}

export type RevisionSummary = {
  total: number
  added: number
  changed: number
  unchanged: number
  removed: number
  // 回滚时保留但停用的物料数（被别的记录引用，不能删）
  deactivated?: number
  changes: {
    added: string[]
    changed: Array<{ code: string; fields: string[] }>
    removed: string[]
    deactivated?: string[]
  }
  baseline?: boolean
  truncated?: boolean
}

const SAMPLE_LIMIT = 100

const relationId = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const sortValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortValue((value as Record<string, unknown>)[key])]),
    )
  }
  return value
}

const normalized = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(sortValue(value))
  return String(value)
}

const aliasKeyOf = (alias: SnapshotAlias): string =>
  [alias.aliasType ?? '', alias.aliasValue ?? '', alias.vendorName ?? '', alias.isPrimary ? '1' : '0'].map((part) => String(part)).join('|')

// 读出一个库此刻的快照（按库里的物料、参数、别名三张表直接读，顺序确定）
export const captureLibrarySnapshot = async (libraryId: string): Promise<LibrarySnapshot> => {
  const pool = getDbPool()
  const materials = await pool.query<Record<string, unknown>>(
    `SELECT material_code, legacy_code, normalized_name, category, category_node_id, manufacturer, manufacturer_ref_id,
            manufacturer_p_n, default_package, lifecycle_status, is_active, process_category, package_family,
            processing_fee_code_raw, processing_fee_code_key, library_total_cost, purchase_cost, cost_basis,
            cost_rule_version, cost_split_rule_id, cost_split_fee, library_order, source_import_job_id
       FROM materials WHERE library_id = $1 ORDER BY material_code`,
    [libraryId],
  )
  const parameters = await pool.query<Record<string, unknown>>(
    `SELECT m.material_code, p.category, p.package, p.package_key, p.capacitance, p.resistance, p.tolerance, p.voltage,
            p.power, p.inductance, p.frequency, p.temperature, p.extra_parameters
       FROM material_parameters p JOIN materials m ON m.id = p.material_id
      WHERE p.library_id = $1 ORDER BY m.material_code, p.id`,
    [libraryId],
  )
  const aliases = await pool.query<Record<string, unknown>>(
    `SELECT m.material_code, a.alias_type, a.alias_value, a.vendor_name, a.is_primary
       FROM material_aliases a JOIN materials m ON m.id = a.material_id
      WHERE a.library_id = $1 ORDER BY m.material_code, a.alias_value, a.id`,
    [libraryId],
  )
  return {
    materials: materials.rows.map((row) => ({
      materialCode: String(row.material_code ?? ''),
      legacyCode: (row.legacy_code as string | null) ?? null,
      normalizedName: String(row.normalized_name ?? ''),
      category: (row.category as string | null) ?? null,
      categoryNode: row.category_node_id ? String(row.category_node_id) : null,
      manufacturer: (row.manufacturer as string | null) ?? null,
      manufacturerRef: row.manufacturer_ref_id ? String(row.manufacturer_ref_id) : null,
      manufacturerPN: (row.manufacturer_p_n as string | null) ?? null,
      defaultPackage: (row.default_package as string | null) ?? null,
      lifecycleStatus: String(row.lifecycle_status ?? 'unknown'),
      isActive: row.is_active !== false,
      processCategory: (row.process_category as string | null) ?? null,
      packageFamily: (row.package_family as string | null) ?? null,
      processingFeeCodeRaw: (row.processing_fee_code_raw as string | null) ?? null,
      processingFeeCodeKey: (row.processing_fee_code_key as string | null) ?? null,
      libraryTotalCost: (row.library_total_cost as number | string | null) ?? null,
      purchaseCost: (row.purchase_cost as number | string | null) ?? null,
      costBasis: (row.cost_basis as string | null) ?? null,
      costRuleVersion: (row.cost_rule_version as string | null) ?? null,
      costSplitRuleId: (row.cost_split_rule_id as string | null) ?? null,
      costSplitFee: (row.cost_split_fee as number | string | null) ?? null,
      libraryOrder: (row.library_order as number | string | null) ?? null,
      sourceImportJob: row.source_import_job_id ? String(row.source_import_job_id) : null,
    })),
    parameters: parameters.rows.map((row) => ({
      materialCode: String(row.material_code ?? ''),
      category: (row.category as string | null) ?? null,
      package: (row.package as string | null) ?? null,
      packageKey: (row.package_key as string | null) ?? null,
      capacitance: (row.capacitance as string | null) ?? null,
      resistance: (row.resistance as string | null) ?? null,
      tolerance: (row.tolerance as string | null) ?? null,
      voltage: (row.voltage as string | null) ?? null,
      power: (row.power as string | null) ?? null,
      inductance: (row.inductance as string | null) ?? null,
      frequency: (row.frequency as string | null) ?? null,
      temperature: (row.temperature as string | null) ?? null,
      extraParameters: (row.extra_parameters as Record<string, unknown> | null) ?? null,
    })),
    aliases: aliases.rows.map((row) => ({
      materialCode: String(row.material_code ?? ''),
      aliasType: String(row.alias_type ?? ''),
      aliasValue: String(row.alias_value ?? ''),
      vendorName: (row.vendor_name as string | null) ?? null,
      isPrimary: row.is_primary === true,
    })),
  }
}

// 两版快照的差异（按物料编码）：新增 / 修改（列出变了的字段）/ 无变化 / 移出
export const diffLibrarySnapshots = (before: LibrarySnapshot, after: LibrarySnapshot): RevisionSummary => {
  const materialFields: Array<keyof SnapshotMaterial> = [
    'legacyCode',
    'normalizedName',
    'category',
    'categoryNode',
    'manufacturer',
    'manufacturerRef',
    'manufacturerPN',
    'defaultPackage',
    'lifecycleStatus',
    'isActive',
    'processCategory',
    'packageFamily',
    'processingFeeCodeRaw',
    'processingFeeCodeKey',
    'libraryTotalCost',
    'purchaseCost',
    'costBasis',
    'costRuleVersion',
    'costSplitRuleId',
    'costSplitFee',
  ]
  const parameterFields: Array<keyof SnapshotParameter> = [
    'category',
    'package',
    'packageKey',
    'capacitance',
    'resistance',
    'tolerance',
    'voltage',
    'power',
    'inductance',
    'frequency',
    'temperature',
    'extraParameters',
  ]
  const groupByCode = <T extends { materialCode: string }>(items: T[]) => {
    const map = new Map<string, T[]>()
    for (const item of items) {
      const list = map.get(item.materialCode) ?? []
      list.push(item)
      map.set(item.materialCode, list)
    }
    return map
  }
  const beforeMaterials = new Map(before.materials.map((item) => [item.materialCode, item]))
  const beforeParams = groupByCode(before.parameters)
  const afterParams = groupByCode(after.parameters)
  const beforeAliases = groupByCode(before.aliases)
  const afterAliases = groupByCode(after.aliases)

  const added: string[] = []
  const changed: Array<{ code: string; fields: string[] }> = []
  let unchanged = 0
  for (const material of after.materials) {
    const previous = beforeMaterials.get(material.materialCode)
    if (!previous) {
      added.push(material.materialCode)
      continue
    }
    const fields: string[] = []
    for (const field of materialFields) {
      if (normalized(previous[field]) !== normalized(material[field])) fields.push(String(field))
    }
    const paramBefore = beforeParams.get(material.materialCode)?.[0]
    const paramAfter = afterParams.get(material.materialCode)?.[0]
    if (paramBefore || paramAfter) {
      for (const field of parameterFields) {
        if (normalized(paramBefore?.[field]) !== normalized(paramAfter?.[field])) fields.push(`parameters.${String(field)}`)
      }
    }
    const aliasBefore = (beforeAliases.get(material.materialCode) ?? []).map(aliasKeyOf).sort().join('\n')
    const aliasAfter = (afterAliases.get(material.materialCode) ?? []).map(aliasKeyOf).sort().join('\n')
    if (aliasBefore !== aliasAfter) fields.push('aliases')
    if (fields.length > 0) changed.push({ code: material.materialCode, fields })
    else unchanged += 1
  }
  const afterCodes = new Set(after.materials.map((material) => material.materialCode))
  const removed = before.materials.map((material) => material.materialCode).filter((code) => !afterCodes.has(code))
  const truncated = added.length > SAMPLE_LIMIT || changed.length > SAMPLE_LIMIT || removed.length > SAMPLE_LIMIT
  return {
    total: after.materials.length,
    added: added.length,
    changed: changed.length,
    unchanged,
    removed: removed.length,
    changes: { added: added.slice(0, SAMPLE_LIMIT), changed: changed.slice(0, SAMPLE_LIMIT), removed: removed.slice(0, SAMPLE_LIMIT) },
    ...(truncated ? { truncated: true } : {}),
  }
}

export type RevisionView = {
  revision: number
  kind: 'import' | 'restore'
  restoredFrom: number | null
  sourceHash: string
  sourceFilename: string
  summary: RevisionSummary | null
  createdBy: string
  createdByLabel: string
  createdAt: string
}

const summaryOf = (value: unknown): RevisionSummary | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const changes = (record.changes && typeof record.changes === 'object' ? record.changes : {}) as Record<string, unknown>
  return {
    total: Number(record.total ?? 0),
    added: Number(record.added ?? 0),
    changed: Number(record.changed ?? 0),
    unchanged: Number(record.unchanged ?? 0),
    removed: Number(record.removed ?? 0),
    ...(record.deactivated !== undefined ? { deactivated: Number(record.deactivated) } : {}),
    changes: {
      added: Array.isArray(changes.added) ? changes.added.map(String) : [],
      changed: Array.isArray(changes.changed)
        ? changes.changed.map((item) => ({
            code: String((item as { code?: unknown })?.code ?? ''),
            fields: Array.isArray((item as { fields?: unknown })?.fields) ? ((item as { fields: unknown[] }).fields).map(String) : [],
          }))
        : [],
      removed: Array.isArray(changes.removed) ? changes.removed.map(String) : [],
      ...(Array.isArray(changes.deactivated) ? { deactivated: changes.deactivated.map(String) } : {}),
    },
    ...(record.baseline ? { baseline: true } : {}),
    ...(record.truncated ? { truncated: true } : {}),
  }
}

// 一个库的修订历史（从新到旧）；能读这个库的人都可以看
export const listLibraryRevisions = async (payload: Payload, input: { user: Actor; libraryId: string }): Promise<RevisionView[]> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  const library = (await payload
    .findByID({ collection: 'material-libraries', id: input.libraryId, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  const scope = await libraryScopeOf(payload, input.user)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
  const { docs } = await payload.find({
    collection: 'material-library-revisions',
    where: { library: { equals: String(library.id) } },
    sort: '-revision',
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const creatorIds = [...new Set(docs.map((doc) => relationId((doc as { createdBy?: unknown }).createdBy)).filter(Boolean))]
  const creators = creatorIds.length
    ? await payload.find({ collection: 'users', where: { id: { in: creatorIds } }, depth: 0, pagination: false, overrideAccess: true })
    : { docs: [] }
  const creatorLabel = new Map(
    creators.docs.map((account) => [
      String(account.id),
      String((account as { username?: unknown }).username ?? '').trim() || String((account as { email?: unknown }).email ?? ''),
    ]),
  )
  return docs.map((doc) => {
    const row = doc as unknown as Record<string, unknown>
    const createdBy = relationId(row.createdBy)
    return {
      revision: Number(row.revision ?? 0),
      kind: row.kind === 'restore' ? 'restore' : 'import',
      restoredFrom: row.restoredFrom === null || row.restoredFrom === undefined ? null : Number(row.restoredFrom),
      sourceHash: String(row.sourceHash ?? ''),
      sourceFilename: String(row.sourceFilename ?? ''),
      summary: summaryOf(row.summary),
      createdBy,
      createdByLabel: creatorLabel.get(createdBy) ?? '',
      createdAt: String(row.createdAt ?? ''),
    }
  })
}

// 记一条修订（导入成功后由 Worker 调、回滚时由 restore 写入自己的事务里直接用 SQL）
export const recordLibraryRevision = async (
  payload: Payload,
  input: {
    libraryId: string
    revision: number
    kind: 'import' | 'restore'
    restoredFrom?: number | null
    importJobId?: string | null
    sourceHash?: string | null
    sourceFilename?: string | null
    summary: RevisionSummary
    snapshot: LibrarySnapshot
    createdBy?: string | null
  },
): Promise<void> => {
  await payload.create({
    collection: 'material-library-revisions',
    data: {
      library: input.libraryId,
      revision: input.revision,
      kind: input.kind,
      restoredFrom: input.restoredFrom ?? undefined,
      importJob: input.importJobId || undefined,
      sourceHash: input.sourceHash ?? undefined,
      sourceFilename: input.sourceFilename ?? undefined,
      summary: input.summary as never,
      snapshot: input.snapshot as never,
      createdBy: input.createdBy || undefined,
    },
    overrideAccess: true,
  })
}

type SnapshotRow = Record<string, unknown>

const insertRows = async (
  client: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  table: string,
  columns: string[],
  casts: Record<string, string>,
  rows: SnapshotRow[],
  chunkSize: number,
) => {
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const group = rows.slice(offset, offset + chunkSize)
    const values: unknown[] = []
    const tuples = group.map((row) => {
      const cells = columns.map((column) => {
        values.push(row[column] ?? null)
        return `$${values.length}${casts[column] ? `::${casts[column]}` : ''}`
      })
      return `(gen_random_uuid(), ${cells.join(', ')})`
    })
    await client.query(`INSERT INTO ${table} (id, ${columns.join(', ')}) VALUES ${tuples.join(', ')}`, values)
  }
}


// 把快照里的物料、参数与别名写进一个库（按物料编码 upsert 物料，快照涉及物料的参数与别名整批重建）。
// 回滚与备份恢复共用：调用方在事务里调用，类目节点与制造商记录已经删掉的引用置空（否则外键会挡住写入）。
export const writeLibrarySnapshotContents = async (
  client: { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
  libraryId: string,
  snapshot: LibrarySnapshot,
): Promise<void> => {
  const categoryNodeIds = [...new Set(snapshot.materials.map((item) => item.categoryNode).filter((id): id is string => Boolean(id)))]
  const manufacturerRefIds = [...new Set(snapshot.materials.map((item) => item.manufacturerRef).filter((id): id is string => Boolean(id)))]
  const existingCategoryNodes = new Set(
    categoryNodeIds.length
      ? (await client.query('SELECT id FROM material_categories WHERE id = ANY($1::uuid[])', [categoryNodeIds])).rows.map((row) => String(row.id))
      : [],
  )
  const existingManufacturers = new Set(
    manufacturerRefIds.length
      ? (await client.query('SELECT id FROM manufacturers WHERE id = ANY($1::uuid[])', [manufacturerRefIds])).rows.map((row) => String(row.id))
      : [],
  )

  // 写回快照里的物料（按编码 upsert）
  const materialColumns = [
    'material_code',
    'legacy_code',
    'normalized_name',
    'category',
    'category_node_id',
    'manufacturer',
    'manufacturer_ref_id',
    'manufacturer_p_n',
    'default_package',
    'lifecycle_status',
    'is_active',
    'process_category',
    'package_family',
    'processing_fee_code_raw',
    'processing_fee_code_key',
    'library_total_cost',
    'purchase_cost',
    'cost_basis',
    'cost_rule_version',
    'cost_split_rule_id',
    'cost_split_fee',
    'library_order',
    'source_import_job_id',
    'library_id',
    'updated_at',
  ]
  const materialRows: SnapshotRow[] = snapshot.materials.map((item) => ({
    material_code: item.materialCode,
    legacy_code: item.legacyCode ?? null,
    normalized_name: item.normalizedName,
    category: item.category ?? null,
    category_node_id: item.categoryNode && existingCategoryNodes.has(item.categoryNode) ? item.categoryNode : null,
    manufacturer: item.manufacturer ?? null,
    manufacturer_ref_id: item.manufacturerRef && existingManufacturers.has(item.manufacturerRef) ? item.manufacturerRef : null,
    manufacturer_p_n: item.manufacturerPN ?? null,
    default_package: item.defaultPackage ?? null,
    lifecycle_status: item.lifecycleStatus || 'unknown',
    is_active: item.isActive !== false,
    process_category: item.processCategory ?? null,
    package_family: item.packageFamily ?? null,
    processing_fee_code_raw: item.processingFeeCodeRaw ?? null,
    processing_fee_code_key: item.processingFeeCodeKey ?? null,
    library_total_cost: item.libraryTotalCost ?? null,
    purchase_cost: item.purchaseCost ?? null,
    cost_basis: item.costBasis ?? null,
    cost_rule_version: item.costRuleVersion ?? null,
    cost_split_rule_id: item.costSplitRuleId ?? null,
    cost_split_fee: item.costSplitFee ?? null,
    library_order: item.libraryOrder ?? null,
    source_import_job_id: item.sourceImportJob ?? null,
    library_id: libraryId,
    updated_at: new Date().toISOString(),
  }))
  for (let offset = 0; offset < materialRows.length; offset += 200) {
    const group = materialRows.slice(offset, offset + 200)
    const values: unknown[] = []
    const tuples = group.map((row) => {
      const cells = materialColumns.map((column) => {
        values.push(row[column] ?? null)
        if (column === 'lifecycle_status') return `$${values.length}::enum_materials_lifecycle_status`
        if (column === 'process_category') return `$${values.length}::enum_materials_process_category`
        if (column === 'cost_basis') return `$${values.length}::enum_materials_cost_basis`
        return `$${values.length}`
      })
      return `(gen_random_uuid(), ${cells.join(', ')}, now())`
    })
    await client.query(
      `INSERT INTO materials (id, ${materialColumns.join(', ')}, created_at) VALUES ${tuples.join(', ')}
       ON CONFLICT (library_id, material_code) DO UPDATE SET
         legacy_code = EXCLUDED.legacy_code, normalized_name = EXCLUDED.normalized_name, category = EXCLUDED.category,
         category_node_id = EXCLUDED.category_node_id, manufacturer = EXCLUDED.manufacturer,
         manufacturer_ref_id = EXCLUDED.manufacturer_ref_id, manufacturer_p_n = EXCLUDED.manufacturer_p_n,
         default_package = EXCLUDED.default_package, lifecycle_status = EXCLUDED.lifecycle_status,
         is_active = EXCLUDED.is_active, process_category = EXCLUDED.process_category,
         package_family = EXCLUDED.package_family, processing_fee_code_raw = EXCLUDED.processing_fee_code_raw,
         processing_fee_code_key = EXCLUDED.processing_fee_code_key, library_total_cost = EXCLUDED.library_total_cost,
         purchase_cost = EXCLUDED.purchase_cost, cost_basis = EXCLUDED.cost_basis,
         cost_rule_version = EXCLUDED.cost_rule_version, cost_split_rule_id = EXCLUDED.cost_split_rule_id,
         cost_split_fee = EXCLUDED.cost_split_fee, library_order = EXCLUDED.library_order,
         source_import_job_id = EXCLUDED.source_import_job_id, updated_at = now()`,
      values,
    )
  }

  // 参数与别名按快照重建（只针对快照里的物料）
  const snapshotCodes = snapshot.materials.map((item) => item.materialCode)
  if (snapshotCodes.length > 0) {
    const snapshotIds = (await client.query('SELECT id, material_code FROM materials WHERE library_id = $1 AND material_code = ANY($2::text[])', [
      libraryId,
      snapshotCodes,
    ])).rows as unknown as Array<{ id: string; material_code: string }>
    const idByCode = new Map(snapshotIds.map((row) => [row.material_code, row.id]))
    const ids = snapshotIds.map((row) => row.id)
    if (ids.length > 0) {
      await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [ids])
      await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [ids])
    }
    const params: SnapshotRow[] = snapshot.parameters.flatMap((item) => {
      const materialId = idByCode.get(item.materialCode)
      if (!materialId) return []
      return [
        {
          material_id: materialId,
          category: item.category ?? null,
          package: item.package ?? null,
          package_key: item.packageKey ?? null,
          capacitance: item.capacitance ?? null,
          resistance: item.resistance ?? null,
          tolerance: item.tolerance ?? null,
          voltage: item.voltage ?? null,
          power: item.power ?? null,
          inductance: item.inductance ?? null,
          frequency: item.frequency ?? null,
          temperature: item.temperature ?? null,
          extra_parameters: JSON.stringify(item.extraParameters ?? {}),
          library_id: libraryId,
        },
      ]
    })
    await insertRows(
      client,
      'material_parameters',
      ['material_id', 'category', 'package', 'package_key', 'capacitance', 'resistance', 'tolerance', 'voltage', 'power', 'inductance', 'frequency', 'temperature', 'extra_parameters', 'library_id', 'created_at', 'updated_at'],
      { extra_parameters: 'jsonb' },
      params.map((row) => ({ ...row, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })),
      200,
    )
    const aliases: SnapshotRow[] = snapshot.aliases.flatMap((item) => {
      const materialId = idByCode.get(item.materialCode)
      if (!materialId) return []
      return [
        {
          material_id: materialId,
          alias_type: item.aliasType || 'manufacturerPN',
          alias_value: item.aliasValue,
          vendor_name: item.vendorName ?? null,
          is_primary: item.isPrimary === true,
          library_id: libraryId,
        },
      ]
    })
    await insertRows(
      client,
      'material_aliases',
      ['material_id', 'alias_type', 'alias_value', 'vendor_name', 'is_primary', 'library_id', 'created_at', 'updated_at'],
      { alias_type: 'enum_material_aliases_alias_type' },
      aliases.map((row) => ({ ...row, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })),
      200,
    )
  }
}

// 把一个库回滚到某一版：写成一个新的修订（修订号加一）。快照里的物料按编码写回，参数与别名按快照重建；
// 快照里没有的物料：没被引用的删掉、被引用的保留但停用（摘要里记 deactivated）
export const restoreLibraryRevision = async (
  payload: Payload,
  input: { user: Actor; libraryId: string; revision: number; req?: PayloadRequest },
): Promise<{ revision: number; restoredFrom: number; summary: RevisionSummary }> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  const library = (await payload
    .findByID({ collection: 'material-libraries', id: input.libraryId, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  const scope = await libraryScopeOf(payload, input.user)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
  if (!(await canRestoreLibrary(payload, input.user, library))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)

  const targetRevision = Number(input.revision)
  if (!Number.isInteger(targetRevision) || targetRevision < 1) throw new APIError(LIBRARY_REVISION_MISSING, 422)
  const currentRevision = typeof library.revision === 'number' ? library.revision : 1
  if (targetRevision === currentRevision) throw new APIError(LIBRARY_REVISION_CURRENT, 422)
  const found = await payload.find({
    collection: 'material-library-revisions',
    where: { and: [{ library: { equals: String(library.id) } }, { revision: { equals: targetRevision } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const targetRow = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (!targetRow) throw new APIError(LIBRARY_REVISION_MISSING, 422)
  const snapshot = (targetRow.snapshot ?? { materials: [], parameters: [], aliases: [] }) as LibrarySnapshot
  const targetImportJobId = relationId(targetRow.importJob) || null
  const targetSourceHash = String(targetRow.sourceHash ?? '') || null
  const targetSourceFilename = String(targetRow.sourceFilename ?? '') || null

  const before = await captureLibrarySnapshot(String(library.id))
  const summary = diffLibrarySnapshots(before, snapshot)
  const newRevision = currentRevision + 1

  const pool = getDbPool()
  const client = await pool.connect()
  let keptReferenced: string[] = []
  try {
    await client.query('BEGIN')
    const currentRows = (await client.query<{ id: string; material_code: string }>('SELECT id, material_code FROM materials WHERE library_id = $1', [library.id])).rows
    const snapshotCodes = snapshot.materials.map((item) => item.materialCode)
    const snapshotCodeSet = new Set(snapshotCodes)
    const extraIds = currentRows.filter((row) => !snapshotCodeSet.has(row.material_code)).map((row) => row.id)

    let deleteIds: string[] = []
    if (extraIds.length > 0) {
      const referenced = (
        await client.query<{ id: string; referenced: boolean }>(
          `SELECT m.id,
                  (EXISTS (SELECT 1 FROM matching_candidates c WHERE c.material_id = m.id)
                   OR EXISTS (SELECT 1 FROM bom_row_reviews r WHERE r.selected_material_id = m.id)
                   OR EXISTS (SELECT 1 FROM material_usages u WHERE u.material_id = m.id)
                   OR EXISTS (SELECT 1 FROM price_items p WHERE p.material_id = m.id)
                   OR EXISTS (SELECT 1 FROM quotations_items q WHERE q.material_id = m.id)
                   OR EXISTS (SELECT 1 FROM truth_records t WHERE t.expected_material_id = m.id)
                   OR EXISTS (SELECT 1 FROM material_change_requests cr WHERE cr.target_material_id = m.id OR cr.duplicate_material_id = m.id)) AS referenced
             FROM materials m WHERE m.id = ANY($1::uuid[])`,
          [extraIds],
        )
      ).rows
      const referencedIds = referenced.filter((row) => row.referenced).map((row) => row.id)
      deleteIds = referenced.filter((row) => !row.referenced).map((row) => row.id)
      if (deleteIds.length > 0) {
        await client.query('DELETE FROM material_favorites WHERE material_id = ANY($1::uuid[])', [deleteIds])
        await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [deleteIds])
        await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [deleteIds])
        await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [deleteIds])
      }
      if (referencedIds.length > 0) {
        await client.query("UPDATE materials SET is_active = false, lifecycle_status = 'eol', updated_at = now() WHERE id = ANY($1::uuid[])", [referencedIds])
        keptReferenced = currentRows.filter((row) => referencedIds.includes(row.id)).map((row) => row.material_code)
      }
    }

    // 快照里的物料、参数与别名写回（类目与制造商的失效引用在这里置空）
    await writeLibrarySnapshotContents(client, String(library.id), snapshot)

    const count = await client.query<{ n: string }>('SELECT count(*)::text AS n FROM materials WHERE library_id = $1', [library.id])
    const materialCount = Number.parseInt(count.rows[0]?.n ?? '0', 10) || 0
    await client.query(
      'UPDATE material_libraries SET revision = $1, material_count = $2, content_hash = $3, last_import_job_id = $4, updated_at = now() WHERE id = $5',
      [newRevision, materialCount, targetSourceHash, targetImportJobId, library.id],
    )
    const finalSummary: RevisionSummary = {
      ...summary,
      deactivated: keptReferenced.length,
      changes: { ...summary.changes, ...(keptReferenced.length > 0 ? { deactivated: keptReferenced.slice(0, SAMPLE_LIMIT) } : {}) },
    }
    await client.query(
      `INSERT INTO material_library_revisions (id, library_id, revision, kind, restored_from, import_job_id, source_hash, source_filename, summary, snapshot, created_by_id, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'restore', $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, now(), now())`,
      [
        library.id,
        newRevision,
        targetRevision,
        targetImportJobId,
        targetSourceHash,
        targetSourceFilename,
        JSON.stringify(finalSummary),
        JSON.stringify(snapshot),
        input.user.id ? String(input.user.id) : null,
      ],
    )
    await client.query('COMMIT')

    await recordAudit(
      payload,
      {
        actor: String(input.user.id ?? ''),
        module: 'materials',
        action: 'restore_library_revision',
        targetType: 'material-libraries',
        targetId: String(library.id),
        afterData: { revision: newRevision, restoredFrom: targetRevision, added: finalSummary.added, changed: finalSummary.changed, removed: finalSummary.removed, deactivated: keptReferenced.length },
      },
      { req: input.req },
    )
    return { revision: newRevision, restoredFrom: targetRevision, summary: finalSummary }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    if (error instanceof APIError) throw error
    payload.logger.error({ err: error }, '[library-revisions] restore failed')
    throw new APIError(LIBRARY_RESTORE_FAILED, 500)
  } finally {
    client.release()
  }
}
