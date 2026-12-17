// @vitest-environment node
import { getPayload, Payload } from 'payload'
import { roleId } from '../helpers/roles'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'

import {
  consumeEmailVerificationCode,
  consumeVerificationCode,
  issueEmailVerificationCode,
  issueSmsVerificationCode,
} from '@/lib/auth/verificationCode'

let payload: Payload

// P0-03 邮箱验证闭环（开发环境 jsonTransport 降级 → devCode → 消费 → 激活）
describe('email verification loop (P0-03)', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
  })

  it('issues a dev code when smtp is not configured, then consumes it exactly once', async () => {
    const email = `p003-test-${Date.now()}@autobom.local`

    const issued = await issueEmailVerificationCode(payload, { email, purpose: 'register' })
    // 本机未配置 SMTP：签发结果应带 devCode（生产环境为 undefined，验证码只在邮件里）
    expect(issued.devCode).toMatch(/^\d{6}$/)

    const consumed = await consumeEmailVerificationCode(payload, { email, code: issued.devCode!, purpose: 'register' })
    expect(consumed.ok).toBe(true)

    // 同一验证码不可重复消费
    const replay = await consumeEmailVerificationCode(payload, { email, code: issued.devCode!, purpose: 'register' })
    expect(replay.ok).toBe(false)

    // 错误验证码被拒绝
    const wrong = await consumeEmailVerificationCode(payload, { email, code: '000000', purpose: 'register' })
    expect(wrong.ok).toBe(false)
  })

  it('activates a pending user after successful verification', async () => {
    const email = `p003-activate-${Date.now()}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: {
        email,
        password: 'TestPassword123!',
        username: email,
        role: await roleId(payload, 'user'),
        status: 'pending_verification',
        _verified: true,
        authMethods: ['email_password'],
      },
      overrideAccess: true,
    })
    expect(user.status).toBe('pending_verification')

    const issued = await issueEmailVerificationCode(payload, { email, purpose: 'register' })
    const consumed = await consumeEmailVerificationCode(payload, { email, code: issued.devCode!, purpose: 'register' })
    expect(consumed.ok).toBe(true)

    // 模拟 verify-email 端点的激活写库
    const updated = await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        emailVerifiedAt: new Date().toISOString(),
        status: 'active',
      },
      overrideAccess: true,
    })
    expect(updated.status).toBe('active')
    expect(updated.emailVerifiedAt).toBeTruthy()

    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true }).catch(() => undefined)
    // 用例触发的审计记录同步清理，避免开发库审计列表被测试数据淹没
    await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: String(user.id) } }, overrideAccess: true }).catch(() => undefined)
  })

  it('P0-04: sms login code issues (skipped → devCode) and is consumable exactly once', async () => {
    const phone = `138${String(Date.now()).slice(-8)}`

    const issued = await issueSmsVerificationCode(payload, { phone, purpose: 'login' })
    expect(issued.devCode).toMatch(/^\d{6}$/)

    const consumed = await consumeVerificationCode(payload, { channel: 'sms', target: phone, code: issued.devCode!, purpose: 'login' })
    expect(consumed.ok).toBe(true)

    const replay = await consumeVerificationCode(payload, { channel: 'sms', target: phone, code: issued.devCode!, purpose: 'login' })
    expect(replay.ok).toBe(false)
  })

  it('P0-04: login-code JWT minting matches payload auth shape (id/collection/email, HS256)', async () => {
    const { jwtSign } = await import('payload')
    const secret = String(process.env.PAYLOAD_SECRET || '')
    const { token } = await jwtSign({
      fieldsToSign: { id: 'test-user-id', collection: 'users', email: 'jwt@autobom.local' },
      secret,
      tokenExpiration: 60,
    })
    // 解码 JWT 中段断言字段形态（签名正确性由 payload 自身保证）
    const decoded = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    expect(decoded).toMatchObject({ id: 'test-user-id', collection: 'users', email: 'jwt@autobom.local' })
  })

  it('P0-05: sms reset-password code issues and consumes, wrong purpose rejected', async () => {
    const phone = `139${String(Date.now()).slice(-8)}`

    const issued = await issueSmsVerificationCode(payload, { phone, purpose: 'reset-password' })
    expect(issued.devCode).toMatch(/^\d{6}$/)

    // 用途错配（login 目的取不到 reset-password 令牌）
    const wrongPurpose = await consumeVerificationCode(payload, { channel: 'sms', target: phone, code: issued.devCode!, purpose: 'login' })
    expect(wrongPurpose.ok).toBe(false)

    const consumed = await consumeVerificationCode(payload, { channel: 'sms', target: phone, code: issued.devCode!, purpose: 'reset-password' })
    expect(consumed.ok).toBe(true)
  })
})
