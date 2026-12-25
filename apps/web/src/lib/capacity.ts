import { PAYLOAD_POOL_MAX, SHARED_POOL_MAX, getDbPool } from '@/lib/db/pool'

// 容量与多实例可观测性（清单第 209 节，v2.36.0）：
//   1. 数据库连接：max_connections / superuser_reserved_connections、当前总连接数、当前库连接数与各状态的条数
//   2. 每个进程（Web 或 Worker）的连接池配置与按连接上限估算还能起几个进程
//   3. 登录会话：活跃 / 已过期 / 全部的条数与会话最多的账号（已过期会话由每日维护与保留期清理删除）
//   4. 多实例就绪的几个配置项：对外地址、Redis、对象存储后端（只读展示，不在这里改配置）
// 全部是只读查询；数据库查询失败时对应项按 0 处理，不让运维台整页报错（健康检查那一块会体现数据库不通）

export const CAPACITY_SAFETY_MARGIN = 10

export const estimateInstanceCapacity = (
  maxConnections: number,
  reservedConnections: number,
  perInstanceConnections: number,
  safetyMargin = CAPACITY_SAFETY_MARGIN,
): number => {
  if (!Number.isFinite(maxConnections) || maxConnections <= 0) return 0
  if (!Number.isFinite(perInstanceConnections) || perInstanceConnections <= 0) return 0
  return Math.max(1, Math.floor((maxConnections - reservedConnections - safetyMargin) / perInstanceConnections))
}

export type CapacitySessionAccount = {
  userId: string
  email: string
  active: number
  expired: number
  total: number
}

export type CapacityReport = {
  generatedAt: string
  database: {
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
  }
  sessions: {
    active: number
    expired: number
    total: number
    topAccounts: CapacitySessionAccount[]
  }
  env: {
    payloadServerUrlConfigured: boolean
    redisConfigured: boolean
    objectStorage: 's3' | 'local'
  }
}

const asNumber = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export const loadCapacityReport = async (): Promise<CapacityReport> => {
  const pool = getDbPool()
  const [settingsRes, activityRes, sessionsRes, topRes] = await Promise.all([
    pool
      .query<{ max_connections: string; reserved_connections: string }>(
        `SELECT current_setting('max_connections') AS max_connections,
                current_setting('superuser_reserved_connections') AS reserved_connections`,
      )
      .catch(() => ({ rows: [] as Array<{ max_connections: string; reserved_connections: string }> })),
    pool
      .query<{ total: number; current_db: number; active: number; idle: number; idle_in_tx: number; waiting: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE datname = current_database())::int AS current_db,
                count(*) FILTER (WHERE state = 'active')::int AS active,
                count(*) FILTER (WHERE state = 'idle')::int AS idle,
                count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_in_tx,
                count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting
           FROM pg_stat_activity`,
      )
      .catch(() => ({ rows: [] as Array<{ total: number; current_db: number; active: number; idle: number; idle_in_tx: number; waiting: number }> })),
    pool
      .query<{ active: number; expired: number; total: number }>(
        `SELECT count(*) FILTER (WHERE expires_at > now())::int AS active,
                count(*) FILTER (WHERE expires_at <= now())::int AS expired,
                count(*)::int AS total
           FROM users_sessions`,
      )
      .catch(() => ({ rows: [] as Array<{ active: number; expired: number; total: number }> })),
    pool
      .query<{ user_id: string; email: string; active: number; expired: number; total: number }>(
        `SELECT u.id AS user_id, u.email,
                count(*) FILTER (WHERE s.expires_at > now())::int AS active,
                count(*) FILTER (WHERE s.expires_at <= now())::int AS expired,
                count(*)::int AS total
           FROM users_sessions s
           JOIN users u ON u.id = s._parent_id
          GROUP BY u.id, u.email
          ORDER BY total DESC, u.email ASC
          LIMIT 5`,
      )
      .catch(() => ({ rows: [] as Array<{ user_id: string; email: string; active: number; expired: number; total: number }> })),
  ])

  const settingsRow = settingsRes.rows[0]
  const activity = activityRes.rows[0]
  const sessions = sessionsRes.rows[0]
  const maxConnections = asNumber(settingsRow?.max_connections)
  const reservedConnections = asNumber(settingsRow?.reserved_connections)
  const perInstanceConnections = PAYLOAD_POOL_MAX + SHARED_POOL_MAX
  const s3Configured = Boolean(process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY)

  return {
    generatedAt: new Date().toISOString(),
    database: {
      maxConnections,
      reservedConnections,
      totalConnections: asNumber(activity?.total),
      currentDatabaseConnections: asNumber(activity?.current_db),
      activeConnections: asNumber(activity?.active),
      idleConnections: asNumber(activity?.idle),
      idleInTransactionConnections: asNumber(activity?.idle_in_tx),
      waitingConnections: asNumber(activity?.waiting),
      payloadPoolMax: PAYLOAD_POOL_MAX,
      sharedPoolMax: SHARED_POOL_MAX,
      perInstanceConnections,
      estimatedInstances: estimateInstanceCapacity(maxConnections, reservedConnections, perInstanceConnections),
    },
    sessions: {
      active: asNumber(sessions?.active),
      expired: asNumber(sessions?.expired),
      total: asNumber(sessions?.total),
      topAccounts: topRes.rows.map((row) => ({
        userId: row.user_id,
        email: row.email,
        active: asNumber(row.active),
        expired: asNumber(row.expired),
        total: asNumber(row.total),
      })),
    },
    env: {
      payloadServerUrlConfigured: Boolean(String(process.env.PAYLOAD_SERVER_URL || '').trim()),
      redisConfigured: Boolean(String(process.env.REDIS_URL || '').trim()),
      objectStorage: s3Configured ? 's3' : 'local',
    },
  }
}
