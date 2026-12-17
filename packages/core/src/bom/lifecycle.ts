// BOM 生命周期状态机（蓝图 4.4 / N5-03）：
//   存储态：lifecycleStatus（active | delivered | archived）+ frozen（boolean）
//   推导态：把解析/匹配进度、复核进度、四眼审批与存储态合成对外展示的阶段：
//     converting       转化中（uploaded / parsing / parsed / matching）
//     failed           转化失败（parseStatus === 'failed'）
//     pending_review   待复核（匹配完成、尚有待处理行、无人领取且尚未做过人工确认）
//     in_review        复核中（匹配完成、尚有待处理行、已领取/分派或已做过人工确认）
//     pending_approval 待审批（所有行已决、客户要求四眼审批且尚未通过）
//     ready_to_deliver 待交付（所有行已决、不需要审批或审批已通过，尚未标记已交付）
//     delivered        已交付（已正式交付给客户）
//     archived         已归档（不再活跃，只读留档）
//
// 写锁规则：frozen = true，或 lifecycleStatus ∈ { delivered, archived } 时，拒绝所有修改类操作
// （人工确认/批量/重新打开、结论沿用、复核队列领取/分派/分诊、四眼审批、行评论、重跑匹配、重新解析）。
// 导出与查看不受冻结和已交付限制，以便随时重导出或核对。

export const BOM_LIFECYCLE_STATUSES = ['active', 'delivered', 'archived'] as const
export type BomLifecycleStatus = (typeof BOM_LIFECYCLE_STATUSES)[number]

export const BOM_DERIVATION_KINDS = ['upload', 'merge', 'split'] as const
export type BomDerivationKind = (typeof BOM_DERIVATION_KINDS)[number]

export const BOM_STAGES = [
  'converting',
  'failed',
  'pending_review',
  'in_review',
  'pending_approval',
  'ready_to_deliver',
  'delivered',
  'archived',
] as const
export type BomStage = (typeof BOM_STAGES)[number]

export const BOM_LIFECYCLE_ACTIONS = ['deliver', 'reopen_delivery', 'archive', 'unarchive', 'freeze', 'unfreeze'] as const
export type BomLifecycleAction = (typeof BOM_LIFECYCLE_ACTIONS)[number]

export type BomWriteLockReason = 'archived' | 'delivered' | 'frozen'

export type BomStageInput = {
  parseStatus: string
  lifecycleStatus?: string | null
  frozen?: boolean | null
  totalRows: number
  openRows: number
  reviewedRows?: number
  hasAssignee?: boolean
  reviewCompletedAt?: string | Date | null
  approvalRequired?: boolean
  approvalStatus?: string | null
}

export const normalizeLifecycleStatus = (value: unknown): BomLifecycleStatus => {
  if (value === 'delivered' || value === 'archived') return value
  return 'active'
}

export const bomWriteLockReason = (input: { lifecycleStatus?: string | null; frozen?: boolean | null }): BomWriteLockReason | null => {
  const lifecycle = normalizeLifecycleStatus(input.lifecycleStatus)
  if (lifecycle === 'archived') return 'archived'
  if (lifecycle === 'delivered') return 'delivered'
  if (input.frozen) return 'frozen'
  return null
}

export const deriveBomStage = (input: BomStageInput): BomStage => {
  const lifecycle = normalizeLifecycleStatus(input.lifecycleStatus)
  if (lifecycle === 'archived') return 'archived'
  if (lifecycle === 'delivered') return 'delivered'
  if (input.parseStatus === 'failed') return 'failed'
  if (input.parseStatus !== 'completed') return 'converting'

  // 匹配已完成且处于活跃态：只要还有待处理行（或有行但尚未记完复核完成时间且待处理行 > 0）就是复核阶段
  if (input.openRows > 0) {
    return input.hasAssignee || (input.reviewedRows ?? 0) > 0 ? 'in_review' : 'pending_review'
  }
  if (input.approvalRequired && input.approvalStatus !== 'approved') {
    return 'pending_approval'
  }
  return 'ready_to_deliver'
}

export type LifecycleBlockCode =
  | 'already_delivered'
  | 'already_archived'
  | 'already_frozen'
  | 'not_frozen'
  | 'not_delivered'
  | 'not_archived'
  | 'converting'
  | 'not_completed'
  | 'open_rows_remaining'
  | 'approval_pending'
  | 'archived_locked'
  | 'note_required'

