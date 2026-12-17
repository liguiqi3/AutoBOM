// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'

import { roleId } from '../helpers/roles'
import { issueEmailVerificationCode, issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { clearOutbox, getMessagingConfig, listOutbox } from '@/lib/messaging'

let payload: Payload
const created: Array<{ collection: 'users'; id: string }> = []

// 邮件与短信的提供方是 mock（仓库里 config/messaging.json 的默认值，流水线里也是它）时：
// 验证码链路照常走通，要发的邮件与短信进发件箱并作为 devCode 带回，Payload 自己的邮件（找回密码）也进发件箱。
// 整个过程不连任何外部服务
describe('mock 提供方下的验证码与邮件', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    expect(getMessagingConfig().email.provider).toBe('mock')
    expect(getMessagingConfig().sms.provider).toBe('mock')
    clearOutbox()
  })

  afterAll(async () => {
    // 只删这条用例自己建的记录，按 ID 逐个删（验证令牌与审计随账号删除或留在一次性库里）
    for (const { id } of created) {
      await payload.delete({ collection: 'users', id, overrideAccess: true }).catch(() => undefined)
    }
  })

  const createUser = async (email: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email, password: 'MockMail@123456', role: await roleId(payload, 'user'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    created.push({ collection: 'users', id: String(user.id) })
    return user
  }

  it('邮箱验证码：进发件箱、作为 devCode 带回、有效期取自配置', async () => {
    const email = `mock-mail-${Date.now()}@autobom.local`
    const issued = await issueEmailVerificationCode(payload, { email, purpose: 'register' })

    expect(issued.devCode).toMatch(/^\d{6}$/)
    const [message] = listOutbox({ channel: 'email', to: email })
    expect(message?.id).toBe(issued.outboxId)
    expect(message?.subject).toContain('验证码')
    expect(message?.text).toContain(issued.devCode!)

    const { ttlSeconds } = getMessagingConfig().code
    const token = await payload.find({ collection: 'verification-tokens', where: { target: { equals: email } }, limit: 1, sort: '-createdAt', overrideAccess: true })
    const seconds = (new Date(token.docs[0].expiresAt).getTime() - new Date(token.docs[0].createdAt).getTime()) / 1000
    expect(seconds).toBeGreaterThan(ttlSeconds - 5)
    expect(seconds).toBeLessThanOrEqual(ttlSeconds)
  })

  it('短信验证码：进发件箱（带验证码）、作为 devCode 带回', async () => {
    const phone = `139${String(Date.now()).slice(-8)}`
    const issued = await issueSmsVerificationCode(payload, { phone, purpose: 'login' })

    expect(issued.devCode).toMatch(/^\d{6}$/)
    const [message] = listOutbox({ channel: 'sms', to: phone })
    expect(message?.id).toBe(issued.outboxId)
    expect(message?.code).toBe(issued.devCode)
  })

  it('Payload 自己的邮件（找回密码）走同一个出口：mock 下进发件箱', async () => {
    const email = `mock-forgot-${Date.now()}@autobom.local`
    await createUser(email)

    await payload.forgotPassword({ collection: 'users', data: { email }, overrideAccess: true })

    const [message] = listOutbox({ channel: 'email', to: email })
    expect(message?.subject).toBeTruthy()
    // Payload 的找回密码邮件正文在 html 里（text 是空的）；发件箱记的就是交给出口的原文
    expect(message?.html || message?.text).toMatch(/reset/)
  })
})
