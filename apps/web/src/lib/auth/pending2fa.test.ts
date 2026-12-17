import { beforeEach, describe, expect, it, vi } from 'vitest'

import { consumePending2faUse, issuePending2faToken, PENDING_2FA_TTL_SEC, verifyPending2faToken } from './pending2fa'
import { resetMemoryTimedCounters } from '@/lib/security/rateLimit'

// 短信验证码登录第二步的凭据：签发、校验、过期与一次性
describe('短信登录的两步验证凭据', () => {
  const secret = 'unit-test-secret-with-enough-length'
  const now = Date.parse('2026-12-06T00:00:00.000Z')

  beforeEach(() => {
    resetMemoryTimedCounters()
  })

  it('签发之后能验出账号；每张凭据的随机号不同；有效期 5 分钟，过了就验不过', () => {
    const first = issuePending2faToken(secret, 'user-1', now)
    const second = issuePending2faToken(secret, 'user-1', now)
    expect(verifyPending2faToken(secret, first, now)).toEqual({ userId: 'user-1', jti: expect.any(String) })
    expect(verifyPending2faToken(secret, second, now)?.jti).not.toBe(verifyPending2faToken(secret, first, now)?.jti)
    const last = now + PENDING_2FA_TTL_SEC * 1000 - 1
    expect(verifyPending2faToken(secret, first, last)?.userId).toBe('user-1')
    expect(verifyPending2faToken(secret, first, last + 1)).toBeNull()
  })

  it('改了正文或签名、换一把密钥、形状不对：都验不过', () => {
    const token = issuePending2faToken(secret, 'user-1', now)
    const [body, signature] = token.split('.') as [string, string]
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { uid: string }
    const forgedBody = Buffer.from(JSON.stringify({ ...claims, uid: 'user-2' })).toString('base64url')

    // 把账号换成别人：签名对不上
    expect(verifyPending2faToken(secret, `${forgedBody}.${signature}`, now)).toBeNull()
    // 改签名
    expect(verifyPending2faToken(secret, `${body}.${signature.slice(0, -2)}AA`, now)).toBeNull()
    // 换密钥
    expect(verifyPending2faToken('another-secret-with-enough-length', token, now)).toBeNull()
    // 形状不对：没有点、两个点、空的、不是 base64 的签名、不是 JSON 的正文
    expect(verifyPending2faToken(secret, body, now)).toBeNull()
    expect(verifyPending2faToken(secret, `${token}.x`, now)).toBeNull()
    expect(verifyPending2faToken(secret, '.', now)).toBeNull()
    expect(verifyPending2faToken(secret, `${body}.!!!!`, now)).toBeNull()
    const notJson = `${Buffer.from('not json').toString('base64url')}.${signature}`
    expect(verifyPending2faToken(secret, notJson, now)).toBeNull()
    expect(verifyPending2faToken(secret, 'x'.repeat(2000), now)).toBeNull()
  })

  it('用过一次就作废：第一次 true、第二次 false；没有凭据（第一步直接带了动态码）时恒为 true', async () => {
    const ticket = verifyPending2faToken(secret, issuePending2faToken(secret, 'user-1', now), now)
    expect(ticket).not.toBeNull()
    expect(await consumePending2faUse(ticket!.jti)).toBe(true)
    expect(await consumePending2faUse(ticket!.jti)).toBe(false)
    expect(await consumePending2faUse(null)).toBe(true)
    expect(await consumePending2faUse(null)).toBe(true)
  })

  it('跨过 5 分钟的整点也只能用一次：计数从第一次用的时候起算，不按对齐时钟的窗口', async () => {
    // 按墙上时钟对齐的 5 分钟窗口在 12:05:00 换桶。凭据 12:03:00 发出（12:08:00 过期），
    // 12:04:59 用过一次、12:05:01 再用：凭据还在有效期内，第二次必须被拒
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const issuedAt = Date.parse('2026-12-10T12:03:00.000Z')
      const token = issuePending2faToken(secret, 'user-1', issuedAt)
      vi.setSystemTime(Date.parse('2026-12-10T12:04:59.000Z'))
      const ticket = verifyPending2faToken(secret, token)
      expect(ticket).not.toBeNull()
      expect(await consumePending2faUse(ticket!.jti)).toBe(true)
      vi.setSystemTime(Date.parse('2026-12-10T12:05:01.000Z'))
      expect(verifyPending2faToken(secret, token)).not.toBeNull()
      expect(await consumePending2faUse(ticket!.jti)).toBe(false)
      // 到凭据过期前的最后一刻都是第 2 次；换一张凭据各算各的
      vi.setSystemTime(Date.parse('2026-12-10T12:07:59.000Z'))
      expect(await consumePending2faUse(ticket!.jti)).toBe(false)
      expect(await consumePending2faUse(verifyPending2faToken(secret, issuePending2faToken(secret, 'user-1', Date.now()))!.jti)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
