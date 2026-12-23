import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { isTiedCandidate, substituteSourceOf } from '@autobom/core'
import { APIError } from 'payload'
import type { Payload, PayloadRequest, Where } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { canUseMaterial, libraryScopeOf, usableLibraryClause, withLibraryScope } from '@/modules/materials'
import { recordAudit } from '@/modules/platform'

import { assertLockedBomWritable, syncProgressLocked, withLockedReview, type LockedRow } from './lock'
import { recordInvalidation } from './approval'

// 结论写过之后：同步复核进度；一条审批（等着的或已通过的）因此作废时，在事务之外记一条审计（四眼审批，阶段 3-5）。
// 一条结论都没改的批量不作废审批
const settleProgress = async (payload: Payload, locked: LockedRow, client: PoolClient, bomFileId: string, user: Actor, changed: boolean) => {
  const progress = await syncProgressLocked(locked, client, bomFileId, { invalidateApproval: changed })
  await recordInvalidation(payload, bomFileId, progress.approvalInvalidated, user)
  return progress
}

// 人工确认的结论（平台蓝图 9.4、阶段 3-3）：单行的五种结论加「重新打开」，以及在一批行上统一做、做完可以撤销。
// 这里的逻辑原先写在两个路由里（bom-rows/[id]/review 与 bom/[id]/review-bulk），现在集中到本模块，路由只做校验与拼响应。
// 每次写入都在锁住这份 BOM 的事务里做（lock.ts）：一批行的确认记录、候选标记与行状态在同一个数据库事务里同进同退，
// 两个人同时处理同一份 BOM 时后到的按先到的结果判断。撤销不是删记录，而是给同一批行追加「重新打开」——确认记录只追加不改写

export const REVIEW_ACTIONS = ['confirm_candidate', 'manual_bind', 'reject_all', 'mark_pending', 'ignore_row', 'reopen'] as const
export type ReviewAction = (typeof REVIEW_ACTIONS)[number]

// 批量操作可选的动作。确认首选候选在记录里写成 confirm_candidate（选的是最近一次运行的第 1 候选）
export const BATCH_ACTIONS = ['confirm_top', 'reject_all', 'mark_pending', 'ignore_row', 'reopen'] as const
export type BatchAction = (typeof BATCH_ACTIONS)[number]

export type RowStatus = 'unprocessed' | 'parsed' | 'matched' | 'needs_review' | 'confirmed' | 'rejected' | 'ignored'
// 有了结论、不再待处理的行：重新打开只对它们有意义
export const DECIDED_STATUSES: readonly RowStatus[] = ['confirmed', 'rejected', 'ignored']

// 一次批量最多处理多少行（与原先「批量确认首选候选」的上限一致；更大的 BOM 分多次执行）
export const REVIEW_BATCH_LIMIT = 2000

const REVIEW_DENIED = '当前账号不能执行人工确认。'
const ROW_MISSING = 'BOM 行不存在。'
const BOM_MISSING = 'BOM 不存在。'
const SCOPE_DENIED_ROW = '当前账号无权确认该客户的 BOM 行。'
const SCOPE_DENIED_BOM = '当前账号无权确认该客户的 BOM。'
const NO_RUN = '该 BOM 尚无匹配运行记录，无法执行人工确认。'
const NOT_REOPENABLE = '这一行还在待处理中，没有可以重新打开的结论。'
const REMATCHING = '这份 BOM 正在重新匹配，等匹配完成后再处理。'
export const SUBSTITUTE_REASON_REQUIRED = '这个客户要求替代料重点复核：确认替代料时请写明核验依据。'

// 客户的替代料策略是「替代料需重点复核」时，确认替代料的结论必须带上依据（单行与批量都一样）。
// 按客户此刻的偏好判断，不按运行当时的快照：客户改了偏好，复核台的行为随之变，不用重跑匹配
const substituteReviewRequired = (locked: LockedRow) => locked.substitute_policy === 'require_approval'

