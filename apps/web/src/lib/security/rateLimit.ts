import { getRedisConnection } from '@/lib/queue/queues'
import type { FailurePlan } from '@/lib/utils/errors'

// 接口限流器（平台蓝图 4.1 / N8-03）：
// 按窗口计数，窗口对齐时钟（bucketSlot）：同一个键在一个窗口里最多放行 limit 次，跨过窗口边界之后重新计数。
// 所以它不是滑动窗口——边界前后的一小段时间里，最多能放行两个窗口的额度。
// 优先基于 Redis 计数（多实例共享配额），Redis 不可用或测试环境降级为进程内内存计数，两种后端同一个口径。

export interface RateLimitInput {
  key: string
  limit: number
  windowSec: number
}

export interface RateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  resetAt: number // unix seconds
  retryAfterSec: number
  backend: 'redis' | 'memory'
}

type MemoryBucket = { count: number; resetAtMs: number }
const memoryBuckets = new Map<string, MemoryBucket>()

const MAX_MEMORY_KEYS = 10_000

const pruneMemoryBuckets = (nowMs: number) => {
  if (memoryBuckets.size < MAX_MEMORY_KEYS) return
  for (const [k, v] of memoryBuckets.entries()) {
    if (v.resetAtMs <= nowMs) memoryBuckets.delete(k)
  }
}

export const resetMemoryRateLimits = () => {
  memoryBuckets.clear()
}

export const checkRateLimit = async (input: RateLimitInput): Promise<RateLimitResult> => {
  const limit = Math.max(1, Math.floor(input.limit))
  const windowSec = Math.max(1, Math.floor(input.windowSec))
  const nowMs = Date.now()
  const windowMs = windowSec * 1000
  const bucketSlot = Math.floor(nowMs / windowMs)
  const resetAtMs = (bucketSlot + 1) * windowMs
  const resetAt = Math.ceil(resetAtMs / 1000)
  const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000))
  const redisKey = `autobom:rl:${input.key}:${bucketSlot}`

  // 仅当显式配置 REDIS_URL 且客户端已就绪时尝试 Redis；避免测试/无 Redis 环境阻塞
  if (process.env.REDIS_URL && process.env.VITEST !== 'true') {
    try {
      const redis = getRedisConnection()
      if (redis.status === 'ready') {
        const count = await redis.incr(redisKey)
        if (count === 1) await redis.expire(redisKey, windowSec + 2)
        const allowed = count <= limit
        return {
          allowed,
          limit,
          remaining: Math.max(0, limit - count),
          resetAt,
          retryAfterSec: allowed ? 0 : retryAfterSec,
          backend: 'redis',
        }
      }
    } catch {
      // Redis 瞬断时优雅降级到进程内窗口
    }
  }

  pruneMemoryBuckets(nowMs)
  const existing = memoryBuckets.get(redisKey)
  const count = existing && existing.resetAtMs > nowMs ? existing.count + 1 : 1
  memoryBuckets.set(redisKey, { count, resetAtMs })
  const allowed = count <= limit
  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt,
    retryAfterSec: allowed ? 0 : retryAfterSec,
    backend: 'memory',
  }
}

export const rateLimitHeaders = (result: RateLimitResult): Record<string, string> => {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(result.resetAt),
  }
  if (!result.allowed) {
    headers['Retry-After'] = String(result.retryAfterSec)
  }
  return headers
}

export const extractClientIp = (request: Request): string => {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp
  return 'unknown'
}

// 只看当前窗口已经计数多少、不加一。验证码输错锁定用：先看是不是已经锁了，再决定要不要验这一位
export const peekRateLimit = async (input: { key: string; windowSec: number }): Promise<number> => {
  const windowMs = Math.max(1, Math.floor(input.windowSec)) * 1000
  const nowMs = Date.now()
  const redisKey = `autobom:rl:${input.key}:${Math.floor(nowMs / windowMs)}`

  if (process.env.REDIS_URL && process.env.VITEST !== 'true') {
    try {
      const redis = getRedisConnection()
      if (redis.status === 'ready') return Number((await redis.get(redisKey)) || 0)
    } catch {
      // Redis 瞬断时按进程内窗口算
    }
  }

  const existing = memoryBuckets.get(redisKey)
  return existing && existing.resetAtMs > nowMs ? existing.count : 0
}

