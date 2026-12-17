import { APIError, type Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'

import { loadTruthRecordsForCustomer } from './ruleSimulation'
import { pickTruthMatch, type TruthMatch } from './simpleMatcher'
import { TRUTH_CHECK_KINDS, checkRowsAgainstTruth, type TruthCheckKind, type TruthCheckKindCounts, type TruthCheckRow } from './truthCheck'

// 拿真值表核对匹配结果的报表（清单第 140 节）：真值表对得上位号的行里，首选候选与真值表说的对不上的行。
// 每份 BOM 取最近一次已完成的匹配，按现在的真值表核对（真值表在匹配之后改过，以现在的为准）；对得上的行不列。
// 一次核对一个客户：真值记录按客户的名字取（与匹配器同一个取法），逐行找命中要把这个客户的 BOM 整份读一遍，所以不做跨客户的汇总。
// 核对的口径（命中的判定、三种对不上、核对不了）都在 truthCheck 里，与发布前仿真是同一套

// 一次最多核对多少份 BOM、多少行：都是最近有匹配结果的在前，超出的不核对，报表上注明
export const TRUTH_CHECK_MAX_BOMS = 100
export const TRUTH_CHECK_MAX_ROWS = 20000
export const TRUTH_CHECK_DEFAULT_LIMIT = 50
export const TRUTH_CHECK_MAX_LIMIT = 200

export type TruthCheckReportRow = {
  bomFileId: string
  bomRowId: string
  versionLabel: string
  rowNo: number
  refdes: string
  description: string
  truthCategory: string | null
  expectedMaterial: { id: string; code: string; name: string } | null
  // 首选候选（排第一的那一只）；这一行没有候选、或者候选的物料已经删掉时是 null
  top: { materialId: string; code: string; name: string; category: string; source: string | null; score: number | null } | null
  kind: TruthCheckKind
}

export type TruthCheckReport = {
  generatedAt: string
  customerId: string | null
  customerName: string
  bomFileId: string | null
  versionLabel: string | null
  kind: TruthCheckKind | ''
  // 核对了多少份 BOM；超过上限时只核对最近的那些
  bomsChecked: number
  limitReached: boolean
  // 这个客户的真值记录超过一次取回的上限（1,000 条，与匹配器相同）：后面的没有参与核对
  truthTruncated: boolean
  // 真值命中的行（位号对得上）；下面几个是其中真值表里有类别或期望物料、可以核对的行
  hits: number
  expected: number
  withCategory: number
  withExpectedMaterial: number
  uncheckable: number
  consistent: number
  uncertain: number
  counts: TruthCheckKindCounts
  rows: TruthCheckReportRow[]
  totalRows: number
  page: number
  limit: number
  totalPages: number
  // 可以选的客户：有可以核对的真值记录，并且在当前账号的客户范围里
  customers: { id: string; name: string; truthRecords: number }[]
  // 所选客户下有匹配结果的 BOM（最近有匹配的在前）
  boms: { id: string; versionLabel: string; rowCount: number }[]
}

type BomRun = { runId: string; bomFileId: string; versionLabel: string; rowCount: number; runAt: string; index: number }

type TruthCountsRow = { name: string; total: number; checkable: number }
type BomRunRow = { run_id: string; bom_file_id: string; version_label: string | null; row_count: number | null; run_at: string }
type ScannedBomRow = { id: string; bom_file_id: string; row_no: number; refdes: string | null; description: string | null; package_raw: string | null; normalized_data: unknown }
type TopRow = { bom_row_id: string; material_id: string | null; match_source: string | null; score: number | null }
type MaterialRow = { id: string; material_code: string | null; normalized_name: string | null; category: string | null }

type MaterialMeta = { code: string; name: string; category: string }

type HitRow = {
  bomIndex: number
  bomFileId: string
  versionLabel: string
  bomRowId: string
  rowNo: number
  refdes: string
  description: string
  truth: TruthMatch
  topMaterialId: string | null
  topSource: string | null
  topScore: number | null
}

// 真值记录按签名前缀的客户名分组：总数，与「有东西可以核对」的条数（类别不是未知待定，或者绑了期望物料）
const truthCountsByName = async (): Promise<Map<string, { total: number; checkable: number }>> => {
  const client = await getDbPool().connect()
  try {
    const result = await client.query<TruthCountsRow>(
      `select split_part(input_signature, '|', 1) as name,
              count(*)::int as total,
              (count(*) filter (
                where (coalesce(category, '') <> '' and category !~* '未知|待定|unknown') or expected_material_id is not null
              ))::int as checkable
         from truth_records
        where input_signature like '%|%'
        group by 1`,
    )
    return new Map(result.rows.map((row) => [row.name, { total: Number(row.total), checkable: Number(row.checkable) }]))
  } finally {
    client.release()
  }
}

// 这个客户的每一份 BOM 最近一次已完成的匹配；已归档的 BOM 不核对
const latestCompletedRuns = async (customerId: string): Promise<BomRun[]> => {
  const client = await getDbPool().connect()
  try {
    const result = await client.query<BomRunRow>(
      `select distinct on (mr.bom_file_id)
              mr.id::text as run_id, mr.bom_file_id::text as bom_file_id, bf.version_label, bf.row_count, mr.created_at::text as run_at
         from matching_runs mr join bom_files bf on bf.id = mr.bom_file_id
        where mr.status = 'completed' and bf.customer_id = $1::uuid and bf.archived_at is null
        order by mr.bom_file_id, mr.created_at desc`,
      [customerId],
    )
    return result.rows.map((row) => ({
      runId: row.run_id,
      bomFileId: row.bom_file_id,
      versionLabel: row.version_label || row.bom_file_id,
      rowCount: Number(row.row_count || 0),
      runAt: row.run_at,
      index: 0,
    }))
  } finally {
    client.release()
  }
}

// 涉及的物料的编码、名称与类别：首选与期望物料都要显示，类别用来核对
const loadMaterialMeta = async (ids: Iterable<string>): Promise<Map<string, MaterialMeta>> => {
  const meta = new Map<string, MaterialMeta>()
  const all = [...new Set(ids)]
  const client = await getDbPool().connect()
  try {
    for (let start = 0; start < all.length; start += 500) {
      const result = await client.query<MaterialRow>(
        `select id::text as id, material_code, normalized_name, category from materials where id = any($1::uuid[])`,
        [all.slice(start, start + 500)],
      )
      for (const row of result.rows) {
        meta.set(row.id, { code: String(row.material_code || ''), name: String(row.normalized_name || ''), category: String(row.category || '') })
      }
    }
  } finally {
    client.release()
  }
  return meta
}

const emptyCounts = (): TruthCheckKindCounts => ({ expected_mismatch: 0, category_conflict: 0, no_candidate: 0 })

const emptyReport = (base: {
  customerId: string | null
  customerName: string
  kind: TruthCheckKind | ''
  customers: TruthCheckReport['customers']
  boms: TruthCheckReport['boms']
  bomFileId?: string | null
  page: number
  limit: number
}): TruthCheckReport => ({
  generatedAt: new Date().toISOString(),
  customerId: base.customerId,
  customerName: base.customerName,
  bomFileId: base.bomFileId ?? null,
  versionLabel: null,
  kind: base.kind,
  bomsChecked: 0,
  limitReached: false,
  truthTruncated: false,
  hits: 0,
  expected: 0,
  withCategory: 0,
  withExpectedMaterial: 0,
  uncheckable: 0,
  consistent: 0,
  uncertain: 0,
  counts: emptyCounts(),
  rows: [],
  totalRows: 0,
  page: base.page,
  limit: base.limit,
  totalPages: 1,
  customers: base.customers,
  boms: base.boms,
})

const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name)