// 五种结论对应的行状态（与重跑沿用结论时的回写一致）
const decidedStatus: Record<Exclude<ReviewAction, 'reopen'>, RowStatus> = {
  confirm_candidate: 'confirmed',
  manual_bind: 'confirmed',
  reject_all: 'rejected',
  mark_pending: 'needs_review',
  ignore_row: 'ignored',
}
// 批量动作落到每一行上的结论
const actionOfBatch: Record<BatchAction, ReviewAction> = {
  confirm_top: 'confirm_candidate',
  reject_all: 'reject_all',
  mark_pending: 'mark_pending',
  ignore_row: 'ignore_row',
  reopen: 'reopen',
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const isDecided = (status: string | null | undefined) => (DECIDED_STATUSES as readonly string[]).includes(status || '')
const isMatched = (status: string | null | undefined) => status === 'matched'

// 操作人的 ID：有「人工确认」权限点、并且拿得到 ID，确认记录与审计才记得到它名下
const reviewerId = (user: Actor): string => {
  const id = String(user?.id ?? '')
  if (!id || !can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  return id
}

// 撤销时写进备注里的原结论名称（备注是给人看的，按系统的默认语言写）
const DECISION_NAMES: Record<Exclude<ReviewAction, 'reopen'>, string> = {
  confirm_candidate: '确认候选',
  manual_bind: '手工绑定',
  reject_all: '全部驳回',
  mark_pending: '标记待处理',
  ignore_row: '忽略行',
}

export type ReviewInput = {
  action: ReviewAction
  candidateId?: string
  materialId?: string
  materialCode?: string
  comment?: string
}

export type RowDecisionResult = { reviewId: string; rowStatus: RowStatus; batchId: string; openRows: number }

type Decision = {
  rowId: string
  customerId: string
  matchingRunId: string
  action: ReviewAction
  // 确认候选时选中的候选与物料；其余结论为空
  selectedCandidateId?: string
  selectedMaterialId?: string
  comment: string
}

// 最近一次运行里这一行有没有候选。重新打开后行回到待处理：有候选是「已匹配」，没有候选是「待确认」
const hasCandidates = async (payload: Payload, req: PayloadRequest, rowId: string, matchingRunId: string) =>
  (
    await payload.count({
      collection: 'matching-candidates',
      where: { and: [{ bomRow: { equals: rowId } }, { matchingRun: { equals: matchingRunId } }] },
      overrideAccess: true,
      req,
    })
  ).totalDocs > 0

// 分页取完
const collectAll = async <T>(payload: Payload, req: PayloadRequest, collection: 'matching-candidates' | 'bom-row-reviews', where: Where, sort: string): Promise<T[]> => {
  const docs: T[] = []
  for (let page = 1; ; page += 1) {
    const result = await payload.find({ collection, where, sort, limit: 500, page, depth: 0, overrideAccess: true, req })
    docs.push(...(result.docs as T[]))
    if (!result.hasNextPage) return docs
  }
}

// 写一条结论：追加确认记录（审计由钩子落），回写候选的确认标记。候选历史不删，只调整标记
const appendDecision = async (payload: Payload, req: PayloadRequest, user: Actor, decision: Decision, reviewedAt: string, batchId: string) => {
  const review = await payload.create({
    collection: 'bom-row-reviews',
    data: {
      bomRow: decision.rowId,
      matchingRun: decision.matchingRunId,
      customer: decision.customerId,
      selectedCandidate: decision.selectedCandidateId,
      selectedMaterial: decision.selectedMaterialId,
      action: decision.action,
      comment: decision.comment,
      reviewedBy: reviewerId(user),
      reviewedAt,
      batchId,
    },
    // user 必须透传：审计钩子据此记录操作人（PRD §9.4 人工确认可回溯）
    user,
    overrideAccess: true,
    req,
  })
  const ofRow = { bomRow: { equals: decision.rowId } }
  const candidates = (data: Record<string, unknown>, where: Where) =>
    payload.update({ collection: 'matching-candidates', where, data, overrideAccess: true, req })
  if (decision.action === 'confirm_candidate' && decision.selectedCandidateId) {
    await candidates({ reviewStatus: 'confirmed', isSelected: true }, { ...ofRow, id: { equals: decision.selectedCandidateId } })
    // 这一行此前选中的候选取消选中
    await candidates({ isSelected: false }, { and: [ofRow, { isSelected: { equals: true } }, { id: { not_equals: decision.selectedCandidateId } }] })
  } else if (decision.action === 'reject_all') {
    await candidates({ reviewStatus: 'rejected', isSelected: false }, ofRow)
  } else if (decision.action === 'manual_bind') {
    // 选的是候选之外的物料：最近一次运行里的候选回到待确认
    await candidates({ reviewStatus: 'pending', isSelected: false }, { and: [ofRow, { matchingRun: { equals: decision.matchingRunId } }] })
  } else if (decision.action === 'reopen') {
    await candidates({ reviewStatus: 'pending', isSelected: false }, { and: [ofRow, { matchingRun: { equals: decision.matchingRunId } }] })
  }
  return review
}

// 行状态按目标状态分组回写，一个状态一条语句
const writeRowStatuses = async (payload: Payload, req: PayloadRequest, statuses: Map<RowStatus, string[]>) => {
  for (const [currentStatus, rowIds] of statuses) {
    await payload.update({ collection: 'bom-rows', where: { id: { in: rowIds } }, data: { currentStatus }, overrideAccess: true, req })
  }
}

// 正在重新匹配的 BOM 不做结论：匹配结束时按候选结果整体回写行状态，会把这期间写的结论冲掉
const assertNotRematching = (parseStatus: string) => {
  if (parseStatus === 'matching' || parseStatus === 'parsing') throw new APIError(REMATCHING, 422)
}

const latestRunIdOf = async (payload: Payload, bomFileId: string) =>
  (
    await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
  ).docs[0]?.id || ''

// 单行结论。校验的顺序与提示沿用原路由：权限点 → 行存在 → 数据范围 → 动作各自的参数 → 匹配运行
export const decideRow = async (payload: Payload, input: { rowId: string; user: Actor; decision: ReviewInput }): Promise<RowDecisionResult> => {
  const { rowId, user } = input
  const { action, candidateId, materialId, materialCode, comment } = input.decision
  if (!can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)

  const row = await payload.findByID({ collection: 'bom-rows', id: rowId, overrideAccess: true, depth: 0 }).catch(() => null)
  if (!row) throw new APIError(ROW_MISSING, 404)
  // 普通用户仅能确认自己客户范围内的行（staff 全量）
  const customerId = relationId(row.customer)
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED_ROW, 403)
  const bomFileId = relationId(row.bomFile)

  let selectedCandidateId: string | undefined
  let selectedMaterialId: string | undefined
  let matchingRunId = ''
  // 要确认的这个候选是不是替代料（参数、档位、描述关键词、料号模糊找到的）
  let candidateIsSubstitute = false

  if (action === 'confirm_candidate') {
    if (!candidateId) throw new APIError('确认候选时必须提供 candidateId。', 422)
    const candidate = await payload.findByID({ collection: 'matching-candidates', id: candidateId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!candidate) throw new APIError('候选记录不存在。', 404)
    if (relationId(candidate.bomRow) !== String(row.id)) throw new APIError('候选记录不属于该 BOM 行。', 422)
    selectedCandidateId = candidate.id
    selectedMaterialId = relationId(candidate.material) || undefined
    matchingRunId = relationId(candidate.matchingRun)
    candidateIsSubstitute = substituteSourceOf(candidate) !== null
  }

  if (action === 'manual_bind') {
    if (!materialId && !materialCode) throw new APIError('手工绑定时必须提供 materialId 或 materialCode。', 422)
    // 只认这个人用得了的库里的物料——系统库与他自己的私有库（清单第 205 节）。这里取物料越过访问控制，
    // 不按库判的话，知道编号或 ID 就能把这一行绑到别人私有库里的物料上。别人库里的料对他来说等于不存在，统一回「不存在」
    if (materialId) {
      const material = await payload.findByID({ collection: 'materials', id: materialId, depth: 0, overrideAccess: true }).catch(() => null)
      if (!material || !(await canUseMaterial(payload, user, material))) throw new APIError('物料不存在。', 404)
      selectedMaterialId = material.id
    } else {
      // 传编号的解析认两种写法：AB 编号（materialCode）与原编号（legacyCode，清单第 194 节——
      // 老工作簿、旧导出里写的还是原编号）。legacyCode 不设唯一（它不是键），
      // 一条编号对上不止一只物料时不悄悄挑一只，让调用方改用 materialId
      const scope = await libraryScopeOf(payload, user)
      const materials = await payload.find({
        collection: 'materials',
        where: withLibraryScope({ or: [{ materialCode: { equals: materialCode } }, { legacyCode: { equals: materialCode } }] }, usableLibraryClause(scope)),
        limit: 2,
        depth: 0,
        overrideAccess: true,
      })
      if (!materials.docs[0]) throw new APIError(`物料编码不存在：${materialCode}`, 404)
      if (materials.docs.length > 1) throw new APIError(`物料编码 ${materialCode} 对应 ${materials.totalDocs} 只物料，分不出是哪一只：请改用 materialId 或它的物料编码（AB 编号）。`, 422)
      selectedMaterialId = materials.docs[0].id
    }
  }

  // 未随候选确定运行时，使用该 BOM 最近一次匹配运行
  if (!matchingRunId) matchingRunId = await latestRunIdOf(payload, bomFileId)
  if (!matchingRunId) throw new APIError(NO_RUN, 422)

  const reviewedAt = new Date().toISOString()
  const batchId = randomUUID()
  return withLockedReview(bomFileId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    assertLockedBomWritable(locked)
    assertNotRematching(locked.parse_status)
    // 客户要求替代料重点复核：确认替代料必须写明依据。别的结论（手工绑定、驳回、待处理、忽略）不受影响
    if (action === 'confirm_candidate' && candidateIsSubstitute && substituteReviewRequired(locked) && !(comment || '').trim()) {
      throw new APIError(SUBSTITUTE_REASON_REQUIRED, 422)
    }
    const { review, rowStatus } = await runInTransaction(payload, async (req) => {
      if (action === 'reopen') {
        // 重新打开只对有了结论的行有意义（锁里再读一次，按别人刚提交的结果判断）
        const fresh = await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true, req })
        if (!isDecided(fresh.currentStatus)) throw new APIError(NOT_REOPENABLE, 422)
      }
      const decision: Decision = { rowId, customerId, matchingRunId, action, selectedCandidateId, selectedMaterialId, comment: comment || '' }
      const created = await appendDecision(payload, req, user, decision, reviewedAt, batchId)
      const rowStatus = action === 'reopen' ? (await hasCandidates(payload, req, rowId, matchingRunId) ? 'matched' : 'needs_review') : decidedStatus[action]
      await writeRowStatuses(payload, req, new Map([[rowStatus, [rowId]]]))
      return { review: created, rowStatus }
    })
    // 这条结论可能让这份 BOM 的待处理行清零（或重新出现）：同步「复核完成」状态
    const progress = await settleProgress(payload, locked, client, bomFileId, user, true)
    return { reviewId: review.id, rowStatus, batchId, openRows: progress.openRows }
  })
}

