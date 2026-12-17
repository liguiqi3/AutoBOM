import { CONVERSION_STATES, conversionStateOf, isSamePart, substituteSourceOf, SUBSTITUTE_SOURCES, type ConversionState, type SubstituteSource } from '@autobom/core'

import type { BomFile, MatchingCandidate, User } from '@/payload-types'

import { can } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'

// 转换对比（清单第 188 节）：一份 BOM 的原始行（客户文件里的）与转换后的物料（公司物料库里匹配到的）左右并排，
// 逐格标出换了料的地方，每一行由人定「替代」还是「保留原厂」。结论不在这里写——走复核模块现有的逐行与批量接口
// （services/decisions.ts），这里只取数。行的状态由核心包的 conversionStateOf 判定，页面上计数与筛选都用同一个判定

export const CONVERSION_DIFF_DEFAULT_LIMIT = 100
export const CONVERSION_DIFF_MAX_LIMIT = 200

export type ConversionDiffQuery = { page?: number; limit?: number; q?: string; state?: string; onlyDiff?: boolean }

const BOM_NOT_FOUND = 'BOM 不存在或无权访问。'
export const CONVERSION_DIFF_MESSAGES = { BOM_NOT_FOUND } as const

type MaterialFields = {
  id: string
  materialCode: string
  normalizedName: string
  manufacturer: string
  manufacturerPN: string
  defaultPackage: string
}

export type ConversionCandidateView = MaterialFields & {
  candidateId: string
  rank: number
  score: number
  isSelected: boolean
  // 这一只候选是不是替代料、是哪一种替代来源（不是替代料时为 null）
  substituteSource: SubstituteSource | null
}

export type ConversionDiffRow = {
  id: string
  rowNo: number
  // 原始 BOM（客户文件里解析出来的值）
  refdes: string
  customerPartNumber: string
  manufacturerPN: string
  description: string
  packageRaw: string
  qty: number | null
  layer: string
  state: ConversionState
  // 转换后的物料：有人工结论时是结论选的那一只，没有时是最近一次运行里选中的候选（没有选中的按名次的第一个）
  converted: (MaterialFields & { source: 'review' | 'auto' }) | null
  // 转换后的物料与原始料号是同一只料（转换没有换料）
  samePart: boolean
  candidateCount: number
  // 首选是不是替代料（来自匹配运行写在行上的标记）
  substituteSource: SubstituteSource | null
  // 首选是不是并列的（同分的候选规格不同，要人挑）
  topTied: boolean
  unmatchedReason: string | null
  candidates: ConversionCandidateView[]
  // 最近一次运行里最新的那条结论
  decision: { action: string; comment: string; reviewedBy: string; reviewedAt: string } | null
}

type StateRecord = {
  id: string
  row_no: number | string
  refdes: string | null
  customer_part_number: string | null
  manufacturer_p_n: string | null
  description: string | null
  qty: number | string | null
  package_raw: string | null
  layer: string | null
  current_status: string
  substitute_source: string | null
  top_tied: boolean | null
  unmatched_reason: string | null
  candidate_count: number | string
  action: string | null
  decided_pn: string | null
  proposed_pn: string | null
}

// 整份 BOM 的行各取一行：原始值、行状态、最近一次运行里的候选数、最新结论的概要。整份一起取是为了计数与筛选不受分页影响
const STATE_SQL = `SELECT r.id, r.row_no, r.refdes, r.customer_part_number, r.manufacturer_p_n, r.description, r.qty, r.package_raw, r.layer,
       r.current_status::text AS current_status,
       r.normalized_data->'matchingDiagnostics'->>'substituteSource' AS substitute_source,
       COALESCE((r.normalized_data->'matchingDiagnostics'->>'topTied') = 'true', false) AS top_tied,
       r.normalized_data->'matchingDiagnostics'->>'unmatchedReason' AS unmatched_reason,
       (SELECT count(*) FROM matching_candidates c
         WHERE c.bom_row_id = r.id AND c.matching_run_id = NULLIF($2, '')::uuid) AS candidate_count,
       (SELECT v.action::text FROM bom_row_reviews v
         WHERE v.bom_row_id = r.id AND v.matching_run_id = NULLIF($2, '')::uuid
         ORDER BY v.created_at DESC, v.id DESC LIMIT 1) AS action,
       (SELECT COALESCE(vm.manufacturer_p_n, cm.manufacturer_p_n) FROM bom_row_reviews v
         LEFT JOIN matching_candidates sc ON sc.id = v.selected_candidate_id
         LEFT JOIN materials vm ON vm.id = v.selected_material_id
         LEFT JOIN materials cm ON cm.id = sc.material_id
         WHERE v.bom_row_id = r.id AND v.matching_run_id = NULLIF($2, '')::uuid
         ORDER BY v.created_at DESC, v.id DESC LIMIT 1) AS decided_pn,
       (SELECT pm.manufacturer_p_n FROM matching_candidates pc
         JOIN materials pm ON pm.id = pc.material_id
         WHERE pc.bom_row_id = r.id AND pc.matching_run_id = NULLIF($2, '')::uuid
         ORDER BY pc.is_selected DESC, pc.rank ASC, pc.id ASC LIMIT 1) AS proposed_pn
FROM bom_rows r
WHERE r.bom_file_id = $1
ORDER BY r.row_no, r.id`

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}
const relationObject = <T extends { id: string }>(value: unknown): T | null => (value && typeof value === 'object' && 'id' in value ? (value as T) : null)

