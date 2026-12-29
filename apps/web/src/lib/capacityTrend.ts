// 容量与会话趋势（v2.39.0）：每日一行容量快照（system_metrics_daily），纯函数与编码放在这里，
// 数据库读写放在 lib/capacityTrendStore.ts（快照由 lib/capacity.ts 的 loadCapacityReport 读到的当前值组成）。
// 每行记下某一天采集那一刻的数据库连接、会话与多进程就绪项，运维台按最近 N 天画趋势与告警阈值。

export type CapacitySnapshot = {
  day: string
  maxConnections: number
  reservedConnections: number
  totalConnections: number
  currentDatabaseConnections: number
  activeConnections: number
  idleConnections: number
  idleInTransactionConnections: number
  waitingConnections: number
  payloadPoolMax: number
  sharedPoolMax: number
  perInstanceConnections: number
  estimatedInstances: number
  sessionsActive: number
  sessionsExpired: number
  sessionsTotal: number
}

export type CapacityPoint = CapacitySnapshot & {
  // 这一天有采到的快照；没有的日子补 0（recorded=false）
  recorded: boolean
  connectionPct: number
  sessionPct: number
}

export type CapacityAlertSettings = {
  warnPct: number
  criticalPct: number
}

export const CAPACITY_WARN_PCT_DEFAULT = 80
export const CAPACITY_CRITICAL_PCT_DEFAULT = 95
export const CAPACITY_TREND_DAYS_DEFAULT = 14
export const CAPACITY_TREND_DAYS_MAX = 90

export const clampTrendDays = (value: unknown): number => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return CAPACITY_TREND_DAYS_DEFAULT
  return Math.max(1, Math.min(CAPACITY_TREND_DAYS_MAX, Math.floor(parsed)))
}

export const connectionPctOf = (snapshot: Pick<CapacitySnapshot, 'maxConnections' | 'totalConnections'>): number =>
  snapshot.maxConnections > 0 ? Math.round((snapshot.totalConnections / snapshot.maxConnections) * 100) : 0

export const sessionPctOf = (snapshot: Pick<CapacitySnapshot, 'sessionsExpired' | 'sessionsTotal'>): number =>
  snapshot.sessionsTotal > 0 ? Math.round((snapshot.sessionsExpired / snapshot.sessionsTotal) * 100) : 0

export type CapacityAlertLevel = 'ok' | 'warn' | 'critical'

export const capacityAlertLevel = (pct: number, settings: CapacityAlertSettings): CapacityAlertLevel => {
  if (pct >= settings.criticalPct) return 'critical'
  if (pct >= settings.warnPct) return 'warn'
  return 'ok'
}

export const emptySnapshot = (day: string): CapacitySnapshot => ({
  day,
  maxConnections: 0,
  reservedConnections: 0,
  totalConnections: 0,
  currentDatabaseConnections: 0,
  activeConnections: 0,
  idleConnections: 0,
  idleInTransactionConnections: 0,
  waitingConnections: 0,
  payloadPoolMax: 0,
  sharedPoolMax: 0,
  perInstanceConnections: 0,
  estimatedInstances: 0,
  sessionsActive: 0,
  sessionsExpired: 0,
  sessionsTotal: 0,
})

const toCount = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

const SNAPSHOT_NUMBER_KEYS = [
  'maxConnections',
  'reservedConnections',
  'totalConnections',
  'currentDatabaseConnections',
  'activeConnections',
  'idleConnections',
  'idleInTransactionConnections',
  'waitingConnections',
  'payloadPoolMax',
  'sharedPoolMax',
  'perInstanceConnections',
  'estimatedInstances',
  'sessionsActive',
  'sessionsExpired',
  'sessionsTotal',
] as const

// 一行数据库记录（JSONB 里存的是快照数字）整理成 CapacitySnapshot
export const normalizeSnapshot = (day: string, raw: Record<string, unknown> | null | undefined): CapacitySnapshot => {
  const base = emptySnapshot(day)
  if (!raw) return base
  for (const key of SNAPSHOT_NUMBER_KEYS) base[key] = toCount(raw[key])
  return base
}

// 把最近 N 天的日键与已记下的快照拼成连续序列（没有快照的日子补空行，标 recorded=false）
export const buildCapacityTrend = (days: string[], snapshots: ReadonlyArray<CapacitySnapshot>): CapacityPoint[] => {
  const byDay = new Map(snapshots.map((item) => [item.day, item]))
  return days.map((day) => {
    const recorded = byDay.get(day)
    const base = recorded ?? emptySnapshot(day)
    return {
      ...base,
      recorded: Boolean(recorded),
      connectionPct: connectionPctOf(base),
      sessionPct: sessionPctOf(base),
    }
  })
}

export type CapacityTrendSummary = {
  peakConnectionPct: number
  peakSessionExpired: number
  latest: CapacityPoint | null
  level: CapacityAlertLevel
}

export const summarizeCapacityTrend = (points: ReadonlyArray<CapacityPoint>, settings: CapacityAlertSettings): CapacityTrendSummary => {
  const recorded = points.filter((point) => point.recorded)
  const peakConnectionPct = recorded.reduce((max, point) => Math.max(max, point.connectionPct), 0)
  const peakSessionExpired = recorded.reduce((max, point) => Math.max(max, point.sessionsExpired), 0)
  const latest = recorded.length > 0 ? recorded[recorded.length - 1] : null
  return {
    peakConnectionPct,
    peakSessionExpired,
    latest: latest ?? null,
    level: capacityAlertLevel(peakConnectionPct, settings),
  }
}

// 趋势 CSV（运维台导出按钮用）：每天一行，percent 列为 0–100 的整数
export const capacityTrendCsv = (points: ReadonlyArray<CapacityPoint>): string => {
  const header = [
    'day', 'recorded', 'max_connections', 'total_connections', 'connection_pct', 'active_connections', 'idle_connections',
    'idle_in_transaction_connections', 'waiting_connections', 'estimated_instances', 'sessions_active', 'sessions_expired',
    'sessions_total', 'session_pct',
  ]
  const rows = points.map((point) => [
    point.day,
    point.recorded ? 1 : 0,
    point.maxConnections,
    point.totalConnections,
    point.connectionPct,
    point.activeConnections,
    point.idleConnections,
    point.idleInTransactionConnections,
    point.waitingConnections,
    point.estimatedInstances,
    point.sessionsActive,
    point.sessionsExpired,
    point.sessionsTotal,
    point.sessionPct,
  ])
  return [header.join(','), ...rows.map((row) => row.join(','))].join('\r\n') + '\r\n'
}
