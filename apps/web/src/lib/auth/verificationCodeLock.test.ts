import type { Payload } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CODE_LOCKED_MESSAGE, CODE_MAX_FAILURES, consumeVerificationCode, hashVerificationCode } from './verificationCode'
import { peekRateLimit, resetMemoryRateLimits } from '@/lib/security/rateLimit'

// 验证码输错锁定：用替身顶着数据库，只看计数的口径
const find = vi.fn(async () => ({ docs: [] as { id: string; expiresAt: string; tokenHash: string; providerPayload: unknown }[] }))
const update = vi.fn(async () => ({}))
const payload = { find, update } as unknown as Payload

describe('验证码输错锁定', () => {
  const input = { channel: 'sms' as const, target: '13800000000', code: '000000', purpose: 'login' as const }
  const lockKey = 'code:sms:login:13800000000'

  beforeEach(() => {
    resetMemoryRateLimits()
    find.mockClear()
    update.mockClear()
    find.mockImplementation(async () => ({ docs: [] }))
  })

  it('同一个目标、同一个用途：窗口内前 5 次输错回原来的原因，第 6 次起回「次数过多」并带 rateLimited', async () => {
    for (let attempt = 0; attempt < CODE_MAX_FAILURES; attempt += 1) {
      expect(await consumeVerificationCode(payload, input)).toEqual({ ok: false, message: '验证码无效或已过期' })
    }
    expect(await peekRateLimit({ key: lockKey, windowSec: 600 })).toBe(CODE_MAX_FAILURES)
    find.mockClear()
    expect(await consumeVerificationCode(payload, input)).toEqual({ ok: false, message: CODE_LOCKED_MESSAGE, rateLimited: true })
    // 第 6 次根本没有去查令牌
    expect(find).not.toHaveBeenCalled()
  })

  it('锁了之后输对也不认（根本不去查令牌）；别的用途不受影响；窗口的计数清掉之后恢复', async () => {
    for (let attempt = 0; attempt < CODE_MAX_FAILURES; attempt += 1) await consumeVerificationCode(payload, input)

    find.mockClear()
    const locked = await consumeVerificationCode(payload, { ...input, code: '123456' })
    expect(locked).toEqual({ ok: false, message: CODE_LOCKED_MESSAGE, rateLimited: true })
    expect(find).not.toHaveBeenCalled()

    expect(await consumeVerificationCode(payload, { ...input, purpose: 'reset-password' })).toEqual({ ok: false, message: '验证码无效或已过期' })
    expect(await consumeVerificationCode(payload, { ...input, target: '13900000000' })).toEqual({ ok: false, message: '验证码无效或已过期' })

    resetMemoryRateLimits()
    expect(await consumeVerificationCode(payload, input)).toEqual({ ok: false, message: '验证码无效或已过期' })
  })

  it('输对了不占额度：成功之后失败计数仍是 0；过期的令牌算一次失败', async () => {
    const expires = new Date(Date.now() + 60_000).toISOString()
    find.mockImplementation(async () => ({ docs: [{ id: 'token-1', expiresAt: expires, tokenHash: hashVerificationCode('123456'), providerPayload: {} }] }))
    expect(await consumeVerificationCode(payload, { ...input, code: '123456' })).toEqual({ ok: true })
    expect(update).toHaveBeenCalledTimes(1)
    expect(await peekRateLimit({ key: lockKey, windowSec: 600 })).toBe(0)

    find.mockImplementation(async () => ({ docs: [{ id: 'token-2', expiresAt: '2000-01-01T00:00:00.000Z', tokenHash: hashVerificationCode('123456'), providerPayload: {} }] }))
    expect(await consumeVerificationCode(payload, { ...input, code: '123456' })).toEqual({ ok: false, message: '验证码已过期，请重新获取' })
    expect(await peekRateLimit({ key: lockKey, windowSec: 600 })).toBe(1)
  })
})
