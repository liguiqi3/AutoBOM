import { describe, expect, it } from 'vitest'

import { isCronDue, matchesCron } from './cronMatch'

describe('cronMatch：5 字段 Cron 表达式匹配与去重判定', () => {
  it('支持固定点、步长、区间、列表与周日 0/7', () => {
    // 2026-12-07 09:00（周一，dow=1）
    const mon9 = new Date(2026, 11, 7, 9, 0, 0)
    expect(matchesCron('0 9 * * 1', mon9)).toBe(true)
    expect(matchesCron('0 9 * * 1-5', mon9)).toBe(true)
    expect(matchesCron('0 9 * * 2', mon9)).toBe(false)
    expect(matchesCron('*/15 8-10 * * *', new Date(2026, 11, 7, 9, 30, 0))).toBe(true)
    expect(matchesCron('*/15 8-10 * * *', new Date(2026, 11, 7, 9, 31, 0))).toBe(false)

    // 2026-12-06 08:00（周日，dow=0）
    const sun8 = new Date(2026, 11, 6, 8, 0, 0)
    expect(matchesCron('0 8 * * 0', sun8)).toBe(true)
    expect(matchesCron('0 8 * * 7', sun8)).toBe(true)
    expect(matchesCron('bad cron', sun8)).toBe(false)
  })

  it('isCronDue 保证同一分钟内不会重复触发', () => {
    const now = new Date(2026, 11, 7, 9, 0, 30)
    expect(isCronDue('0 9 * * 1', now, null)).toBe(true)
    expect(isCronDue('0 9 * * 1', now, new Date(2026, 11, 7, 9, 0, 5))).toBe(false)
    expect(isCronDue('0 9 * * 1', now, new Date(2026, 11, 6, 9, 0, 0))).toBe(true)
  })
})
