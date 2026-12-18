import { randomUUID } from 'node:crypto'
import { APIError } from 'payload'
import type { Payload, PayloadRequest, Where } from 'payload'
import { diffBomVersions, type BomDiffKind, type BomDiffRowInput } from '@autobom/core'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { recordAudit } from '@/modules/platform'

import { recordInvalidation } from './approval'
import { DECIDED_STATUSES, type ReviewAction, type RowStatus } from './decisions'
import { assertLockedBomWritable, syncProgressLocked, withLockedReview } from './lock'

// 跨版复核结论沿用（蓝图 4.4、阶段 5 N5-02）：
// 客户新发一版 BOM 后，对比旧版与新版，把旧版已完成人工复核且在新版中未变化（或用户显式允许的纯位号移动）的行的结论
// 原子地沿用到新版最新匹配运行上，避免工程师重复复核。
// 所有写入均在锁住目标 BOM 的数据库事务里执行，追加 bom-row-reviews（永不覆写历史），并同步完成状态与四眼审批作废

const SIGN_IN_REQUIRED = '请先登录后再沿用复核结论。'
const REVIEW_DENIED = '当前账号不能执行人工确认。'
const BOM_MISSING = '基准或目标 BOM 不存在。'
const SCOPE_DENIED = '当前账号无权对该客户的 BOM 执行结论沿用。'
const SAME_BOM = '基准版本与目标版本不能是同一份 BOM。'
const CUSTOMER_MISMATCH = '只能在同一客户的两份 BOM 之间沿用复核结论。'
const NO_TARGET_RUN = '目标 BOM 尚无匹配运行记录，无法沿用复核结论。'
const TARGET_BUSY = '目标 BOM 正在解析或匹配中，请等待完成后再沿用结论。'

const decidedStatusByAction: Record<Exclude<ReviewAction, 'reopen'>, RowStatus> = {
  confirm_candidate: 'confirmed',
  manual_bind: 'confirmed',
  reject_all: 'rejected',
  mark_pending: 'needs_review',
  ignore_row: 'ignored',
}

const isDecided = (status: string | null | undefined) => (DECIDED_STATUSES as readonly string[]).includes(status || '')

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const collectAll = async <T>(
  payload: Payload,
  collection: 'bom-rows' | 'bom-row-reviews' | 'matching-candidates',
  where: Where,
  sort: string,
  req?: PayloadRequest,
): Promise<T[]> => {
  const docs: T[] = []
  for (let page = 1; ; page += 1) {
    const res = await payload.find({ collection, where, sort, limit: 500, page, depth: 0, overrideAccess: true, req })
    docs.push(...(res.docs as unknown as T[]))
    if (!res.hasNextPage) return docs
  }
}

export type CarryOverInput = {
  baseBomId: string
  targetBomId: string
  user: Actor
  // 指定只沿用这些目标行 ID；省略表示沿用全部符合条件的未变化行
  rowIds?: string[]
  // 是否同时沿用「仅位号移动、规格与数量完全未变」的行（默认 false，保守只沿用完全未变化的行）
  includeRefdesMoved?: boolean
  // 只沿用哪些差异类型（换版对比里逐行取舍「保留原始」时指定变更或位号移动；清单第 191 节）。省略时按 includeRefdesMoved 定
  kinds?: readonly BomDiffKind[]
}

// 沿用到新版的那几行：旧版的行与新版的行怎么对应。换版沿用还要把旧版这一行引用的子 BOM 一起带过去（清单第 192 节），
// 那是 BOM 模块的事，这里只把对应关系交出去
export type CarryOverPair = { baseRowId: string; targetRowId: string }

export type CarryOverResult = {
  batchId: string
  baseBomId: string
  targetBomId: string
  carriedCount: number
  skippedCount: number
  carriedRowIds: string[]
  carriedPairs: CarryOverPair[]
  openRows: number
  completedAt: string | null
}

