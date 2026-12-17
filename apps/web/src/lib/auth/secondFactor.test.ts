import { describe, expect, it } from 'vitest'

import { secondFactorRejection } from './secondFactor'

// 两步验证那一步的失败（2026-12-11 起）：这里只算「已经算好的失败」，路由用 jsonError 渲染——文案那时才按请求的语言取词。
// 此前这里自己拼响应，词典里收了这三句的译文，运行时却取不到，五种语言下都是中文
describe('两步验证的失败', () => {
  it('动态码不对：401、不带 Retry-After、并进调用方给的响应头、顶层字段 requires2FA', () => {
    const plan = secondFactorRejection({ ok: false, status: 401, retryAfterSec: 0 }, { 'X-RateLimit-Limit': '60' })
    expect(plan).toEqual({
      status: 401,
      message: '双因素验证码无效，请重试。',
      headers: { 'X-RateLimit-Limit': '60' },
      extra: { requires2FA: true },
    })
  })

  it('次数超限：429、文案里写明还要等多少秒、带 Retry-After', () => {
    const plan = secondFactorRejection({ ok: false, status: 429, retryAfterSec: 37 })
    expect(plan.status).toBe(429)
    expect(plan.message).toBe('动态码尝试次数过多，请在 37 秒后重试。')
    expect(plan.headers).toEqual({ 'Retry-After': '37' })
    expect(plan.extra).toEqual({ requires2FA: true })
  })

  it('并进去的响应头不被 Retry-After 之外的改动动到；调用方的 Retry-After 以这里算的为准', () => {
    const plan = secondFactorRejection({ ok: false, status: 429, retryAfterSec: 5 }, { 'Retry-After': '999', 'X-RateLimit-Limit': '60' })
    expect(plan.headers).toEqual({ 'Retry-After': '5', 'X-RateLimit-Limit': '60' })
  })
})