export const loadTruthCheckReport = async (
  payload: Payload,
  input: { user: Actor | null; customerId?: string | null; bomFileId?: string | null; kind?: string | null; page?: number; limit?: number },
): Promise<TruthCheckReport> => {
  const user = input.user
  if (!user) throw new APIError('请先登录后再查看统计报表。', 401)
  if (!can(user, 'bom.read')) throw new APIError(deniedMessage('bom.read'), 403)

  const page = Math.max(1, Math.floor(Number(input.page) || 1))
  const limit = Math.min(TRUTH_CHECK_MAX_LIMIT, Math.max(1, Math.floor(Number(input.limit) || TRUTH_CHECK_DEFAULT_LIMIT)))
  const kind: TruthCheckKind | '' = TRUTH_CHECK_KINDS.includes(input.kind as TruthCheckKind) ? (input.kind as TruthCheckKind) : ''

  // 可以选的客户：名字是某条真值记录签名的前缀（匹配器就这么取），记录里有类别或期望物料，并且在当前账号的客户范围里
  const counts = await truthCountsByName()
  const names = [...counts.keys()].filter((name) => name && (counts.get(name)?.checkable ?? 0) > 0)
  const found =
    names.length > 0
      ? await payload.find({ collection: 'customers', where: { name: { in: names } }, limit: names.length, depth: 0, overrideAccess: true })
      : { docs: [] }
  let customers: TruthCheckReport['customers'] = (found.docs as { id: string; name?: string }[])
    .filter((doc) => seesEverything(user) || canAccessCustomer(user, String(doc.id)))
    .map((doc) => ({ id: String(doc.id), name: String(doc.name || doc.id), truthRecords: counts.get(String(doc.name))?.checkable ?? 0 }))
    .sort(byName)

  // 没选客户时取排在第一个的；选了的客户不在可选项里时，要么没有可以核对的真值记录，要么没有权限
  let customerId = customers[0]?.id ?? ''
  if (input.customerId) {
    if (customers.some((item) => item.id === input.customerId)) {
      customerId = input.customerId
    } else {
      if (!seesEverything(user) && !canAccessCustomer(user, input.customerId)) throw new APIError('当前账号无权查看该客户的统计报表。', 403)
      const doc = await payload
        .findByID({ collection: 'customers', id: input.customerId, depth: 0, overrideAccess: true })
        .catch(() => null)
      if (doc) {
        customerId = String(doc.id)
        customers = [...customers, { id: customerId, name: String(doc.name || doc.id), truthRecords: 0 }].sort(byName)
      }
    }
  }
  const customerName = customers.find((item) => item.id === customerId)?.name ?? ''
  const base = { customerId: customerId || null, customerName, kind, customers, page, limit }
  if (!customerId) return emptyReport({ ...base, boms: [] })

  // 这个客户下有匹配结果的 BOM，最近有匹配的在前
  const runs = (await latestCompletedRuns(customerId)).sort((left, right) => (left.runAt < right.runAt ? 1 : left.runAt > right.runAt ? -1 : 0))
  runs.forEach((run, index) => {
    run.index = index
  })
  const boms = runs.slice(0, TRUTH_CHECK_MAX_BOMS).map((run) => ({ id: run.bomFileId, versionLabel: run.versionLabel, rowCount: run.rowCount }))
  // 指定的 BOM 不属于这个客户、或者还没有完成的匹配：按「全部 BOM」核对
  const selected = input.bomFileId ? (runs.find((run) => run.bomFileId === input.bomFileId) ?? null) : null
  const bomBase = { ...base, bomFileId: selected?.bomFileId ?? null, boms }

  const scanned: BomRun[] = []
  let budget = TRUTH_CHECK_MAX_ROWS
  for (const run of selected ? [selected] : runs) {
    // 至少核对一份；超过份数或行数的上限就停
    if (!selected && scanned.length > 0 && (scanned.length >= TRUTH_CHECK_MAX_BOMS || run.rowCount > budget)) break
    scanned.push(run)
    budget -= run.rowCount
  }
  if (scanned.length === 0) return emptyReport(bomBase)

  // 真值记录按客户的名字取，与匹配器同一个取法、同一个上限
  const truthDocs = await loadTruthRecordsForCustomer(payload, customerName)
  const truthTruncated = (counts.get(customerName)?.total ?? 0) > truthDocs.length

  const client = await getDbPool().connect()
  let scannedRows: ScannedBomRow[]
  let tops: TopRow[]
  try {
    const [rowResult, topResult] = await Promise.all([
      client.query<ScannedBomRow>(
        `select r.id::text as id, r.bom_file_id::text as bom_file_id, r.row_no, r.refdes, r.description, r.package_raw, r.normalized_data
           from bom_rows r
          where r.bom_file_id = any($1::uuid[])
          order by r.bom_file_id, r.row_no`,
        [scanned.map((run) => run.bomFileId)],
      ),
      client.query<TopRow>(
        `select c.bom_row_id::text as bom_row_id, c.material_id::text as material_id, c.match_source, c.score
           from matching_candidates c
          where c.rank = 1 and c.matching_run_id = any($1::uuid[])`,
        [scanned.map((run) => run.runId)],
      ),
    ])
    scannedRows = rowResult.rows
    tops = topResult.rows
  } finally {
    client.release()
  }

  const runByBomId = new Map(scanned.map((run) => [run.bomFileId, run]))
  const topByRowId = new Map(tops.map((top) => [top.bom_row_id, top]))
  const hit: HitRow[] = []
  for (const row of scannedRows) {
    const run = runByBomId.get(row.bom_file_id)
    if (!run) continue
    const truth = pickTruthMatch(truthDocs, {
      description: row.description,
      manufacturerPN: null,
      normalizedData: row.normalized_data,
      packageRaw: row.package_raw,
      refdes: row.refdes,
    })
    if (!truth) continue
    const top = topByRowId.get(row.id)
    hit.push({
      bomIndex: run.index,
      bomFileId: run.bomFileId,
      versionLabel: run.versionLabel,
      bomRowId: row.id,
      rowNo: Number(row.row_no),
      refdes: row.refdes || '',
      description: row.description || '',
      truth,
      topMaterialId: top?.material_id ?? null,
      topSource: top?.match_source ?? null,
      topScore: top?.score === null || top?.score === undefined ? null : Number(top.score),
    })
  }

  const materialIds = new Set<string>()
  for (const item of hit) {
    if (item.topMaterialId) materialIds.add(item.topMaterialId)
    if (item.truth.expectedMaterialId) materialIds.add(item.truth.expectedMaterialId)
  }
  const meta = await loadMaterialMeta(materialIds)
  const categoryOf = (materialId: string | null) => (materialId ? (meta.get(materialId)?.category ?? null) : null)

  const checked = checkRowsAgainstTruth(
    hit.map((item) => ({
      rowId: item.bomRowId,
      rowNo: item.rowNo,
      refdes: item.refdes,
      description: item.description,
      truth: item.truth,
      sides: { result: { topMaterialId: item.topMaterialId, topMaterialCategory: categoryOf(item.topMaterialId) } },
    })),
    ['result'],
  )

  // 对不上的行：先按 BOM（最近有匹配的在前）、再按严重程度、最后按行号；只列所选的那一种
  const hitById = new Map(hit.map((item) => [item.bomRowId, item]))
  const severityOf = (value: TruthCheckKind) => TRUTH_CHECK_KINDS.indexOf(value)
  const listed = checked.rows
    .map((row): { row: TruthCheckRow; hit: HitRow; kind: TruthCheckKind } | null => {
      const item = hitById.get(row.rowId)
      const kindOfRow = row.sides.result.kind
      return item && kindOfRow ? { row, hit: item, kind: kindOfRow } : null
    })
    .filter((item): item is { row: TruthCheckRow; hit: HitRow; kind: TruthCheckKind } => item !== null)
    .sort((left, right) => left.hit.bomIndex - right.hit.bomIndex || severityOf(left.kind) - severityOf(right.kind) || left.row.rowNo - right.row.rowNo)
  const matched = kind ? listed.filter((item) => item.kind === kind) : listed
  const totalRows = matched.length
  const totalPages = Math.max(1, Math.ceil(totalRows / limit))
  const safePage = Math.min(page, totalPages)
  const rows = matched.slice((safePage - 1) * limit, safePage * limit).map((item) => {
    const topMeta = item.hit.topMaterialId ? meta.get(item.hit.topMaterialId) : undefined
    const expectedMeta = item.row.expectedMaterialId ? meta.get(item.row.expectedMaterialId) : undefined
    return {
      bomFileId: item.hit.bomFileId,
      bomRowId: item.hit.bomRowId,
      versionLabel: item.hit.versionLabel,
      rowNo: item.row.rowNo,
      refdes: item.row.refdes,
      description: item.row.description,
      truthCategory: item.row.truthCategory,
      expectedMaterial: item.row.expectedMaterialId
        ? { id: item.row.expectedMaterialId, code: expectedMeta?.code ?? '', name: expectedMeta?.name ?? '' }
        : null,
      top: item.hit.topMaterialId
        ? {
            materialId: item.hit.topMaterialId,
            code: topMeta?.code ?? '',
            name: topMeta?.name ?? '',
            category: topMeta?.category ?? '',
            source: item.hit.topSource,
            score: item.hit.topScore,
          }
        : null,
      kind: item.kind,
    }
  })

  return {
    generatedAt: new Date().toISOString(),
    ...bomBase,
    versionLabel: selected?.versionLabel ?? null,
    bomsChecked: scanned.length,
    limitReached: !selected && scanned.length < runs.length,
    truthTruncated,
    hits: checked.expected + checked.uncheckable,
    expected: checked.expected,
    withCategory: checked.withCategory,
    withExpectedMaterial: checked.withExpectedMaterial,
    uncheckable: checked.uncheckable,
    consistent: checked.consistent.result ?? 0,
    uncertain: checked.uncertain.result ?? 0,
    counts: checked.counts.result ?? emptyCounts(),
    rows,
    totalRows,
    page: safePage,
    limit,
    totalPages,
  }
}