// 带到期时间的计数（2026-12-06 起）。上面那套是按墙上时钟对齐的固定窗口：落在第几个窗口、什么时候结束都由时钟决定，
// 有的规则不是这样计时的——Payload 的登录锁定是从达到上限的那一次失败起锁 lockTime，失败次数一直累计到锁定过期。
// 要让没有注册的邮箱表现得和注册了的账号一模一样（否则从 Retry-After 与恢复时间上就看得出邮箱有没有注册），
// 就得有一个「第一次加一时起算、到点自动消失」的计数。Redis 不可用时退回进程内，口径与上面相同。
export interface TimedCounterInput {
  key: string
  ttlSec: number
}

export interface TimedCounterState {
  count: number
  remainingMs: number
}

type MemoryTimedCounter = { count: number; expiresAtMs: number }
const memoryTimedCounters = new Map<string, MemoryTimedCounter>()

const MAX_MEMORY_TIMED_KEYS = 10_000

const timedRedisKey = (key: string) => `autobom:tc:${key}`

export const resetMemoryTimedCounters = () => {
  memoryTimedCounters.clear()
}

// 过期的清完还超过上限就不再记新的键：宁可少锁一次，不让进程内的表被不存在的邮箱撑大
const roomForMemoryTimedCounter = (nowMs: number) => {
  if (memoryTimedCounters.size < MAX_MEMORY_TIMED_KEYS) return true
  for (const [k, v] of memoryTimedCounters.entries()) {
    if (v.expiresAtMs <= nowMs) memoryTimedCounters.delete(k)
  }
  return memoryTimedCounters.size < MAX_MEMORY_TIMED_KEYS
}

// 加一与设到期、读数与读剩余时间各自在一条脚本里完成：中间不会插进别的请求
// （键在却没有到期时间时补上：加一之后进程被打断会留下这种键，它会一直不过期）
const INCREMENT_TIMED_COUNTER_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
local t = redis.call('PTTL', KEYS[1])
if c == 1 or t < 0 then
  t = tonumber(ARGV[1])
  redis.call('PEXPIRE', KEYS[1], t)
