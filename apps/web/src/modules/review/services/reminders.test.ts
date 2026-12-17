import { describe, expect, it } from 'vitest'

import { decideReminder, DUE_SOON_WINDOW_MS, OVERDUE_REPEAT_MS } from './reminders'

// 提醒决策（纯函数）：什么时候该提醒、什么时候不该。时间是相对于 now 构造的

const at = (offsetMs: number) => new Date(offsetMs)
const HOUR = 3600_000

describe('复核提醒的决策', () => {
  it('截止时间还在 24 小时之外：不提醒', () => {
    expect(decideReminder({ review_due_at: at(DUE_SOON_WINDOW_MS + 1), review_due_soon_notified_at: null, review_overdue_notified_at: null }, at(0))).toBeNull()
  })

  it('截止前 24 小时之内：提醒一次「即将到期」，提醒过就不再提醒', () => {
    const state = { review_due_at: at(2 * HOUR), review_due_soon_notified_at: null, review_overdue_notified_at: null }
    expect(decideReminder(state, at(0))).toEqual({ kind: 'review_due_soon', repeat: false })
    expect(decideReminder({ ...state, review_due_soon_notified_at: at(-HOUR) }, at(0))).toBeNull()
  })

  it('刚好到截止时间算超期：第一次提醒', () => {
    const state = { review_due_at: at(0), review_due_soon_notified_at: at(-20 * HOUR), review_overdue_notified_at: null }
    expect(decideReminder(state, at(0))).toEqual({ kind: 'review_overdue', repeat: false })
  })

  it('超期之后每天提醒一次：24 小时内提醒过就不再提醒，过了 24 小时再提醒', () => {
    const state = { review_due_at: at(-3 * HOUR), review_due_soon_notified_at: null, review_overdue_notified_at: at(-2 * HOUR) }
    expect(decideReminder(state, at(0))).toBeNull()
    expect(decideReminder({ ...state, review_overdue_notified_at: at(-(OVERDUE_REPEAT_MS - 1000)) }, at(0))).toBeNull()
    expect(decideReminder({ ...state, review_overdue_notified_at: at(-(OVERDUE_REPEAT_MS + 1000)) }, at(0))).toEqual({
      kind: 'review_overdue',
      repeat: true,
    })
  })

  it('超期之后只看超期的提醒时间：截止前的提醒记录不影响', () => {
    const state = { review_due_at: at(-HOUR), review_due_soon_notified_at: at(-20 * HOUR), review_overdue_notified_at: null }
    expect(decideReminder(state, at(0))).toEqual({ kind: 'review_overdue', repeat: false })
  })
})
