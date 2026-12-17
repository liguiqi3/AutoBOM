import type { Where } from 'payload'
import { buildCandidateEvidence, classifyConfidence, SUBSTITUTE_SOURCES, type CandidateEvidence, type ConfidenceLevel, type SubstituteSource, type UnmatchedReason } from '@autobom/core'

import type { BomFile, BomRow, BomRowReview, MatchingCandidate, MatchingRun, User } from '@/payload-types'

import { can } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'

import { listMentionCandidates, listRowComments, type MentionCandidate, type RowCommentView } from './comments'
import { loadApprovalView } from './approval'
import { DECIDED_STATUSES } from './decisions'
import type { ReviewPriority } from './queue'

// 复核台（平台蓝图 9.4、阶段 3-3）的取数：一份 BOM 的行（只列待处理的，或全部）、最近一次运行的候选与结论。
// 页面是服务端渲染的，这里把一页要用的东西一次取齐；写结论走 review 模块的 decideRow / decideRows（接口在 app/api 下）

export const WORKBENCH_DEFAULT_LIMIT = 100
export const WORKBENCH_MAX_LIMIT = 200

// open 只列待处理的，all 列全部，substitutes 只列待处理里首选是替代料的行（客户偏好「替代料策略」在复核时的入口），
// tied 只列待处理里首选并列的行（同分的候选规格不同，要人对照候选挑一只）
export type WorkbenchView = 'open' | 'all' | 'substitutes' | 'tied'
export type ReviewWorkbenchQuery = { view?: string; q?: string; page?: number; limit?: number }
export type SubstitutePolicy = 'allow' | 'require_approval' | 'strict_pn'

const SUBSTITUTE_POLICIES: readonly string[] = ['allow', 'require_approval', 'strict_pn']

// 待处理里首选是替代料的行：标记由匹配运行写进 normalized_data.matchingDiagnostics.substituteSource
const OPEN_SUBSTITUTE_ROWS_SQL = `SELECT id FROM bom_rows
   WHERE bom_file_id = $1 AND current_status IN ('matched', 'needs_review')
     AND normalized_data->'matchingDiagnostics'->>'substituteSource' IS NOT NULL`
// 待处理里首选并列的行：标记由匹配运行写进 normalized_data.matchingDiagnostics.topTied（升级前完成的运行没有这一项）
const OPEN_TIED_ROWS_SQL = `SELECT id FROM bom_rows
   WHERE bom_file_id = $1 AND current_status IN ('matched', 'needs_review')
     AND normalized_data->'matchingDiagnostics'->>'topTied' = 'true'`

type JsonRecord = Record<string, unknown>

const asRecord = (value: unknown): JsonRecord => (value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {})

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

const relationObject = <T extends { id: string }>(value: unknown): T | null => (value && typeof value === 'object' && 'id' in value ? (value as T) : null)

// 行上的替代来源标记：不是四种来源之一的值一律当作没有
const substituteSourceOfRow = (normalizedData: unknown): SubstituteSource | null => {
  const value = asRecord(asRecord(normalizedData).matchingDiagnostics).substituteSource
  return typeof value === 'string' && (SUBSTITUTE_SOURCES as readonly string[]).includes(value) ? (value as SubstituteSource) : null
}

// 行上「首选并列」的标记：只有明确的 true 才算
const topTiedOfRow = (normalizedData: unknown): boolean => asRecord(asRecord(normalizedData).matchingDiagnostics).topTied === true

type MaterialView = {
  id: string
  materialCode: string
  normalizedName: string
  manufacturer: string
  manufacturerPN: string
  defaultPackage: string
  lifecycleStatus: string
}

const materialView = (value: unknown): MaterialView | null => {
  const material = relationObject<{ id: string; materialCode?: string | null; normalizedName?: string | null; manufacturer?: string | null; manufacturerPN?: string | null; defaultPackage?: string | null; lifecycleStatus?: string | null }>(value)
  if (!material) return null
  return {
    id: material.id,
    materialCode: material.materialCode || '',
    normalizedName: material.normalizedName || '',
    manufacturer: material.manufacturer || '',
    manufacturerPN: material.manufacturerPN || '',
    defaultPackage: material.defaultPackage || '',
    lifecycleStatus: material.lifecycleStatus || '',
  }
}