const materialFields = (value: unknown): MaterialFields | null => {
  const material = relationObject<{ id: string } & Partial<Omit<MaterialFields, 'id'>>>(value)
  if (!material) return null
  return {
    id: String(material.id),
    materialCode: material.materialCode || '',
    normalizedName: material.normalizedName || '',
    manufacturer: material.manufacturer || '',
    manufacturerPN: material.manufacturerPN || '',
    defaultPackage: material.defaultPackage || '',
  }
}

const substituteSourceOfValue = (value: unknown): SubstituteSource | null =>
  typeof value === 'string' && (SUBSTITUTE_SOURCES as readonly string[]).includes(value) ? (value as SubstituteSource) : null

const reviewerName = (value: unknown) => {
  const account = relationObject<{ id: string; username?: string | null; email?: string | null }>(value)
  return account ? account.username || account.email || account.id : relationId(value)
}

const isConversionState = (value: string): value is ConversionState => (CONVERSION_STATES as readonly string[]).includes(value)

export const loadConversionDiff = async (bomFileId: string, user: User | null, query: ConversionDiffQuery = {}) => {
  const payload = await getPayloadClient()
  // 授权在这一步完成：显式 overrideAccess: false，客户范围之外的 BOM 由 bom-files 的访问控制拦下（页面转成 404）。
  // 之后的运行、候选、结论都以这份已授权的 BOM 为条件，沿用默认的 overrideAccess 让关系字段照常展开（与复核台同一做法）
  await payload.findByID({ collection: 'bom-files', id: bomFileId, user, depth: 0, overrideAccess: false })
  const bomFile = (await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 1 })) as BomFile
  const latestRun = (
    await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 0 })
  ).docs[0]
  const latestRunId = latestRun ? String(latestRun.id) : ''

  const records = (await getDbPool().query<StateRecord>(STATE_SQL, [bomFileId, latestRunId])).rows
  const baseRows = records.map((record) => {
    const candidateCount = Number(record.candidate_count) || 0
    const state = conversionStateOf({
      currentStatus: record.current_status,
      originalManufacturerPN: record.manufacturer_p_n,
      decidedManufacturerPN: record.decided_pn,
      candidateCount,
      action: record.action,
    })
    return {
      id: record.id,
      rowNo: Number(record.row_no) || 0,
      refdes: record.refdes || '',
      customerPartNumber: record.customer_part_number || '',
      manufacturerPN: record.manufacturer_p_n || '',
      description: record.description || '',
      packageRaw: record.package_raw || '',
      qty: record.qty === null || record.qty === undefined ? null : Number(record.qty),
      layer: record.layer || '',
      state,
      candidateCount,
      substituteSource: substituteSourceOfValue(record.substitute_source),
      topTied: Boolean(record.top_tied),
      unmatchedReason: record.unmatched_reason || null,
      // 下面三项只用来判定状态与计数，不回给页面
      action: record.action || '',
      decidedManufacturerPN: record.decided_pn || '',
      proposedManufacturerPN: record.proposed_pn || '',
    }
  })

  // 整份 BOM 按状态计数（不受筛选与分页影响）
  const stateCounts = Object.fromEntries(CONVERSION_STATES.map((state) => [state, 0])) as Record<ConversionState, number>
  for (const row of baseRows) stateCounts[row.state] += 1
  // 换了料的行：转换后的物料不是原始的那只料，或还没有物料（没有人工结论时按建议采用的物料算）
  const isDifferent = (row: (typeof baseRows)[number]) => {
    const effective = row.decidedManufacturerPN || row.proposedManufacturerPN
    return effective === '' || !isSamePart(row.manufacturerPN, effective)
  }
  const different = baseRows.filter(isDifferent).length

  // 「只看换了料的行」默认开着；页面在关掉时传 onlyDiff: false
  const onlyDiff = query.onlyDiff !== false
  const q = (query.q || '').trim().toLowerCase()
  const stateFilter = query.state && isConversionState(query.state) ? query.state : ''
  const filtered = baseRows.filter((row) => {
    if (stateFilter && row.state !== stateFilter) return false
    if (onlyDiff && !isDifferent(row)) return false
    if (!q) return true
    return [row.refdes, row.customerPartNumber, row.manufacturerPN, row.description, String(row.rowNo)].some((value) => value.toLowerCase().includes(q))
  })
  const page = Math.max(1, query.page || 1)
  const limit = Math.min(CONVERSION_DIFF_MAX_LIMIT, Math.max(1, query.limit || CONVERSION_DIFF_DEFAULT_LIMIT))
  const totalPages = Math.max(1, Math.ceil(filtered.length / limit))
  const safePage = Math.min(page, totalPages)
  const pageRows = filtered.slice((safePage - 1) * limit, safePage * limit)
  const pageIds = pageRows.map((row) => row.id)

  // 当前页的行再取候选与结论的明细（关系展开一层，物料与确认人直接带出来）
  const scoped = latestRunId !== '' && pageIds.length > 0
  const [candidatesResult, reviewsResult] = await Promise.all([
    scoped
      ? payload.find({
          collection: 'matching-candidates',
          where: { and: [{ matchingRun: { equals: latestRunId } }, { bomRow: { in: pageIds } }] },
          sort: 'rank',
          limit: 1000,
          depth: 1,
        })
      : Promise.resolve({ docs: [] as MatchingCandidate[] }),
    scoped
      ? payload.find({ collection: 'bom-row-reviews', where: { and: [{ matchingRun: { equals: latestRunId } }, { bomRow: { in: pageIds } }] }, sort: '-createdAt', limit: 1000, depth: 1 })
      : Promise.resolve({ docs: [] }),
  ])
  const candidatesByRow = new Map<string, ConversionCandidateView[]>()
  for (const candidate of candidatesResult.docs as MatchingCandidate[]) {
    const material = materialFields(candidate.material)
    if (!material) continue
    const rowId = relationId(candidate.bomRow)
    candidatesByRow.set(rowId, [
      ...(candidatesByRow.get(rowId) || []),
      {
        ...material,
        candidateId: String(candidate.id),
        rank: candidate.rank || 0,
        score: candidate.score || 0,
        isSelected: Boolean(candidate.isSelected),
        substituteSource: substituteSourceOf({ matchSource: candidate.matchSource, scoreBreakdown: candidate.scoreBreakdown }),
      },
    ])
  }
  const reviewByRow = new Map<string, Record<string, unknown>>()
  for (const review of reviewsResult.docs as Array<Record<string, unknown>>) {
    const rowId = relationId(review.bomRow)
    if (!reviewByRow.has(rowId)) reviewByRow.set(rowId, review)
  }

  const rows: ConversionDiffRow[] = pageRows.map((item) => {
    const { action, decidedManufacturerPN, ...row } = item
    const candidates = candidatesByRow.get(row.id) || []
    const review = reviewByRow.get(row.id)
    // 人工确认过的行（已替代，或确认的就是原始的那只料）：转换后的物料取结论选的
    const decidedByReview = row.state === 'substituted' || (row.state === 'kept' && action !== 'reject_all')
    const reviewMaterial = decidedByReview && review ? materialFields(review.selectedMaterial) : null
    const top = candidates.find((candidate) => candidate.isSelected) ?? candidates[0] ?? null
    const converted: ConversionDiffRow['converted'] = reviewMaterial
      ? { ...reviewMaterial, source: 'review' }
      : decidedByReview && decidedManufacturerPN
        ? // 结论选的物料展开不出来时（例如那只物料已经不在了），至少把料号给出来
          { id: '', materialCode: '', normalizedName: '', manufacturer: '', manufacturerPN: decidedManufacturerPN, defaultPackage: '', source: 'review' }
        : // 驳回全部候选、已忽略的行不显示建议采用的物料：转换后的 BOM 里它们就是原始的那一行
          row.state === 'pending' && top
          ? { ...top, source: 'auto' }
          : null
    return {
      ...row,
      converted,
      samePart: converted !== null && isSamePart(row.manufacturerPN, converted.manufacturerPN),
      candidates,
      decision:
        review && typeof review.action === 'string'
          ? {
              action: review.action,
              comment: typeof review.comment === 'string' ? review.comment : '',
              reviewedBy: reviewerName(review.reviewedBy),
              reviewedAt: typeof review.reviewedAt === 'string' ? review.reviewedAt : '',
            }
          : null,
    }
  })

  const customer = relationObject<{ id: string; name?: string; substitutePolicy?: string }>(bomFile.customer)
  const policy = customer?.substitutePolicy || 'allow'
  return {
    bomFile: {
      id: String(bomFile.id),
      versionLabel: bomFile.versionLabel || '',
      customerId: relationId(bomFile.customer),
      customerName: customer?.name || relationId(bomFile.customer),
      parseStatus: bomFile.parseStatus,
      projectName: bomFile.projectName || '',
    },
    // 有没有跑过匹配：没有运行时行都是「等待」，页面提示先去匹配
    hasRun: latestRunId !== '',
    latestRunId,
    stats: {
      total: baseRows.length,
      ...stateCounts,
      // 待处理的行（待定 + 未匹配）
      open: stateCounts.pending + stateCounts.unmatched,
      different,
    },
    pagination: { page: safePage, limit, totalDocs: filtered.length, totalPages, q: query.q || '', state: stateFilter, onlyDiff },
    // 客户此刻的替代料策略：require_approval 时确认替代料要写依据（与写结论的服务同一个来源）
    substitutePolicy: (policy === 'require_approval' || policy === 'strict_pn' ? policy : 'allow') as 'allow' | 'require_approval' | 'strict_pn',
    canReview: Boolean(user && can(user, 'bom.review')),
    rows,
  }
}

export type ConversionDiffData = Awaited<ReturnType<typeof loadConversionDiff>>
