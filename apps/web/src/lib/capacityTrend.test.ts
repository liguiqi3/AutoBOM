import { describe, expect, it } from 'vitest'

import {
  buildCapacityTrend,
  capacityAlertLevel,
  capacityTrendCsv,
  clampTrendDays,
  connectionPctOf,
  emptySnapshot,
  normalizeSnapshot,
  sessionPctOf,
  summarizeCapacityTrend,
  type CapacitySnapshot,
} from './capacityTrend'

const settings = { warnPct: 80, criticalPct: 95 }

const snapshot = (day: string, overrides: Partial<CapacitySnapshot> = {}): CapacitySnapshot => ({
  ...emptySnapshot(day),
  maxConnections: 200,
  reservedConnections: 3,
  totalConnections: 50,
  currentDatabaseConnections: 40,
  activeConnections: 10,
  idleConnections: 30,
  payloadPoolMax: 20,
  sharedPoolMax: 5,
  perInstanceConnections: 25,
  estimatedInstances: 7,
  sessionsActive: 12,
  sessionsExpired: 3,
  sessionsTotal: 15,
  ...overrides,
})

describe('容量趋势（v2.39.0）', () => {
  it('占用百分比按 0–100 整数取整；上限为 0 时不除零', () => {
    expect(connectionPctOf({ maxConnections: 200, totalConnections: 50 })).toBe(25)
    expect(connectionPctOf({ maxConnections: 0, totalConnections: 50 })).toBe(0)
    expect(sessionPctOf({ sessionsExpired: 3, sessionsTotal: 15 })).toBe(20)
    expect(sessionPctOf({ sessionsExpired: 0, sessionsTotal: 0 })).toBe(0)
  })

  it('告警分级：达到严重阈值取 critical，达到警告阈值取 warn，其余 ok', () => {
    expect(capacityAlertLevel(79, settings)).toBe('ok')
    expect(capacityAlertLevel(80, settings)).toBe('warn')
    expect(capacityAlertLevel(94, settings)).toBe('warn')
    expect(capacityAlertLevel(95, settings)).toBe('critical')
    expect(capacityAlertLevel(120, settings)).toBe('critical')
  })

  it('连续日序列：没有快照的日子补 0 并标 recorded=false', () => {
    const days = ['2026-12-28', '2026-12-29', '2026-12-30']
    const points = buildCapacityTrend(days, [snapshot('2026-12-29'), snapshot('2026-12-30', { totalConnections: 190 })])
    expect(points.map((p) => p.recorded)).toEqual([false, true, true])
    expect(points[0]!.connectionPct).toBe(0)
    expect(points[2]!.connectionPct).toBe(95)
    expect(points[2]!.day).toBe('2026-12-30')
  })

  it('汇总取已记录快照的峰值与最新一天，并按告警阈值分级', () => {
    const points = buildCapacityTrend(
      ['2026-12-28', '2026-12-29', '2026-12-30'],
      [snapshot('2026-12-28', { totalConnections: 100, sessionsExpired: 5 }), snapshot('2026-12-30', { totalConnections: 170, sessionsExpired: 2 })],
    )
    const summary = summarizeCapacityTrend(points, settings)
    expect(summary.peakConnectionPct).toBe(85)
    expect(summary.peakSessionExpired).toBe(5)
    expect(summary.latest?.day).toBe('2026-12-30')
    expect(summary.level).toBe('warn')
    expect(summarizeCapacityTrend(buildCapacityTrend(['2026-12-30'], []), settings)).toMatchObject({ latest: null, peakConnectionPct: 0, level: 'ok' })
  })

  it('天数参数限定在 1–90，默认 14', () => {
    expect(clampTrendDays(undefined)).toBe(14)
    expect(clampTrendDays('abc')).toBe(14)
    expect(clampTrendDays(0)).toBe(1)
    expect(clampTrendDays(30)).toBe(30)
    expect(clampTrendDays(999)).toBe(90)
    expect(clampTrendDays(12.9)).toBe(12)
  })

  it('JSONB 里的快照按数字整理，缺项和坏值补 0', () => {
    const normalized = normalizeSnapshot('2026-12-30', { maxConnections: 200, totalConnections: '80', sessionsExpired: -1, bogus: 'x' })
    expect(normalized.maxConnections).toBe(200)
    expect(normalized.totalConnections).toBe(80)
    expect(normalized.sessionsExpired).toBe(0)
    expect(Object.keys(normalized).sort()).toHaveLength(16)
    expect(normalizeSnapshot('2026-12-30', null)).toEqual(emptySnapshot('2026-12-30'))
  })

  it('CSV 导出：表头齐全，一天一行，没记录的日子 recorded=0', () => {
    const points = buildCapacityTrend(['2026-12-29', '2026-12-30'], [snapshot('2026-12-30', { totalConnections: 190, sessionsExpired: 4 })])
    const lines = capacityTrendCsv(points).trimEnd().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('day,recorded,max_connections,total_connections,connection_pct')
    expect(lines[1]).toBe('2026-12-29,0,0,0,0,0,0,0,0,0,0,0,0,0')
    expect(lines[2]).toBe('2026-12-30,1,200,190,95,10,30,0,0,7,12,4,15,27')
  })
})