// 确认人的显示名：与复核队列一致（用户名优先，其次邮箱）
const reviewerName = (value: unknown) => {
  const account = relationObject<{ id: string; username?: string | null; email?: string | null }>(value)
  return account ? account.username || account.email || account.id : relationId(value)
}

export type WorkbenchCandidate = {
  id: string
  rank: number
  score: number
  matchSource: string
  confidence: ConfidenceLevel
  evidence: CandidateEvidence[]
  reasonSummary: string
  scoreBreakdown: JsonRecord
  reviewStatus: string
  isSelected: boolean
  material: MaterialView | null
}

export type WorkbenchReview = {
  id: string
  action: string
  comment: string
  reviewedBy: string
  reviewedAt: string
  selectedMaterial: { materialCode: string; normalizedName: string } | null
}

export type WorkbenchRow = {
  id: string
  rowNo: number
  refdes: string
  customerPartNumber: string
  manufacturerPN: string
  description: string
  qty: number | null
  packageRaw: string
  layer: string
  rawData: JsonRecord
  normalizedData: JsonRecord
  currentStatus: string
  // 未匹配原因（来自匹配管线写入 normalizedData.matchingDiagnostics.unmatchedReason）
  unmatchedReason: UnmatchedReason | null
  // 首选是不是替代料、是哪一种替代来源（来自匹配运行写入 normalizedData.matchingDiagnostics.substituteSource）；不是替代料或没有候选时为 null
  substituteSource: SubstituteSource | null
  // 首选是不是并列的（与别的规格不同的候选同分；来自匹配运行写入 normalizedData.matchingDiagnostics.topTied）
  topTied: boolean
  // 最近一次运行里的候选，按名次
  candidates: WorkbenchCandidate[]
  // 最近一次运行里的结论，新的在前
  history: WorkbenchReview[]
  // 这一行下的评论（阶段 3-4），旧的在前；内部备注只有带权限点的人拿得到
  comments: RowCommentView[]
}

export type ReviewWorkbenchData = Awaited<ReturnType<typeof loadReviewWorkbench>>

