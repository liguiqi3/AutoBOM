import { describe, expect, it } from 'vitest'

import {
  availableLifecycleActions,
  bomWriteLockReason,
  deriveBomStage,
  evaluateLifecycleTransition,
  type BomStageInput,
} from './lifecycle'

const base: BomStageInput = {
  parseStatus: 'completed',
  lifecycleStatus: 'active',
  frozen: false,
  totalRows: 10,
  openRows: 4,
  reviewedRows: 0,
  hasAssignee: false,
  approvalRequired: false,
  approvalStatus: 'not_required',
}

describe('deriveBomStage', () => {
  it('按解析、复核、审批与归档优先级推导全部八种展示阶段', () => {
    expect(deriveBomStage({ ...base, parseStatus: 'matching' })).toBe('converting')
    expect(deriveBomStage({ ...base, parseStatus: 'failed' })).toBe('failed')
    expect(deriveBomStage(base)).toBe('pending_review')
    expect(deriveBomStage({ ...base, hasAssignee: true })).toBe('in_review')
    expect(deriveBomStage({ ...base, reviewedRows: 2 })).toBe('in_review')
    expect(deriveBomStage({ ...base, openRows: 0, approvalRequired: true, approvalStatus: 'pending' })).toBe('pending_approval')
    expect(deriveBomStage({ ...base, openRows: 0, approvalRequired: true, approvalStatus: 'approved' })).toBe('ready_to_deliver')
    expect(deriveBomStage({ ...base, openRows: 0 })).toBe('ready_to_deliver')
    expect(deriveBomStage({ ...base, openRows: 0, lifecycleStatus: 'delivered' })).toBe('delivered')
    expect(deriveBomStage({ ...base, openRows: 5, lifecycleStatus: 'archived' })).toBe('archived')
  })
})

describe('bomWriteLockReason', () => {
  it('归档 > 已交付 > 冻结的顺序给出锁定原因，活跃且未冻结返回 null', () => {
    expect(bomWriteLockReason({ lifecycleStatus: 'active', frozen: false })).toBeNull()
    expect(bomWriteLockReason({ lifecycleStatus: 'active', frozen: true })).toBe('frozen')
    expect(bomWriteLockReason({ lifecycleStatus: 'delivered', frozen: false })).toBe('delivered')
    expect(bomWriteLockReason({ lifecycleStatus: 'delivered', frozen: true })).toBe('delivered')
    expect(bomWriteLockReason({ lifecycleStatus: 'archived', frozen: true })).toBe('archived')
  })
})

describe('evaluateLifecycleTransition & availableLifecycleActions', () => {
  it('交付前必须匹配完成、待处理行清零且四眼审批通过', () => {
    expect(evaluateLifecycleTransition({ ...base, parseStatus: 'matching' }, 'deliver')).toEqual({
      ok: false,
      status: 422,
      code: 'not_completed',
    })
    expect(evaluateLifecycleTransition(base, 'deliver')).toEqual({
      ok: false,
      status: 422,
      code: 'open_rows_remaining',
    })
    expect(evaluateLifecycleTransition({ ...base, openRows: 0, approvalRequired: true, approvalStatus: 'pending' }, 'deliver')).toEqual({
      ok: false,
      status: 422,
      code: 'approval_pending',
    })
    const ok = evaluateLifecycleTransition({ ...base, openRows: 0, approvalRequired: true, approvalStatus: 'approved' }, 'deliver')
    expect(ok).toEqual({
      ok: true,
      nextLifecycle: 'delivered',
      nextFrozen: false,
      fromLifecycle: 'active',
      fromFrozen: false,
      fromStage: 'ready_to_deliver',
      toStage: 'delivered',
    })
    expect(evaluateLifecycleTransition({ ...base, openRows: 0, lifecycleStatus: 'delivered' }, 'deliver')).toEqual({
      ok: false,
      status: 409,
      code: 'already_delivered',
    })
  })

  it('撤回交付要求填写原因，归档/取消归档与冻结/解冻遵循状态约束', () => {
    const delivered = { ...base, openRows: 0, lifecycleStatus: 'delivered' as const }
    expect(evaluateLifecycleTransition(delivered, 'reopen_delivery')).toEqual({ ok: false, status: 422, code: 'note_required' })
    expect(evaluateLifecycleTransition(delivered, 'reopen_delivery', { note: '客户变更料号' })).toMatchObject({
      ok: true,
      nextLifecycle: 'active',
      fromStage: 'delivered',
      toStage: 'ready_to_deliver',
    })

    // 冻结与解冻
    expect(evaluateLifecycleTransition(base, 'freeze')).toMatchObject({ ok: true, nextFrozen: true, fromFrozen: false })
    expect(evaluateLifecycleTransition({ ...base, frozen: true }, 'freeze')).toEqual({ ok: false, status: 409, code: 'already_frozen' })
    expect(evaluateLifecycleTransition(base, 'unfreeze')).toEqual({ ok: false, status: 409, code: 'not_frozen' })
    expect(evaluateLifecycleTransition({ ...base, parseStatus: 'matching' }, 'freeze')).toEqual({ ok: false, status: 422, code: 'converting' })

    // 归档与取消归档
    expect(evaluateLifecycleTransition(delivered, 'archive')).toMatchObject({ ok: true, nextLifecycle: 'archived', toStage: 'archived' })
    const archived = { ...base, openRows: 0, lifecycleStatus: 'archived' as const }
    expect(evaluateLifecycleTransition(archived, 'freeze')).toEqual({ ok: false, status: 422, code: 'archived_locked' })
    expect(evaluateLifecycleTransition(archived, 'unarchive')).toMatchObject({ ok: true, nextLifecycle: 'active', toStage: 'ready_to_deliver' })

    // 可用动作汇总
    expect(availableLifecycleActions({ ...base, openRows: 0 })).toEqual(['deliver', 'archive', 'freeze'])
    expect(availableLifecycleActions(delivered)).toEqual(['reopen_delivery', 'archive', 'freeze'])
    expect(availableLifecycleActions(archived)).toEqual(['unarchive'])
  })
})