export type BatchResult = {
  batchId: string
  action: BatchAction
  matchingRunId: string
  // 实际写了结论的行
  changed: string[]
  // 没动的行：确认首选时没有第 1 候选或不是「已匹配」的行，重新打开时还在待处理的行，已经是目标状态的行
  skipped: string[]
  // 确认首选时没动的替代料行：客户要求替代料重点复核，而这一批没有写依据——留给逐行确认并写明依据
  needsReason: string[]
  // 确认首选时没动的并列行：首选与别的规格不同的候选同分，排第一只是因为同分时的先后——要人对照候选挑一只
  needsChoice: string[]
  openRows: number
}

// 一批行统一做一个动作。只动状态确实会变的行（已经是目标状态的跳过）——撤销时按「这一批让哪些行变了」来恢复
export const decideRows = async (
  payload: Payload,
  input: { bomFileId: string; user: Actor; action: BatchAction; rowIds: string[]; comment?: string },
): Promise<BatchResult> => {
  const { bomFileId, user, action } = input
  if (!can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  const rowIds = [...new Set((input.rowIds || []).filter(Boolean))]
  if (rowIds.length === 0) throw new APIError('没有选中任何行。', 422)
  if (rowIds.length > REVIEW_BATCH_LIMIT) throw new APIError(`一次最多处理 ${REVIEW_BATCH_LIMIT} 行，请分批操作。`, 422)
  const comment = (input.comment || '').trim()

  return withLockedReview(bomFileId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    if (!canAccessCustomer(user, locked.customer_id)) throw new APIError(SCOPE_DENIED_BOM, 403)
    assertLockedBomWritable(locked)
    assertNotRematching(locked.parse_status)
    const customerId = locked.customer_id || ''
    const matchingRunId = await latestRunIdOf(payload, bomFileId)
    if (action === 'confirm_top' && !matchingRunId) throw new APIError(NO_RUN, 422)

    const reviewedAt = new Date().toISOString()
    const batchId = randomUUID()
    const reasonRequired = action === 'confirm_top' && substituteReviewRequired(locked)
    const { changed, skipped, needsReason, needsChoice } = await runInTransaction(payload, async (req) => {
      const rows = await payload.find({
        collection: 'bom-rows',
        where: { and: [{ id: { in: rowIds } }, { bomFile: { equals: bomFileId } }] },
        sort: 'rowNo',
        limit: rowIds.length,
        depth: 0,
        overrideAccess: true,
        req,
      })
      if (rows.docs.length !== rowIds.length) throw new APIError('有选中的行不在这份 BOM 里。', 422)

      // 各行的第 1 候选（最近一次运行）：确认首选用；同时记下它是不是替代料、是不是并列的候选
      // （匹配运行把同分的其它候选记在首选的得分明细里；升级前完成的运行没有这一项，照旧确认）
      const topByRow = new Map<string, { id: string; material: string; substitute: boolean; tied: boolean }>()
      if (action === 'confirm_top') {
        const tops = await collectAll<{ id: string; bomRow: unknown; material: unknown; matchSource: string; scoreBreakdown: unknown }>(
          payload,
          req,
          'matching-candidates',
          { and: [{ matchingRun: { equals: matchingRunId } }, { rank: { equals: 1 } }] },
          'rank',
        )
        for (const candidate of tops) {
          const rowId = relationId(candidate.bomRow)
          if (rowId && !topByRow.has(rowId)) {
            topByRow.set(rowId, {
              id: candidate.id,
              material: relationId(candidate.material),
              substitute: substituteSourceOf(candidate) !== null,
              tied: isTiedCandidate(candidate),
            })
          }
        }
      }

      const decisions: Decision[] = []
      const skipped: string[] = []
      const needsReason: string[] = []
      const needsChoice: string[] = []
      const reviewAction = actionOfBatch[action]
      // 结论写成什么状态；重新打开要看这一行有没有候选，写的时候再定
      const targetStatus = reviewAction === 'reopen' ? null : decidedStatus[reviewAction]
      for (const row of rows.docs) {
        const rowId = String(row.id)
        const status = row.currentStatus || ''
        if (action === 'confirm_top') {
          // 只处理「已匹配」且拿得到第 1 候选的行；其余（已有结论、没有候选）不动
          const top = topByRow.get(rowId)
          if (isMatched(status) && top?.material) {
            // 首选并列的行不动：同分的候选规格不同，排第一只是因为同分时的先后，要人对照候选挑一只。记下来告诉调用方
            if (top.tied) {
              needsChoice.push(rowId)
            } else if (top.substitute && reasonRequired && !comment) {
              // 客户要求替代料重点复核、而这一批没有写依据：首选是替代料的行不动，记下来告诉调用方
              needsReason.push(rowId)
            } else {
              decisions.push({ rowId, customerId, matchingRunId, action: 'confirm_candidate', selectedCandidateId: top.id, selectedMaterialId: top.material, comment: comment || '批量确认首选候选' })
            }
          } else {
            skipped.push(rowId)
          }
          continue
        }
        // 已经是目标状态的行不动：重复忽略、重复驳回不算变化，撤销时也不该把它们翻回待处理
        if (targetStatus && status === targetStatus) {
          skipped.push(rowId)
          continue
        }
        if (reviewAction === 'reopen' && !isDecided(status)) {
          skipped.push(rowId)
          continue
        }
        decisions.push({ rowId, customerId, matchingRunId, action: reviewAction, comment })
      }

      const statuses = new Map<RowStatus, string[]>()
      for (const decision of decisions) {
        await appendDecision(payload, req, user, decision, reviewedAt, batchId)
        const rowStatus = decision.action === 'reopen' ? (await hasCandidates(payload, req, decision.rowId, matchingRunId) ? 'matched' : 'needs_review') : decidedStatus[decision.action]
        statuses.set(rowStatus, [...(statuses.get(rowStatus) || []), decision.rowId])
      }
      await writeRowStatuses(payload, req, statuses)

      // 批量动作本身落一条审计（逐行的确认记录另由钩子记录操作人）。一行都没动的批量不算动作，不记
      if (decisions.length > 0) {
        await recordAudit(
          payload,
          {
            actor: reviewerId(user),
            module: 'review',
            action: `review_batch_${action}`,
            targetType: 'bom-files',
            targetId: bomFileId,
            afterData: { batchId, action, changed: decisions.length, skipped: skipped.length, needsReason: needsReason.length, needsChoice: needsChoice.length, matchingRunId },
            meta: { rowIds: decisions.map((decision) => decision.rowId).slice(0, 100) },
          },
          { req },
        )
      }
      return { changed: decisions.map((decision) => decision.rowId), skipped, needsReason, needsChoice }
    })
    const progress = await settleProgress(payload, locked, client, bomFileId, user, changed.length > 0)
    return { batchId, action, matchingRunId, changed, skipped, needsReason, needsChoice, openRows: progress.openRows }
  })
}

