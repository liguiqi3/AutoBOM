import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildOpenApiSpec } from '@/lib/openapi/spec'
import {
  AUTH_RATE_LIMITS,
  authRateLimitRejection,
  checkRateLimit,
  clearTimedCounter,
  incrementTimedCounter,
  peekRateLimit,
  peekTimedCounter,
  rateLimitHeaders,
  resetMemoryRateLimits,
  resetMemoryTimedCounters,
} from '@/lib/security/rateLimit'

// 这一组用例把时钟定住：计数按「对齐时钟的窗口」分桶（checkRateLimit 里的 bucketSlot），用真实时钟的话，
// 几次调用跨过整分钟的那一瞬会落进两个窗口（本机在 23:05:00 前后出现过一次：第二次调用的余量是 1 不是 0）。
// 30 秒：离 60 秒与 600 秒两种窗口的边界都远
const FIXED_NOW_MS = 1_700_000_000_000 + 30_000

describe('阶段 8 基础设施：限流器与 OpenAPI 3.1 规范', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    resetMemoryRateLimits()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('按窗口计数：配额内放行，超限返回 429 元数据与 Retry-After 头', async () => {
    const r1 = await checkRateLimit({ key: 'unit:test', limit: 2, windowSec: 60 })
    const r2 = await checkRateLimit({ key: 'unit:test', limit: 2, windowSec: 60 })
    const r3 = await checkRateLimit({ key: 'unit:test', limit: 2, windowSec: 60 })

    expect(r1.allowed).toBe(true)
    expect(r1.remaining).toBe(1)
    expect(r2.allowed).toBe(true)
    expect(r2.remaining).toBe(0)
    expect(r3.allowed).toBe(false)
    expect(r3.remaining).toBe(0)
    expect(r3.retryAfterSec).toBeGreaterThanOrEqual(1)

    const headers = rateLimitHeaders(r3)
    expect(headers['X-RateLimit-Limit']).toBe('2')
    expect(headers['X-RateLimit-Remaining']).toBe('0')
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(1)
  })

  it('窗口对齐时钟：跨过窗口边界之后重新计数（边界前后各算各的）', async () => {
    // 59.999 秒与 60.001 秒属于两个窗口：后一次调用是新区间的第一次
    vi.setSystemTime(60_000 - 1)
    expect(await checkRateLimit({ key: 'unit:edge', limit: 2, windowSec: 60 })).toMatchObject({ allowed: true, remaining: 1 })
    expect(await checkRateLimit({ key: 'unit:edge', limit: 2, windowSec: 60 })).toMatchObject({ allowed: true, remaining: 0 })
    expect(await checkRateLimit({ key: 'unit:edge', limit: 2, windowSec: 60 })).toMatchObject({ allowed: false, remaining: 0 })

    vi.setSystemTime(60_000 + 1)
    const nextWindow = await checkRateLimit({ key: 'unit:edge', limit: 2, windowSec: 60 })
    expect(nextWindow.allowed).toBe(true)
    expect(nextWindow.remaining).toBe(1)
    // 重置时间与等待时间按新窗口的末尾算
    expect(nextWindow.resetAt).toBe(120)
  })

  it('peekRateLimit 只读不加一；认证限流闸按来源 IP 计数，超限给 429 与 Retry-After', async () => {
    // 没计数时是 0；计数之后读到的数不变（读三次都还是 1）
    expect(await peekRateLimit({ key: 'unit:peek', windowSec: 60 })).toBe(0)
    await checkRateLimit({ key: 'unit:peek', limit: 3, windowSec: 60 })
    expect(await peekRateLimit({ key: 'unit:peek', windowSec: 60 })).toBe(1)
    expect(await peekRateLimit({ key: 'unit:peek', windowSec: 60 })).toBe(1)
    await checkRateLimit({ key: 'unit:peek', limit: 3, windowSec: 60 })
    expect(await peekRateLimit({ key: 'unit:peek', windowSec: 60 })).toBe(2)

    // 发验证码：每个来源 IP 10 分钟 30 次
    const request = (ip: string) => new Request('http://localhost/api/auth/send-code', { method: 'POST', headers: { 'x-forwarded-for': ip } })
    expect(AUTH_RATE_LIMITS['send-code']).toEqual({ limit: 30, windowSec: 600 })
    for (let i = 0; i < 30; i += 1) expect(await authRateLimitRejection(request('203.0.113.5'), 'send-code')).toBeNull()
    // 超限回的是「已经算好的失败」（状态码、文案、带 Retry-After 的限流头），由路由用 jsonError 渲染；
    // 2026-12-11 之前这里自己拼响应，词典里收了译文、运行时却取不到
    const blocked = await authRateLimitRejection(request('203.0.113.5'), 'send-code')
    expect(blocked?.status).toBe(429)
    expect(blocked?.message).toMatch(/^验证码发送过于频繁，请在 \d+ 秒后重试。$/)
    expect(blocked?.extra).toBeUndefined()
    expect(Number(blocked?.headers?.['Retry-After'])).toBeGreaterThanOrEqual(1)
    expect(blocked?.headers?.['X-RateLimit-Limit']).toBe('30')
    expect(blocked && 'success' in blocked).toBe(false)
    // 没有代理头时落在同一个 unknown 桶里；别的 IP 不受影响
    expect(await authRateLimitRejection(request('203.0.113.6'), 'send-code')).toBeNull()
  })

  it('OpenAPI 3.1.0 规范包含全部核心 v1 路径与安全定义', () => {
    const spec = buildOpenApiSpec('https://bom.example.com/')
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers[0]?.url).toBe('https://bom.example.com/api/v1')
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe('bearer')
    expect(spec.components.securitySchemes.apiKeyHeader.name).toBe('X-API-Key')
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/health', '/openapi.json', '/boms', '/boms/{id}', '/materials', '/deliveries', '/reports/analytics']),
    )
  })
})