export type LifecycleTransitionDecision =
  | {
      ok: true
      nextLifecycle: BomLifecycleStatus
      nextFrozen: boolean
      fromLifecycle: BomLifecycleStatus
      fromFrozen: boolean
      fromStage: BomStage
      toStage: BomStage
    }
  | {
      ok: false
      status: 409 | 422
      code: LifecycleBlockCode
    }

const isInFlightParse = (parseStatus: string) => parseStatus === 'parsing' || parseStatus === 'matching'

export const evaluateLifecycleTransition = (
  state: BomStageInput,
  action: BomLifecycleAction,
  options: { note?: string } = {},
): LifecycleTransitionDecision => {
  const fromLifecycle = normalizeLifecycleStatus(state.lifecycleStatus)
  const fromFrozen = Boolean(state.frozen)
  const fromStage = deriveBomStage(state)
  const note = (options.note ?? '').trim()

  if (action === 'deliver') {
    if (fromLifecycle === 'delivered') return { ok: false, status: 409, code: 'already_delivered' }
    if (fromLifecycle === 'archived') return { ok: false, status: 422, code: 'archived_locked' }
    if (state.parseStatus !== 'completed') return { ok: false, status: 422, code: 'not_completed' }
    if (state.openRows > 0) return { ok: false, status: 422, code: 'open_rows_remaining' }
    if (state.approvalRequired && state.approvalStatus !== 'approved') {
      return { ok: false, status: 422, code: 'approval_pending' }
    }
    const nextLifecycle: BomLifecycleStatus = 'delivered'
    const toStage = deriveBomStage({ ...state, lifecycleStatus: nextLifecycle, frozen: fromFrozen })
    return { ok: true, nextLifecycle, nextFrozen: fromFrozen, fromLifecycle, fromFrozen, fromStage, toStage }
  }

  if (action === 'reopen_delivery') {
    if (fromLifecycle !== 'delivered') return { ok: false, status: 422, code: 'not_delivered' }
    if (!note) return { ok: false, status: 422, code: 'note_required' }
    const nextLifecycle: BomLifecycleStatus = 'active'
    const toStage = deriveBomStage({ ...state, lifecycleStatus: nextLifecycle, frozen: fromFrozen })
    return { ok: true, nextLifecycle, nextFrozen: fromFrozen, fromLifecycle, fromFrozen, fromStage, toStage }
  }

  if (action === 'archive') {
    if (fromLifecycle === 'archived') return { ok: false, status: 409, code: 'already_archived' }
    if (isInFlightParse(state.parseStatus)) return { ok: false, status: 422, code: 'converting' }
    const nextLifecycle: BomLifecycleStatus = 'archived'
    const toStage = deriveBomStage({ ...state, lifecycleStatus: nextLifecycle, frozen: fromFrozen })
    return { ok: true, nextLifecycle, nextFrozen: fromFrozen, fromLifecycle, fromFrozen, fromStage, toStage }
  }

  if (action === 'unarchive') {
    if (fromLifecycle !== 'archived') return { ok: false, status: 422, code: 'not_archived' }
    const nextLifecycle: BomLifecycleStatus = 'active'
    const toStage = deriveBomStage({ ...state, lifecycleStatus: nextLifecycle, frozen: fromFrozen })
    return { ok: true, nextLifecycle, nextFrozen: fromFrozen, fromLifecycle, fromFrozen, fromStage, toStage }
  }

  if (action === 'freeze') {
    if (fromLifecycle === 'archived') return { ok: false, status: 422, code: 'archived_locked' }
    if (isInFlightParse(state.parseStatus)) return { ok: false, status: 422, code: 'converting' }
    if (fromFrozen) return { ok: false, status: 409, code: 'already_frozen' }
    return { ok: true, nextLifecycle: fromLifecycle, nextFrozen: true, fromLifecycle, fromFrozen, fromStage, toStage: fromStage }
  }

  // unfreeze
  if (fromLifecycle === 'archived') return { ok: false, status: 422, code: 'archived_locked' }
  if (!fromFrozen) return { ok: false, status: 409, code: 'not_frozen' }
  return { ok: true, nextLifecycle: fromLifecycle, nextFrozen: false, fromLifecycle, fromFrozen, fromStage, toStage: fromStage }
}

// 当前状态下可执行哪些动作（reopen_delivery 忽略空备注校验，界面层弹窗要求填写原因）
export const availableLifecycleActions = (state: BomStageInput): BomLifecycleAction[] =>
  BOM_LIFECYCLE_ACTIONS.filter((action) =>
    evaluateLifecycleTransition(state, action, action === 'reopen_delivery' ? { note: 'preview' } : {}).ok,
  )
