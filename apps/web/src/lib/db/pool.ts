import { Pool } from 'pg'

// Payload 连接池的大小与取连接的超时（payload.config.ts 用这两个值）。批量写入按它决定同时在途多少条：
// 一次写入握着一个连接做事务，读回文档时补查关联记录还可能再占一个——同时在途的条数超过池子能分给两层使用的数量，
// 就会互相等连接，等到超时（见 conversion/services/imports/shared.ts 的 mapInChunks）
//
// 多实例部署（清单第 209 节）：这两个池按「每个进程」算——Web 与每个 Worker 各自开一组。
// Payload 池 20 + 共享查询池 5 = 每进程最多 25 条连接；数据库的 max_connections 默认准备到 200（约 7 个进程）。
// 需要收紧或放开时用环境变量 PAYLOAD_DB_POOL_MAX / APP_DB_POOL_MAX 调整，运维台的「容量与多实例」面板按实际配置估算。
export const PAYLOAD_POOL_MIN = 2
export const PAYLOAD_POOL_MAX_LIMIT = 100
export const DEFAULT_PAYLOAD_POOL_MAX = 20
export const DEFAULT_SHARED_POOL_MAX = 5

export const parsePoolSize = (value: unknown, fallback: number, min = PAYLOAD_POOL_MIN, max = PAYLOAD_POOL_MAX_LIMIT): number => {
  const raw = String(value ?? '').trim()
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback
}

export const poolSizeWarnings = (env: Record<string, string | undefined> = process.env): string[] => {
  const warnings: string[] = []
  for (const [key, fallback] of [
    ['PAYLOAD_DB_POOL_MAX', DEFAULT_PAYLOAD_POOL_MAX],
    ['APP_DB_POOL_MAX', DEFAULT_SHARED_POOL_MAX],
  ] as const) {
    const raw = String(env[key] ?? '').trim()
    if (!raw) continue
    const parsed = Number(raw)
    if (!Number.isInteger(parsed) || parsed < PAYLOAD_POOL_MIN || parsed > PAYLOAD_POOL_MAX_LIMIT) {
      warnings.push(`[env] ${key}=${raw} 不是 ${PAYLOAD_POOL_MIN} 到 ${PAYLOAD_POOL_MAX_LIMIT} 的整数，已按默认值 ${fallback} 处理。`)
    }
  }
  return warnings
}

export const PAYLOAD_POOL_MAX = parsePoolSize(process.env.PAYLOAD_DB_POOL_MAX, DEFAULT_PAYLOAD_POOL_MAX)
export const SHARED_POOL_MAX = parsePoolSize(process.env.APP_DB_POOL_MAX, DEFAULT_SHARED_POOL_MAX)
export const PAYLOAD_CONNECT_TIMEOUT_MS = 5000

// 模块级共享连接池：替代“每请求 new Pool + end”的握手开销
// 挂到 globalWithPool，dev 热更新下避免连接泄漏式堆积
const globalWithPool = globalThis as typeof globalThis & {
  __autobomPgPool?: Pool
}

export const getDbPool = (): Pool =>
  globalWithPool.__autobomPgPool ??
  (globalWithPool.__autobomPgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: SHARED_POOL_MAX,
    idleTimeoutMillis: 30000,
  }))