end
return { c, t }
`
const PEEK_TIMED_COUNTER_SCRIPT = `
local c = redis.call('GET', KEYS[1])
if not c then return { 0, 0 } end
return { c, redis.call('PTTL', KEYS[1]) }
`

// 加一。到期时间在第一次加一时定下，之后的加一不延长。进程内的表满了、记不下时返回 null（调用方按「没记上」处理）
export const incrementTimedCounter = async (input: TimedCounterInput): Promise<TimedCounterState | null> => {
  const ttlMs = Math.max(1, Math.floor(input.ttlSec)) * 1000
  const nowMs = Date.now()
  const redisKey = timedRedisKey(input.key)

  if (process.env.REDIS_URL && process.env.VITEST !== 'true') {
    try {
      const redis = getRedisConnection()
      if (redis.status === 'ready') {
        const [count, remainingMs] = (await redis.eval(INCREMENT_TIMED_COUNTER_SCRIPT, 1, redisKey, ttlMs)) as [number, number]
        return { count: Number(count), remainingMs: Math.max(0, Number(remainingMs)) }
      }
    } catch {
      // Redis 瞬断时优雅降级到进程内
    }
  }

  if (!roomForMemoryTimedCounter(nowMs)) return null
  const existing = memoryTimedCounters.get(redisKey)
  const state: MemoryTimedCounter =
    existing && existing.expiresAtMs > nowMs ? { count: existing.count + 1, expiresAtMs: existing.expiresAtMs } : { count: 1, expiresAtMs: nowMs + ttlMs }
  memoryTimedCounters.set(redisKey, state)
  return { count: state.count, remainingMs: Math.max(0, state.expiresAtMs - nowMs) }
}

// 只看不计：键不在或已过期时返回 null
export const peekTimedCounter = async (key: string): Promise<TimedCounterState | null> => {
  const nowMs = Date.now()
  const redisKey = timedRedisKey(key)

  if (process.env.REDIS_URL && process.env.VITEST !== 'true') {
    try {
      const redis = getRedisConnection()
      if (redis.status === 'ready') {
        const [count, remainingMs] = (await redis.eval(PEEK_TIMED_COUNTER_SCRIPT, 1, redisKey)) as [number, number]
        if (Number(count) < 1 || Number(remainingMs) <= 0) return null
        return { count: Number(count), remainingMs: Number(remainingMs) }
      }
    } catch {
      // Redis 瞬断时按进程内的算
    }
  }

  const existing = memoryTimedCounters.get(redisKey)
  if (!existing || existing.expiresAtMs <= nowMs) return null
  return { count: existing.count, remainingMs: existing.expiresAtMs - nowMs }
}

// 清掉（比如上锁的同时清掉失败次数：锁定过期之后计数重来）
export const clearTimedCounter = async (key: string): Promise<void> => {
  const redisKey = timedRedisKey(key)
  if (process.env.REDIS_URL && process.env.VITEST !== 'true') {
    try {
      const redis = getRedisConnection()
      if (redis.status === 'ready') {
        await redis.del(redisKey)
        return
      }
    } catch {
      // Redis 瞬断时退回进程内
    }
  }
  memoryTimedCounters.delete(redisKey)
}

// 认证接口共用的限流闸（2026-12-06 起）：按来源 IP 计数。密码登录一直有每分钟 60 次的限制，发验证码、验证码登录、
// 注册、找回密码、重置密码这几条路此前没有——6 位数字的验证码经不起无限次试，短信也不能让别人随意触发。
// 取 IP 的方式与密码登录相同：只认反向代理写进来的 X-Forwarded-For / X-Real-Ip，直连时所有请求落在同一个桶里。
export const AUTH_RATE_LIMITS = {
  login: { limit: 60, windowSec: 60 },
  'login-code': { limit: 60, windowSec: 60 },
  'send-code': { limit: 30, windowSec: 600 },
  register: { limit: 20, windowSec: 600 },
  'forgot-password': { limit: 10, windowSec: 600 },
  'reset-password': { limit: 60, windowSec: 60 },
  'verify-code': { limit: 60, windowSec: 60 },
  // 企业单点登录的两个路由（发起 / 回调）与密码登录同一套口径：按来源 IP 每分钟 60 次
  'oidc-login': { limit: 60, windowSec: 60 },
  'oidc-callback': { limit: 60, windowSec: 60 },
} as const

export type AuthRateLimitedRoute = keyof typeof AUTH_RATE_LIMITS

// 九句限流文案，{sec} 换成还要等多少秒。导出给词典的守护用例逐句核对（i18n/apiMessages.test.ts）——按字面量扫源码的守护看不到取自常量的句子
export const AUTH_LIMIT_MESSAGES: Record<AuthRateLimitedRoute, string> = {
  login: '登录尝试过于频繁，请在 {sec} 秒后重试。',
  'login-code': '验证码登录尝试过于频繁，请在 {sec} 秒后重试。',
  'send-code': '验证码发送过于频繁，请在 {sec} 秒后重试。',
  register: '注册尝试过于频繁，请在 {sec} 秒后重试。',
  'forgot-password': '找回密码的请求过于频繁，请在 {sec} 秒后重试。',
  'reset-password': '重置密码尝试过于频繁，请在 {sec} 秒后重试。',
  'verify-code': '尝试次数过多，请在 {sec} 秒后重试。',
  // 企业单点登录的两条（2026-12-19 起）
  'oidc-login': '企业登录发起过于频繁，请在 {sec} 秒后重试。',
  'oidc-callback': '企业登录回调过于频繁，请在 {sec} 秒后重试。',
}

// 超限返回「已经算好的失败」（429、文案、带 Retry-After 的限流头），没超限返回 null；路由用 jsonError 渲染它，文案那时才按请求的语言取词。
// 这个文件不引 Next 与词典（Worker、脚本、各服务也引它），所以不在这里拼响应——
// 2026-12-11 之前这里自己拼响应：词典里收了这七句的译文，运行时却取不到，五种语言下都是中文
export const authRateLimitRejection = async (request: Request, route: AuthRateLimitedRoute): Promise<FailurePlan | null> => {
  const rl = await checkRateLimit({ key: `auth:${route}:${extractClientIp(request)}`, ...AUTH_RATE_LIMITS[route] })
  if (rl.allowed) return null
  return { status: 429, message: AUTH_LIMIT_MESSAGES[route].replace('{sec}', String(rl.retryAfterSec)), headers: rateLimitHeaders(rl) }
}
