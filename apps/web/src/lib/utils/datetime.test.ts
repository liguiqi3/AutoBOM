import { describe, expect, it } from 'vitest'

import {
  dayKeyInTimeZone,
  dayStartInTimeZone,
  DEFAULT_USAGE_TIME_ZONE,
  isValidTimeZone,
  nextDayStartInTimeZone,
  recentDayKeysInTimeZone,
  resolveTimeZone,
  USAGE_TIME_ZONE_FALLBACK,
} from './datetime'

// 自然日与日界（v0.41.0）：开放 API 的用量按天统计、每日转化额度按它清零。
// 断言都用显式时区与 UTC 时刻，不依赖本机时区
describe('时区配置', () => {
  it('没配用默认的 Asia/Shanghai，配了认识的就用它', () => {
    expect(DEFAULT_USAGE_TIME_ZONE).toBe('Asia/Shanghai')
    expect(resolveTimeZone(undefined)).toEqual({ timeZone: 'Asia/Shanghai', source: 'default' })
    expect(resolveTimeZone('')).toEqual({ timeZone: 'Asia/Shanghai', source: 'default' })
    expect(resolveTimeZone('   ')).toEqual({ timeZone: 'Asia/Shanghai', source: 'default' })
    expect(resolveTimeZone(' Europe/Berlin ')).toEqual({ timeZone: 'Europe/Berlin', source: 'env' })
  })

  it('配了 Intl 不认识的时区：回退 UTC，并带回原来的写法给告警用', () => {
    expect(resolveTimeZone('Mars/Olympus_Mons')).toEqual({
      timeZone: USAGE_TIME_ZONE_FALLBACK,
      source: 'fallback',
      configured: 'Mars/Olympus_Mons',
    })
    expect(USAGE_TIME_ZONE_FALLBACK).toBe('UTC')
  })

  it('空串在 Intl 里表示本机默认时区，不算一个可用的时区名', () => {
    expect(isValidTimeZone('')).toBe(false)
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true)
    expect(isValidTimeZone('Asia/Shangha')).toBe(false)
  })
})

describe('日键', () => {
  it('按给定时区取日期：上海 0 点（UTC 16 点）换一天', () => {
    expect(dayKeyInTimeZone(new Date('2026-12-04T15:59:59.000Z'), 'Asia/Shanghai')).toBe('2026-12-04')
    expect(dayKeyInTimeZone(new Date('2026-12-04T16:00:00.000Z'), 'Asia/Shanghai')).toBe('2026-12-05')
  })

  it('同一刻在不同时区可以不是同一天', () => {
    const at = new Date('2026-12-04T20:00:00.000Z')
    expect(dayKeyInTimeZone(at, 'Asia/Shanghai')).toBe('2026-12-05')
    expect(dayKeyInTimeZone(at, 'UTC')).toBe('2026-12-04')
  })
})

describe('日界', () => {
  it('所在自然日的起点与下一个自然日的起点（上海，UTC+8）', () => {
    const at = new Date('2026-12-05T10:00:00+08:00')
    expect(dayStartInTimeZone(at, 'Asia/Shanghai').toISOString()).toBe('2026-12-04T16:00:00.000Z')
    expect(nextDayStartInTimeZone(at, 'Asia/Shanghai').toISOString()).toBe('2026-12-05T16:00:00.000Z')
  })

  it('正好在本地 0 点：这一刻属于新的一天，下一天从再下一个 0 点算', () => {
    const midnight = new Date('2026-12-04T16:00:00.000Z')
    expect(dayStartInTimeZone(midnight, 'Asia/Shanghai').toISOString()).toBe('2026-12-04T16:00:00.000Z')
    expect(nextDayStartInTimeZone(midnight, 'Asia/Shanghai').toISOString()).toBe('2026-12-05T16:00:00.000Z')
  })

  it('离 0 点只剩一毫秒也算对', () => {
    const justBefore = new Date('2026-12-04T15:59:59.999Z')
    expect(dayStartInTimeZone(justBefore, 'Asia/Shanghai').toISOString()).toBe('2026-12-03T16:00:00.000Z')
    expect(nextDayStartInTimeZone(justBefore, 'Asia/Shanghai').toISOString()).toBe('2026-12-04T16:00:00.000Z')
  })

  // 2026 年美国的夏令时：3 月 8 日凌晨拨快（那天只有 23 小时），11 月 1 日凌晨拨回（那天有 25 小时）。
  // 按 24 小时推会在这种日子上错一小时；这里按日键二分，两个零点都要落在正确的时刻上
  it('夏令时拨快的那天只有 23 小时（America/New_York，2026-03-08）', () => {
    const at = new Date('2026-03-08T12:00:00-04:00')
    expect(dayStartInTimeZone(at, 'America/New_York').toISOString()).toBe('2026-03-08T05:00:00.000Z')
    expect(nextDayStartInTimeZone(at, 'America/New_York').toISOString()).toBe('2026-03-09T04:00:00.000Z')
  })

  it('夏令时拨回的那天有 25 小时（America/New_York，2026-11-01）', () => {
    const at = new Date('2026-11-01T12:00:00-05:00')
    expect(dayStartInTimeZone(at, 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z')
    expect(nextDayStartInTimeZone(at, 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z')
  })

  it('日界再往前后一毫秒各落在正确的那一天', () => {
    const start = nextDayStartInTimeZone(new Date('2026-12-05T10:00:00+08:00'), 'Asia/Shanghai')
    expect(dayKeyInTimeZone(new Date(start.getTime() - 1), 'Asia/Shanghai')).toBe('2026-12-05')
    expect(dayKeyInTimeZone(start, 'Asia/Shanghai')).toBe('2026-12-06')
  })
})

describe('最近几天的日键', () => {
  it('从旧到新，最后一个是当天', () => {
    expect(recentDayKeysInTimeZone(new Date('2026-12-05T10:00:00+08:00'), 'Asia/Shanghai', 3)).toEqual([
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ])
  })

  it('跨月、跨年不断不重', () => {
    expect(recentDayKeysInTimeZone(new Date('2027-01-02T00:30:00+08:00'), 'Asia/Shanghai', 4)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
  })

  it('跨夏令时切换的那两天一天不少', () => {
    expect(recentDayKeysInTimeZone(new Date('2026-03-09T00:30:00-04:00'), 'America/New_York', 3)).toEqual([
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
    ])
    expect(recentDayKeysInTimeZone(new Date('2026-11-02T00:30:00-05:00'), 'America/New_York', 3)).toEqual([
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ])
  })

  it('只要一天时就是当天', () => {
    expect(recentDayKeysInTimeZone(new Date('2026-12-04T16:00:00.000Z'), 'Asia/Shanghai', 1)).toEqual(['2026-12-05'])
  })
})