export type UndoResult = { batchId: string; undoneBatchId: string; changed: string[]; skipped: string[]; openRows: number }

// 撤销一批：给这一批实际改动过的行追加「重新打开」。只撤销之后没人再动过的行——
// 行的当前状态还是这一批写出来的状态，并且这一批之后没有新的确认记录。「重新打开」那一批不能撤销（要恢复结论就重新做一次）
export const undoBatch = async (payload: Payload, input: { bomFileId: string; user: Actor; batchId: string }): Promise<UndoResult> => {
  const { bomFileId, user } = input
  const undoneBatchId = (input.batchId || '').trim()
  if (!can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  if (!undoneBatchId) throw new APIError('没有指定要撤销的批次。', 422)

  return withLockedReview(bomFileId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    if (!canAccessCustomer(user, locked.customer_id)) throw new APIError(SCOPE_DENIED_BOM, 403)
    assertLockedBomWritable(locked)
    assertNotRematching(locked.parse_status)
    const customerId = locked.customer_id || ''
    const matchingRunId = await latestRunIdOf(payload, bomFileId)
    if (!matchingRunId) throw new APIError(NO_RUN, 422)

    const reviewedAt = new Date().toISOString()
    const batchId = randomUUID()
    const { changed, skipped } = await runInTransaction(payload, async (req) => {
      type BatchReview = { id: string; bomRow: unknown; action: string; createdAt: string }
      const batch = await collectAll<BatchReview>(payload, req, 'bom-row-reviews', { batchId: { equals: undoneBatchId } }, 'createdAt')
      // 只认这份 BOM 名下的记录
      const own: BatchReview[] = []
      for (const review of batch) {
        const row = await payload.findByID({ collection: 'bom-rows', id: relationId(review.bomRow), depth: 0, overrideAccess: true, req }).catch(() => null)
        if (row && relationId(row.bomFile) === bomFileId) own.push(review)
      }
      if (own.length === 0) throw new APIError('这一批不存在，或者已经被处理过。', 404)
      if (own.some((review) => review.action === 'reopen')) throw new APIError('「重新打开」的那一批不能撤销；要恢复结论请重新做一次。', 422)

      // 这一批最后一条记录写下的时刻：之后这一行还有没有新的确认记录，按它判断
      const batchAt = own.map((review) => review.createdAt).sort().at(-1) || ''
      const decisions: Decision[] = []
      const skipped: string[] = []
      for (const review of own) {
        const rowId = relationId(review.bomRow)
        const row = await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true, req })
        const later = await payload.count({
          collection: 'bom-row-reviews',
          where: { and: [{ bomRow: { equals: rowId } }, { id: { not_equals: review.id } }, { createdAt: { greater_than_equal: batchAt } }] },
          overrideAccess: true,
          req,
        })
        const written = decidedStatus[review.action as Exclude<ReviewAction, 'reopen'>]
        // 状态已经不是这一批写出来的，或者之后又有人做过结论：不撤销，留给人工判断
        if (!row || !written || row.currentStatus !== written || later.totalDocs > 0) {
          skipped.push(rowId)
          continue
        }
        decisions.push({ rowId, customerId, matchingRunId, action: 'reopen', comment: `撤销：${DECISION_NAMES[review.action as Exclude<ReviewAction, 'reopen'>]}` })
      }

      const statuses = new Map<RowStatus, string[]>()
      for (const decision of decisions) {
        await appendDecision(payload, req, user, decision, reviewedAt, batchId)
        const rowStatus = (await hasCandidates(payload, req, decision.rowId, matchingRunId)) ? 'matched' : 'needs_review'
        statuses.set(rowStatus, [...(statuses.get(rowStatus) || []), decision.rowId])
      }
      await writeRowStatuses(payload, req, statuses)
      if (decisions.length > 0) {
        await recordAudit(
          payload,
          {
            actor: reviewerId(user),
            module: 'review',
            action: 'review_batch_undo',
            targetType: 'bom-files',
            targetId: bomFileId,
            afterData: { batchId, undoneBatchId, changed: decisions.length, skipped: skipped.length },
            meta: { rowIds: decisions.map((decision) => decision.rowId).slice(0, 100) },
          },
          { req },
        )
      }
      return { changed: decisions.map((decision) => decision.rowId), skipped }
    })
    const progress = await settleProgress(payload, locked, client, bomFileId, user, changed.length > 0)
    return { batchId, undoneBatchId, changed, skipped, openRows: progress.openRows }
  })
}
