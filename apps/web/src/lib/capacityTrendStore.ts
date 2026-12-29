import { tryWithAdvisoryLock } from '@/lib/db/advisoryLock'
import { getDbPool } from '@/lib/db/pool'
import { dayKeyInTimeZone, recentDayKeysInTimeZone, usageTimeZoneFromEnv } from '@/lib/utils/datetime'

import {
  buildCapacityTrend,
  normalizeSnapshot,
  type CapacityAlertSettings,
  type CapacityPoint,
  type CapacitySnapshot,
  type CapacityTrendSummary,
  summarizeCapacityTrend,
} from './capacityTrend'
import { loadCapacityReport } from './capacity'

// 每日容量快照的数据库读写（v2.39.0）：表 system_metrics_daily（day 唯一），由 Worker 的定时轮每天采一次，
// 运维台与 GET /api/admin/diagnostics 的 capacityTrend 字段读最近 N 天。
// 多个 Worker 同时到点时用一把咨询锁让只有一个采，另一个这一轮直接跳过（与定时报表扫描同一做法）。

export const CAPACITY_SNAPSHOT_LOCK_CLASS_ID = 2026123001
export const CAPACITY_RETENTION_DAYS = 120

const timeZone = () => usageTimeZoneFromEnv().timeZone

export const loadCapacitySnapshotsSince = async (days: string[]): Promise<CapacitySnapshot[]> => {
  if (days.length === 0) return []
  const pool = getDbPool()
  const first = days[0]
  try {
    const result = await pool.query<{ day: string; snapshot: Record<string, unknown> | null }>(
      'SELECT day, snapshot FROM system_metrics_daily WHERE day >= $1 ORDER BY day ASC',
      [first],
    )
    return result.rows.map((row) => normalizeSnapshot(row.day, row.snapshot))
  } catch {
    return []
  }
}

export type CapacityTrendReport = {
  generatedAt: string
  days: number
  alertSettings: CapacityAlertSettings
  points: CapacityPoint[]
  summary: CapacityTrendSummary
}

export const loadCapacityTrendReport = async (
  options: { now?: Date; days?: number; alertSettings: CapacityAlertSettings },
): Promise<CapacityTrendReport> => {
  const now = options.now ?? new Date()
  const zone = timeZone()
  const dayKeys = recentDayKeysInTimeZone(now, zone, options.days ?? 14)
  const snapshots = await loadCapacitySnapshotsSince(dayKeys)
  const points = buildCapacityTrend(dayKeys, snapshots)
  return {
    generatedAt: now.toISOString(),
    days: dayKeys.length,
    alertSettings: options.alertSettings,
    points,
    summary: summarizeCapacityTrend(points, options.alertSettings),
  }
}

// 今天的快照：从 loadCapacityReport 读当前值组成一行；同一天再采一次覆盖（ON CONFLICT DO UPDATE）
export const recordCapacitySnapshot = async (
  options: { now?: Date; report?: Awaited<ReturnType<typeof loadCapacityReport>> } = {},
): Promise<{ day: string; snapshot: CapacitySnapshot }> => {
  const now = options.now ?? new Date()
  const zone = timeZone()
  const day = dayKeyInTimeZone(now, zone)
  const report = options.report ?? (await loadCapacityReport())
  const snapshot: CapacitySnapshot = {
    day,
    maxConnections: report.database.maxConnections,
    reservedConnections: report.database.reservedConnections,
    totalConnections: report.database.totalConnections,
    currentDatabaseConnections: report.database.currentDatabaseConnections,
    activeConnections: report.database.activeConnections,
    idleConnections: report.database.idleConnections,
    idleInTransactionConnections: report.database.idleInTransactionConnections,
    waitingConnections: report.database.waitingConnections,
    payloadPoolMax: report.database.payloadPoolMax,
    sharedPoolMax: report.database.sharedPoolMax,
    perInstanceConnections: report.database.perInstanceConnections,
    estimatedInstances: report.database.estimatedInstances,
    sessionsActive: report.sessions.active,
    sessionsExpired: report.sessions.expired,
    sessionsTotal: report.sessions.total,
  }
  const pool = getDbPool()
  await pool.query(
    `INSERT INTO system_metrics_daily (day, snapshot)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (day) DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = now()`,
    [day, JSON.stringify(snapshot)],
  )
  // 保留期：早于保留天数的行一并删除（只留最近 120 天）
  const cutoff = dayKeyInTimeZone(new Date(now.getTime() - CAPACITY_RETENTION_DAYS * 24 * 60 * 60 * 1000), zone)
  await pool.query('DELETE FROM system_metrics_daily WHERE day < $1', [cutoff]).catch(() => undefined)
  return { day, snapshot }
}

// Worker 的定时轮调用（每 5 分钟一轮：同一天第一次到来时采一次即可，后续轮次看到今天已有记录就跳过）
export const runCapacitySnapshotTick = async (
  now: Date = new Date(),
): Promise<{ recorded: boolean; day: string; busy?: boolean }> => {
  const zone = timeZone()
  const day = dayKeyInTimeZone(now, zone)
  const result = await tryWithAdvisoryLock(
    CAPACITY_SNAPSHOT_LOCK_CLASS_ID,
    'capacity-daily-snapshot',
    async () => {
      const pool = getDbPool()
      const existing = await pool.query<{ ok: boolean }>('SELECT 1 AS ok FROM system_metrics_daily WHERE day = $1', [day])
      if (existing.rows.length > 0) return { recorded: false, day }
      await recordCapacitySnapshot({ now })
      return { recorded: true, day }
    },
    () => ({ recorded: false, day, busy: true }),
  )
  return result
}
