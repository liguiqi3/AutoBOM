import { describe, expect, it } from 'vitest'

import { revocableBatchTargetsOf, type CompareDecisionView } from './compareSessions'

// 按批撤销的选择逻辑（清单第 194 节）：一个复核批次里此刻还能撤销的取舍，纯函数直接单测。
// 页面的「撤销这一批」与开放接口的按批撤销用的是同一个判断

const decision = (patch: Partial<CompareDecisionView> & { id: string }): CompareDecisionView => ({
  rowKey: `R-${patch.id}`,
  rowKind: 'added',
  choice: 'accept',
  origin: 'batch',
  comment: '',
  reviewBatchId: 'batch-1',
  reviewAction: 'confirm_candidate',
  createdByName: '甲',
  createdAt: '2026-12-19T08:00:00.000Z',
  reverts: '',
  ...patch,
})

describe('一个复核批次里可撤销的取舍', () => {
  it('只挑挂在这个批次上的取舍', () => {
    const current = [decision({ id: 'd-1' }), decision({ id: 'd-2', reviewBatchId: 'batch-2' }), decision({ id: 'd-3', reviewBatchId: '' })]
    expect(revocableBatchTargetsOf(current, 'batch-1').map((item) => item.id)).toEqual(['d-1'])
  })

  it('撤销记录本身不算（choice = revert）；每一行只给最新的一条取舍是调用方（buildView）保证的', () => {
    const current = [decision({ id: 'd-1' }), decision({ id: 'd-2', choice: 'revert', reverts: 'd-0' })]
    expect(revocableBatchTargetsOf(current, 'batch-1').map((item) => item.id)).toEqual(['d-1'])
  })

  it('批次号对不上时一个都不挑（开放接口按 422 拒绝空转）', () => {
    const current = [decision({ id: 'd-1', reviewBatchId: 'batch-2' })]
    expect(revocableBatchTargetsOf(current, 'batch-9')).toEqual([])
    expect(revocableBatchTargetsOf(current, '')).toEqual([])
  })
})