type RawBomRow = {
  id: string
  rowNo: number
  refdes?: string | null
  customerPartNumber?: string | null
  manufacturerPN?: string | null
  description?: string | null
  packageRaw?: string | null
  qty?: number | null
  layer?: string | null
  currentStatus?: string | null
}

type RawReview = {
  id: string
  bomRow: unknown
  action: ReviewAction
  selectedMaterial?: unknown
  comment?: string | null
}

type RawCandidate = {
  id: string
  bomRow: unknown
  material: unknown
}

const toDiffInput = (row: RawBomRow): BomDiffRowInput => ({
  rowId: String(row.id),
  rowNo: Number(row.rowNo ?? 0),
  refdes: row.refdes ?? '',
  customerPartNumber: row.customerPartNumber ?? '',
  manufacturerPN: row.manufacturerPN ?? '',
  description: row.description ?? '',
  packageRaw: row.packageRaw ?? '',
  qty: typeof row.qty === 'number' ? row.qty : null,
  layer: row.layer ?? '',
})

const executeCarryOver = async (
  payload: Payload,
  options: {
    baseBomId: string
    targetBomId: string
    actorId: string
    auditUser?: Actor
    rowIds?: string[]
    includeRefdesMoved?: boolean
    kinds?: readonly BomDiffKind[]
  },
): Promise<CarryOverResult> => {
  const { baseBomId, targetBomId, actorId, auditUser, rowIds, includeRefdesMoved = false } = options
  if (baseBomId === targetBomId) throw new APIError(SAME_BOM, 422)

  const [baseBom, targetBom] = await Promise.all([
    payload.findByID({ collection: 'bom-files', id: baseBomId, depth: 0, overrideAccess: true }).catch(() => null),
    payload.findByID({ collection: 'bom-files', id: targetBomId, depth: 0, overrideAccess: true }).catch(() => null),
  ])
  if (!baseBom || !targetBom) throw new APIError(BOM_MISSING, 404)

  const baseCustomerId = relationId(baseBom.customer)
  const targetCustomerId = relationId(targetBom.customer)
  if (!baseCustomerId || baseCustomerId !== targetCustomerId) throw new APIError(CUSTOMER_MISMATCH, 422)

  if (auditUser && !canAccessCustomer(auditUser, targetCustomerId)) {
    throw new APIError(SCOPE_DENIED, 403)
  }

  const [baseRuns, targetRuns, baseRows, targetRows] = await Promise.all([
    payload.find({ collection: 'matching-runs', where: { bomFile: { equals: baseBomId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true }),
    payload.find({ collection: 'matching-runs', where: { bomFile: { equals: targetBomId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true }),
    collectAll<RawBomRow>(payload, 'bom-rows', { bomFile: { equals: baseBomId } }, 'rowNo'),
    collectAll<RawBomRow>(payload, 'bom-rows', { bomFile: { equals: targetBomId } }, 'rowNo'),
  ])

  const targetRunId = targetRuns.docs[0]?.id ? String(targetRuns.docs[0].id) : ''
  if (!targetRunId) throw new APIError(NO_TARGET_RUN, 422)

  const baseRunId = baseRuns.docs[0]?.id ? String(baseRuns.docs[0].id) : ''
  const [baseReviews, targetCandidates] = await Promise.all([
    baseRunId ? collectAll<RawReview>(payload, 'bom-row-reviews', { matchingRun: { equals: baseRunId } }, '-reviewedAt') : Promise.resolve([]),
    collectAll<RawCandidate>(payload, 'matching-candidates', { matchingRun: { equals: targetRunId } }, 'rank'),
  ])

  const latestBaseReview = new Map<string, RawReview>()
  for (const rev of baseReviews) {
    const rid = relationId(rev.bomRow)
    if (rid && !latestBaseReview.has(rid)) latestBaseReview.set(rid, rev)
  }

  const targetCandByRowMat = new Map<string, string>()
  for (const cand of targetCandidates) {
    const key = `${relationId(cand.bomRow)}|${relationId(cand.material)}`
    if (!targetCandByRowMat.has(key)) targetCandByRowMat.set(key, String(cand.id))
  }

  const targetRowMap = new Map(targetRows.map((row) => [String(row.id), row]))
  const filterSet = rowIds && rowIds.length > 0 ? new Set(rowIds) : null

  const diff = diffBomVersions(baseRows.map(toDiffInput), targetRows.map(toDiffInput))
  const allowedKinds = new Set<BomDiffKind>(options.kinds ?? (includeRefdesMoved ? ['unchanged', 'refdes_moved'] : ['unchanged']))

  type PlannedCarry = {
    baseRowId: string
    targetRowId: string
    action: Exclude<ReviewAction, 'reopen'>
    selectedCandidateId?: string
    selectedMaterialId?: string
    comment: string
    nextStatus: RowStatus
  }

  const planned: PlannedCarry[] = []
  let skippedCount = 0
  const baseLabel = String(baseBom.versionLabel ?? baseBomId)

  for (const entry of diff.entries) {
    if (!entry.base || !entry.target) continue
    if (!allowedKinds.has(entry.kind)) continue
    if (filterSet && !filterSet.has(entry.target.rowId)) continue

    const baseRev = latestBaseReview.get(entry.base.rowId)
    if (!baseRev || baseRev.action === 'reopen') {
      skippedCount += 1
      continue
    }
    const targetRow = targetRowMap.get(entry.target.rowId)
    if (!targetRow || isDecided(targetRow.currentStatus)) {
      skippedCount += 1
      continue
    }

    const materialId = relationId(baseRev.selectedMaterial) || undefined
    let action: Exclude<ReviewAction, 'reopen'> = baseRev.action
    let selectedCandidateId: string | undefined
    if (action === 'confirm_candidate') {
      const matchedCand = materialId ? targetCandByRowMat.get(`${entry.target.rowId}|${materialId}`) : undefined
      if (matchedCand) {
        selectedCandidateId = matchedCand
      } else if (materialId) {
        // 新版候选集因规则变动不再含该候选时，以手工绑定保住旧版已确认的物料，不丢结论
        action = 'manual_bind'
      } else {
        skippedCount += 1
        continue
      }
    } else if (action === 'manual_bind' && !materialId) {
      skippedCount += 1
      continue
    }

    const prefix = entry.kind === 'refdes_moved' ? `沿用自 ${baseLabel}（位号移动）` : `沿用自 ${baseLabel}`
    const prevComment = String(baseRev.comment ?? '').trim()
    const comment = prevComment ? `${prefix}：${prevComment}` : prefix
    planned.push({
      baseRowId: entry.base.rowId,
      targetRowId: entry.target.rowId,
      action,
      selectedCandidateId,
      selectedMaterialId: materialId,
      comment: comment.slice(0, 1000),
      nextStatus: decidedStatusByAction[action],
    })
  }

  const batchId = randomUUID()
  const reviewedAt = new Date().toISOString()

  // 锁住目标 BOM：防并发复核/重跑交错，并原子同步完成时间与作废旧四眼审批
  const settled = await withLockedReview(targetBomId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    assertLockedBomWritable(locked)
    if (locked.parse_status === 'parsing' || locked.parse_status === 'matching') {
      throw new APIError(TARGET_BUSY, 422)
    }

    if (planned.length > 0) {
      await runInTransaction(payload, async (req) => {
        const statuses = new Map<RowStatus, string[]>()
        for (const item of planned) {
          await payload.create({
            collection: 'bom-row-reviews',
            data: {
              bomRow: item.targetRowId,
              matchingRun: targetRunId,
              customer: targetCustomerId,
              selectedCandidate: item.selectedCandidateId,
              selectedMaterial: item.selectedMaterialId,
              action: item.action,
              comment: item.comment,
              reviewedBy: actorId,
              reviewedAt,
              batchId,
            },
            user: auditUser,
            overrideAccess: true,
            req,
          })
          const ofRow = { bomRow: { equals: item.targetRowId } }
          if (item.action === 'confirm_candidate' && item.selectedCandidateId) {
            await payload.update({
              collection: 'matching-candidates',
              where: { ...ofRow, id: { equals: item.selectedCandidateId } },
              data: { reviewStatus: 'confirmed', isSelected: true },
              overrideAccess: true,
              req,
            })
            await payload.update({
              collection: 'matching-candidates',
              where: { and: [ofRow, { isSelected: { equals: true } }, { id: { not_equals: item.selectedCandidateId } }] },
              data: { isSelected: false },
              overrideAccess: true,
              req,
            })
          } else if (item.action === 'reject_all') {
            await payload.update({
              collection: 'matching-candidates',
              where: ofRow,
              data: { reviewStatus: 'rejected', isSelected: false },
              overrideAccess: true,
              req,
            })
          }
          const bucket = statuses.get(item.nextStatus) ?? []
          bucket.push(item.targetRowId)
          statuses.set(item.nextStatus, bucket)
        }
        for (const [currentStatus, ids] of statuses) {
          await payload.update({
            collection: 'bom-rows',
            where: { id: { in: ids } },
            data: { currentStatus },
            overrideAccess: true,
            req,
          })
        }
      })
    }

    const progress = await syncProgressLocked(locked, client, targetBomId, { invalidateApproval: planned.length > 0 })
    return progress
  })

  if (planned.length > 0) {
    await recordInvalidation(payload, targetBomId, settled.approvalInvalidated, auditUser)
    await recordAudit(payload, {
      actor: actorId,
      module: 'review',
      action: 'review_carry_over',
      targetType: 'bom-files',
      targetId: targetBomId,
      afterData: {
        baseBomId,
        batchId,
        includeRefdesMoved,
        carriedCount: planned.length,
        skippedCount,
        carriedRowIds: planned.map((item) => item.targetRowId),
      },
    })
  }

  return {
    batchId,
    baseBomId,
    targetBomId,
    carriedCount: planned.length,
    skippedCount,
    carriedRowIds: planned.map((item) => item.targetRowId),
    carriedPairs: planned.map((item) => ({ baseRowId: item.baseRowId, targetRowId: item.targetRowId })),
    openRows: settled.openRows,
    completedAt: settled.completedAt,
  }
}

// 用户手动触发的跨版结论沿用（带完整权限点与客户范围守卫）
export const carryOverReviews = async (payload: Payload, input: CarryOverInput): Promise<CarryOverResult> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const actorId = String(input.user.id ?? '')
  if (!actorId || !can(input.user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  const baseBomId = String(input.baseBomId ?? '').trim()
  const targetBomId = String(input.targetBomId ?? '').trim()
  if (!baseBomId || !targetBomId) throw new APIError(BOM_MISSING, 422)
  return executeCarryOver(payload, {
    baseBomId,
    targetBomId,
    actorId,
    auditUser: input.user,
    rowIds: input.rowIds,
    includeRefdesMoved: input.includeRefdesMoved,
    kinds: input.kinds,
  })
}

// 导入 Worker 在新 BOM 匹配完成后自动沿用同项目上一版未变化行的人工结论（仅在用户上传时显式勾选时调用）
export const carryOverReviewsForImport = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; actorId: string },
): Promise<CarryOverResult> =>
  executeCarryOver(payload, {
    baseBomId: input.baseBomId,
    targetBomId: input.targetBomId,
    actorId: input.actorId,
    includeRefdesMoved: false,
  })

export const CARRY_OVER_MESSAGES = {
  SIGN_IN_REQUIRED,
  REVIEW_DENIED,
  BOM_MISSING,
  SCOPE_DENIED,
  SAME_BOM,
  CUSTOMER_MISMATCH,
  NO_TARGET_RUN,
  TARGET_BUSY,
} as const
