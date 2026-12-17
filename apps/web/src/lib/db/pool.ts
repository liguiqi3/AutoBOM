import { Pool } from 'pg'

// Payload 连接池的大小与取连接的超时（payload.config.ts 用这两个值）。批量写入按它决定同时在途多少条：
// 一次写入握着一个连接做事务，读回文档时补查关联记录还可能再占一个——同时在途的条数超过池子能分给两层使用的数量，
// 就会互相等连接，等到超时（见 conversion/services/imports/shared.ts 的 mapInChunks）
export const PAYLOAD_POOL_MAX = 20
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
    max: 5,
    idleTimeoutMillis: 30000,
  }))
