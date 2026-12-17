import { describe, expect, it } from 'vitest'

import { RECORD_BURST, RECORD_DAILY_CAP, RECORD_REFILL_INTERVAL_MS, newRecordBudget, takeRecordBudget } from './budget'

// 意外错误落库的额度（清单第 141 节）：令牌桶管这一刻记多密，当天的总数管一天至多记多少
describe('意外错误落库的额度', () => {
  const T0 = Date.parse('2026-12-11T06:00:00.000Z')

  it('头 RECORD_BURST 条每条都占得到额度，之后桶空了', () => {
    const budget = newRecordBudget()
    for (let i = 0; i < RECORD_BURST; i += 1) expect(takeRecordBudget(budget, T0 + i)).toBe('ok')
    expect(takeRecordBudget(budget, T0 + RECORD_BURST)).toBe('too_dense')
    expect(takeRecordBudget(budget, T0 + RECORD_BURST + 1)).toBe('too_dense')
  })

  it('每过 RECORD_REFILL_INTERVAL_MS 补一个令牌；攒不到一个令牌时仍然记不了', () => {
    const budget = newRecordBudget()
    for (let i = 0; i < RECORD_BURST; i += 1) takeRecordBudget(budget, T0)
    expect(takeRecordBudget(budget, T0 + RECORD_REFILL_INTERVAL_MS - 1)).toBe('too_dense')
    expect(takeRecordBudget(budget, T0 + RECORD_REFILL_INTERVAL_MS)).toBe('ok')
    expect(takeRecordBudget(budget, T0 + RECORD_REFILL_INTERVAL_MS + 1)).toBe('too_dense')
    // 没占到额度的那几次也照常计时：不足一个令牌的零头留到下一次，不会被吞掉
    expect(takeRecordBudget(budget, T0 + 2 * RECORD_REFILL_INTERVAL_MS - 1)).toBe('too_dense')
    expect(takeRecordBudget(budget, T0 + 2 * RECORD_REFILL_INTERVAL_MS)).toBe('ok')
  })

  it('闲置久了桶会攒满，但不超过 RECORD_BURST', () => {
    const budget = newRecordBudget()
    for (let i = 0; i < RECORD_BURST; i += 1) takeRecordBudget(budget, T0)
    const later = T0 + 60 * 60 * 1000
    for (let i = 0; i < RECORD_BURST; i += 1) expect(takeRecordBudget(budget, later)).toBe('ok')
    expect(takeRecordBudget(budget, later)).toBe('too_dense')
  })

  it('当天（UTC）至多 RECORD_DAILY_CAP 条，过了那一天从头算', () => {
    const budget = newRecordBudget()
    let now = T0
    for (let i = 0; i < RECORD_DAILY_CAP; i += 1) {
      expect(takeRecordBudget(budget, now)).toBe('ok')
      now += RECORD_REFILL_INTERVAL_MS
    }
    // T0 是 06:00，加上一千个补令牌的间隔还在同一天里
    expect(new Date(now).toISOString().slice(0, 10)).toBe('2026-12-11')
    expect(takeRecordBudget(budget, now + 10 * RECORD_REFILL_INTERVAL_MS)).toBe('daily_cap')
    const nextDay = Date.parse('2026-12-12T00:00:05.000Z')
    expect(takeRecordBudget(budget, nextDay)).toBe('ok')
  })

  it('时钟往回拨不会多出额度', () => {
    const budget = newRecordBudget()
    for (let i = 0; i < RECORD_BURST; i += 1) takeRecordBudget(budget, T0)
    expect(takeRecordBudget(budget, T0 - 100_000)).toBe('too_dense')
  })
})