export const loadReviewWorkbench = async (bomFileId: string, user: User | null, query: ReviewWorkbenchQuery = {}) => {
  const page = Math.max(1, query.page || 1)
  const limit = Math.min(WORKBENCH_MAX_LIMIT, Math.max(1, query.limit || WORKBENCH_DEFAULT_LIMIT))
  const view: WorkbenchView = query.view === 'all' ? 'all' : query.view === 'substitutes' ? 'substitutes' : query.view === 'tied' ? 'tied' : 'open'
  const q = (query.q || '').trim()

  const payload = await getPayloadClient()
  // 授权在这一步完成：显式 overrideAccess: false，客户范围之外的 BOM 由 bom-files 的访问控制拦下（页面转成 404）。
  // 之后的行、候选、结论都以这份已授权的 BOM 为条件，并沿用默认的 overrideAccess 让关系字段照常展开
  await payload.findByID({ collection: 'bom-files', id: bomFileId, user, depth: 0, overrideAccess: false })
  const bomFile = (await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 2 })) as BomFile

  const clauses: Where[] = [{ bomFile: { equals: bomFileId } }]
  if (view === 'open') clauses.push({ currentStatus: { in: ['matched', 'needs_review'] } })
  // 待处理里首选是替代料 / 并列的行：整份文件一次取齐，「替代料」「并列」视图按它筛、页头的计数也用它
  const [substituteRows, tiedRows] = await Promise.all([
    getDbPool().query<{ id: string }>(OPEN_SUBSTITUTE_ROWS_SQL, [bomFileId]),
    getDbPool().query<{ id: string }>(OPEN_TIED_ROWS_SQL, [bomFileId]),
  ])
  const substituteOpenIds = substituteRows.rows.map((row) => row.id)
  const tiedOpenIds = tiedRows.rows.map((row) => row.id)
  if (view === 'substitutes') clauses.push({ id: { in: substituteOpenIds } })
  if (view === 'tied') clauses.push({ id: { in: tiedOpenIds } })
  if (q) {
    const numericRow = /^\d+$/.test(q) ? Number(q) : null
    clauses.push({
      or: [
        { refdes: { contains: q } },
        { customerPartNumber: { contains: q } },
        { manufacturerPN: { contains: q } },
        { description: { contains: q } },
        ...(numericRow !== null ? [{ rowNo: { equals: numericRow } }] : []),
      ],
    })
  }

  const [rowsResult, runsResult] = await Promise.all([
    payload.find({ collection: 'bom-rows', user, where: { and: clauses }, sort: 'rowNo', limit, page, depth: 1 }),
    payload.find({ collection: 'matching-runs', user, where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 2 }),
  ])
  const rows = rowsResult.docs as BomRow[]
  const latestRun = (runsResult.docs as MatchingRun[])[0]

  // 整份文件的行数按状态汇总（不受当前页与筛选影响）
  const statusRows = (
    await getDbPool().query<{ current_status: string; n: number }>('SELECT current_status, count(*)::int AS n FROM bom_rows WHERE bom_file_id = $1 GROUP BY 1', [bomFileId])
  ).rows
  const countOf = (statuses: string[]) => statusRows.filter((row) => statuses.includes(row.current_status)).reduce((sum, row) => sum + Number(row.n), 0)
  const totalRows = statusRows.reduce((sum, row) => sum + Number(row.n), 0)
  const matchedOpen = countOf(['matched'])
  const needsReviewOpen = countOf(['needs_review'])

  const rowIds = rows.map((row) => row.id)
  const scoped = rowIds.length > 0 && Boolean(latestRun)
  const [candidatesResult, reviewsResult, commentsResult, mentionResult] = await Promise.all([
    scoped
      ? payload.find({
          collection: 'matching-candidates',
          user,
          where: { and: [{ matchingRun: { equals: latestRun.id } }, { bomRow: { in: rowIds } }] },
          sort: 'rank',
          limit: 1000,
          depth: 2,
        })
      : Promise.resolve({ docs: [] as MatchingCandidate[] }),
    scoped
      ? payload.find({
          collection: 'bom-row-reviews',
          user,
          where: { and: [{ matchingRun: { equals: latestRun.id } }, { bomRow: { in: rowIds } }] },
          sort: '-createdAt',
          limit: 1000,
          depth: 2,
        })
      : Promise.resolve({ docs: [] as BomRowReview[] }),
    // 行评论（阶段 3-4）：整份 BOM 的一次取完，行列表上的条数与右侧的评论都从这里来
    user ? listRowComments(payload, { bomFileId, user }) : Promise.resolve([] as RowCommentView[]),
    user && can(user, 'bom.review')
      ? listMentionCandidates(payload, relationId(bomFile.customer), String(user.id))
      : Promise.resolve([] as MentionCandidate[]),
  ])
  const commentsByRow = new Map<string, RowCommentView[]>()
  for (const comment of commentsResult) commentsByRow.set(comment.rowId, [...(commentsByRow.get(comment.rowId) || []), comment])

  const candidatesByRow = new Map<string, WorkbenchCandidate[]>()
  for (const candidate of candidatesResult.docs as MatchingCandidate[]) {
    const rowId = relationId(candidate.bomRow)
    const breakdown = asRecord(candidate.scoreBreakdown)
    const matchSource = (candidate.matchSource || 'rule') as 'pn' | 'precise' | 'gear' | 'rule' | 'truth'
    const confidence =
      breakdown.confidence === 'high' || breakdown.confidence === 'medium' || breakdown.confidence === 'low'
        ? (breakdown.confidence as ConfidenceLevel)
        : classifyConfidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
    const evidence = Array.isArray(breakdown.evidence)
      ? (breakdown.evidence as CandidateEvidence[])
      : buildCandidateEvidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
    candidatesByRow.set(rowId, [
      ...(candidatesByRow.get(rowId) || []),
      {
        id: candidate.id,
        rank: candidate.rank,
        score: candidate.score,
        matchSource,
        confidence,
        evidence,
        reasonSummary: candidate.reasonSummary || '',
        scoreBreakdown: breakdown,
        reviewStatus: candidate.reviewStatus || 'pending',
        isSelected: Boolean(candidate.isSelected),
        material: materialView(candidate.material),
      },
    ])
  }
  const historyByRow = new Map<string, WorkbenchReview[]>()
  for (const review of reviewsResult.docs as BomRowReview[]) {
    const rowId = relationId(review.bomRow)
    const selected = materialView(review.selectedMaterial)
    historyByRow.set(rowId, [
      ...(historyByRow.get(rowId) || []),
      {
        id: review.id,
        action: review.action,
        comment: review.comment || '',
        reviewedBy: reviewerName(review.reviewedBy),
        reviewedAt: review.reviewedAt,
        selectedMaterial: selected ? { materialCode: selected.materialCode, normalizedName: selected.normalizedName } : null,
      },
    ])
  }

  const runStats = asRecord(latestRun?.stats)
  const exportFileId = typeof runStats.conversionFile === 'string' ? runStats.conversionFile : ''
  const dueAt = bomFile.reviewDueAt || null
  const completedAt = bomFile.reviewCompletedAt || null
  // 四眼审批（阶段 3-5）：状态、经过与当前账号能不能申请 / 审批
  const approval = await loadApprovalView(payload, bomFileId, user)

  return {
    bomFile: {
      id: bomFile.id,
      versionLabel: bomFile.versionLabel,
      customerId: relationId(bomFile.customer),
      customerName: relationObject<{ id: string; name?: string }>(bomFile.customer)?.name || relationId(bomFile.customer),
      parseStatus: bomFile.parseStatus,
    },
    review: {
      priority: (bomFile.reviewPriority as ReviewPriority) || 'normal',
      dueAt,
      overdue: Boolean(dueAt && !completedAt && new Date(dueAt).getTime() < Date.now()),
      projectName: bomFile.projectName || '',
      assigneeId: relationId(bomFile.reviewAssignee),
      assigneeName:
        relationObject<{ id: string; username?: string | null; email?: string | null }>(bomFile.reviewAssignee)?.username ||
        relationObject<{ id: string; email?: string | null }>(bomFile.reviewAssignee)?.email ||
        relationId(bomFile.reviewAssignee),
      completedAt,
    },
    stats: {
      totalRows,
      openRows: matchedOpen + needsReviewOpen,
      matchedOpen,
      needsReviewOpen,
      decidedRows: countOf([...DECIDED_STATUSES]),
      confirmed: countOf(['confirmed']),
      rejected: countOf(['rejected']),
      ignored: countOf(['ignored']),
      // 待处理里首选是替代料的行数
      substituteOpen: substituteOpenIds.length,
      // 待处理里首选并列的行数
      tiedOpen: tiedOpenIds.length,
    },
    pagination: { page, limit, view, q, totalDocs: rowsResult.totalDocs, totalPages: rowsResult.totalPages },
    latestRunId: latestRun?.id || '',
    // 客户此刻的替代料策略：require_approval 时确认替代料要写依据（与写结论的服务同一个来源）
    substitutePolicy: (() => {
      const value = relationObject<{ id: string; substitutePolicy?: string }>(bomFile.customer)?.substitutePolicy || 'allow'
      return (SUBSTITUTE_POLICIES.includes(value) ? value : 'allow') as SubstitutePolicy
    })(),
    // 最近一次导出（有就给下载入口）；导出时还有待处理行的是草稿
    exportFile: exportFileId ? { id: exportFileId, filename: typeof runStats.conversionFilename === 'string' ? runStats.conversionFilename : '', openRowsAtExport: Number(runStats.exportOpenRows || 0) } : null,
    canReview: Boolean(user && can(user, 'bom.review')),
    canExport: Boolean(user && can(user, 'bom.export')),
    approval,
    // 能不能写内部备注（阶段 3-4）；可以被提及的人只有能评论的才给
    canNoteInternal: Boolean(user && can(user, 'review.note')),
    mentionCandidates: mentionResult,
    rows: rows.map((row) => ({
      id: row.id,
      rowNo: row.rowNo,
      refdes: row.refdes || '',
      customerPartNumber: row.customerPartNumber || '',
      manufacturerPN: row.manufacturerPN || '',
      description: row.description || '',
      qty: row.qty ?? null,
      packageRaw: row.packageRaw || '',
      layer: row.layer || '',
      rawData: asRecord(row.rawData),
      normalizedData: asRecord(row.normalizedData),
      currentStatus: row.currentStatus || 'unprocessed',
      unmatchedReason: (() => {
        const diag = asRecord(asRecord(row.normalizedData).matchingDiagnostics)
        return typeof diag.unmatchedReason === 'string' ? (diag.unmatchedReason as UnmatchedReason) : null
      })(),
      substituteSource: substituteSourceOfRow(row.normalizedData),
      topTied: topTiedOfRow(row.normalizedData),
      candidates: candidatesByRow.get(row.id) || [],
      history: historyByRow.get(row.id) || [],
      comments: commentsByRow.get(row.id) || [],
    })),
  }
}
