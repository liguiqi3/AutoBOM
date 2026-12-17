import { describe, expect, it } from 'vitest'

import { addDays, dayOf, dayStartIso, normalizeDay, todayDay } from './dates'

describe('纯日期的存与读', () => {
  it('读：UTC 零点的 ISO 串取前十位；已经是日期的原样返回；空值是 null', () => {
    expect(dayOf('2026-11-30T00:00:00.000Z')).toBe('2026-11-30')
    expect(dayOf('2026-11-30')).toBe('2026-11-30')
    expect(dayOf(new Date('2026-11-30T00:00:00.000Z'))).toBe('2026-11-30')
    expect(dayOf(null)).toBeNull()
    expect(dayOf('')).toBeNull()
    expect(dayOf('不是日期')).toBeNull()
  })

  it('写：日期串转成这一天的 UTC 零点', () => {
    expect(dayStartIso('2026-11-30')).toBe('2026-11-30T00:00:00.000Z')
  })

  it('写入之前统一：浏览器本地零点的时间戳归回原本那一天，不随时区差一天', () => {
    // 东八区的 2026-12-01 零点是 2026-11-30T16:00Z
    expect(normalizeDay('2026-11-30T16:00:00.000Z')).toBe('2026-12-01T00:00:00.000Z')
    // 西五区的 2026-12-01 零点是 2026-12-01T05:00Z
    expect(normalizeDay('2026-12-01T05:00:00.000Z')).toBe('2026-12-01T00:00:00.000Z')
    // 已经是 UTC 零点的、'YYYY-MM-DD' 的、Date 对象的都落到同一天
    expect(normalizeDay('2026-12-01T00:00:00.000Z')).toBe('2026-12-01T00:00:00.000Z')
    expect(normalizeDay('2026-12-01')).toBe('2026-12-01T00:00:00.000Z')
    expect(normalizeDay(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01T00:00:00.000Z')
    // 空值原样放过（必填与否交给字段定义），认不出的也原样交给字段校验去报错
    expect(normalizeDay(null)).toBeNull()
    expect(normalizeDay('')).toBe('')
    expect(normalizeDay('abc')).toBe('abc')
  })

  it('往后数天数：跨月、跨年', () => {
    expect(addDays('2026-11-30', 45)).toBe('2027-01-14')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(todayDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