// 带到期时间的计数：没有注册的邮箱按 Payload 的口径锁定时用（到期时间从第一次加一起算，不对齐时钟）
describe('带到期时间的计数', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    resetMemoryTimedCounters()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('到期时间在第一次加一时定下：之后的加一不延长；到点之后读不到，再加一从 1 重新开始', async () => {
    expect(await peekTimedCounter('unit:tc')).toBeNull()

    expect(await incrementTimedCounter({ key: 'unit:tc', ttlSec: 600 })).toEqual({ count: 1, remainingMs: 600_000 })

    // 离到点还剩 1 秒时再加一：数涨了，到期时间没动
    vi.setSystemTime(599_000)
    expect(await incrementTimedCounter({ key: 'unit:tc', ttlSec: 600 })).toEqual({ count: 2, remainingMs: 1000 })
    // 只看不加：读几次都是 2
    expect(await peekTimedCounter('unit:tc')).toEqual({ count: 2, remainingMs: 1000 })
    expect(await peekTimedCounter('unit:tc')).toEqual({ count: 2, remainingMs: 1000 })

    // 到点了：读不到，再加一从 1 开始、重新起算
    vi.setSystemTime(600_000)
    expect(await peekTimedCounter('unit:tc')).toBeNull()
    expect(await incrementTimedCounter({ key: 'unit:tc', ttlSec: 600 })).toEqual({ count: 1, remainingMs: 600_000 })
  })

  it('清掉之后读不到；别的键互不影响；不足 1 秒的时长按 1 秒算', async () => {
    await incrementTimedCounter({ key: 'unit:tc:a', ttlSec: 60 })
    await incrementTimedCounter({ key: 'unit:tc:b', ttlSec: 60 })
    await incrementTimedCounter({ key: 'unit:tc:b', ttlSec: 60 })

    await clearTimedCounter('unit:tc:a')
    expect(await peekTimedCounter('unit:tc:a')).toBeNull()
    expect(await peekTimedCounter('unit:tc:b')).toEqual({ count: 2, remainingMs: 60_000 })

    expect(await incrementTimedCounter({ key: 'unit:tc:c', ttlSec: 0 })).toEqual({ count: 1, remainingMs: 1000 })
  })
})
