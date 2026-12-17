import { createHash, randomInt } from 'crypto'

import type { Payload } from 'payload'

import { translatorFor } from '@/i18n/language'
import { checkSmsCode, getMessagingConfig, mockCodeExposed, sendSmsCode } from '@/lib/messaging'
import { sendTransactionalEmail } from '@/lib/notifications/email'
import { checkRateLimit, peekRateLimit } from '@/lib/security/rateLimit'

// P0-03/04/05 验证码签发/消费（PRD §7.2/§16）：
// 验证码的位数与有效期取自 config/messaging.json。邮件与短信的提供方默认是 mock（不联网）：这时消息只记进发件箱，
// 签发的接口把验证码作为 devCode 带回来，开发、演示与端到端据此走通闭环；选了真实提供方时验证码只出现在真实的邮件 / 短信里。
// 令牌 sha256 哈希落库、一次性消费

export type CodePurpose = 'register' | 'login' | 'reset-password' | 'verify'
export type CodeChannel = 'email' | 'sms'

export type IssuedCode = {
  providerPayload: unknown
  devCode?: string
  // 提供方是 mock 时，这条消息在发件箱里的编号
  outboxId?: string
}

export const hashVerificationCode = (code: string) =>
  createHash('sha256').update(code).digest('hex')

// 通道用不了时各入口回给调用方的原因（i18n/apiMessages.ts 里有英文，改动时两处一起改）。
// 验证码送不出去（没配短信 / 邮件服务，也带不回来）的入口早点明说，不让访客填完表单等一封永远不来的邮件
export const SMS_UNAVAILABLE_MESSAGE = '短信服务没有配置，暂时不能发送短信验证码。'
export const EMAIL_UNAVAILABLE_MESSAGE = '邮件服务没有配置，暂时不能发送验证邮件。'
export const REGISTER_EMAIL_UNAVAILABLE_MESSAGE = '邮件服务没有配置，暂时不能自助注册（注册后要通过邮件验证邮箱）。请联系管理员开通账号。'

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const newCode = () => {
  const { length } = getMessagingConfig().code
  return String(randomInt(10 ** (length - 1), 10 ** length))
}

const expiresAt = () => new Date(Date.now() + getMessagingConfig().code.ttlSeconds * 1000).toISOString()

// 消息没有真的发出（提供方是 mock）并且配置允许带回时，验证码才作为 devCode 返回；
// 真实提供方下（包括没配置完整而被跳过的情形）永远不带回
const devCodeOf = (channel: CodeChannel, providerPayload: unknown, code: string): string | undefined => {
  const result = asObject(providerPayload)
  return result?.skipped === true && result.mock === true && mockCodeExposed(channel) ? code : undefined
}

const outboxIdOf = (providerPayload: unknown) => {
  const outboxId = asObject(providerPayload)?.outboxId
  return typeof outboxId === 'string' ? outboxId : undefined
}

const storeToken = async (
  payload: Payload,
  input: { channel: CodeChannel; target: string; purpose: CodePurpose; token: string; providerPayload: unknown },
) => {
  await payload.create({
    collection: 'verification-tokens',
    data: {
      channel: input.channel,
      target: input.target,
      purpose: input.purpose,
      tokenHash: hashVerificationCode(input.token),
      expiresAt: expiresAt(),
      status: 'active',
      providerPayload: input.providerPayload as any,
    },
    overrideAccess: true,
  })
}

// 邮件验证码：邮件用发码时界面的语言写——入口路由把请求的语言带过来，没有带时按默认的中文。
// 短信走的是短信服务商那边的中文模板，不随界面语言变
export const issueEmailVerificationCode = async (
  payload: Payload,
  input: { email: string; purpose: CodePurpose; locale?: string | null },
): Promise<IssuedCode> => {
  const code = newCode()
  const minutes = Math.round(getMessagingConfig().code.ttlSeconds / 60)
  const say = translatorFor(input.locale)
  const providerPayload = await sendTransactionalEmail({
    to: input.email,
    subject: say('mail.verify.subject'),
    text: say('mail.verify.body', { code, n: minutes }),
  })

  await storeToken(payload, { channel: 'email', target: input.email, purpose: input.purpose, token: code, providerPayload })

  return { providerPayload, devCode: devCodeOf('email', providerPayload, code), outboxId: outboxIdOf(providerPayload) }
}

// 短信验证码：provider 返回 verifyCode（local 模式）或被 mock 跳过时本地持码；
// provider 自校验模式（无 verifyCode）由消费端走 checkSmsCode
export const issueSmsVerificationCode = async (
  payload: Payload,
  input: { phone: string; purpose: CodePurpose },
): Promise<IssuedCode> => {
  const code = newCode()
  const providerPayload = await sendSmsCode(input.phone, code)

  const provider = asObject(providerPayload)
  const skipped = provider?.skipped === true
  const providerCode = typeof provider?.verifyCode === 'string' && provider.verifyCode ? provider.verifyCode : undefined
  const token = skipped ? code : (providerCode ?? code)

  await storeToken(payload, { channel: 'sms', target: input.phone, purpose: input.purpose, token, providerPayload })

  return { providerPayload, devCode: devCodeOf('sms', providerPayload, code), outboxId: outboxIdOf(providerPayload) }
}

const usesProviderVerification = (providerPayload: unknown) =>
  asObject(providerPayload)?.verificationMode === 'provider'

export type ConsumeResult = { ok: true } | { ok: false; message: string; details?: unknown; rateLimited?: boolean }

// 输错锁定（2026-12-06 起）：同一个目标、同一个用途的验证码，在窗口内输错达到上限之后哪怕输对也不认。
// 6 位数字只有一百万种，此前可以对着一个手机号无限次试；只数失败的次数，输对了不占。
export const CODE_MAX_FAILURES = 5
export const CODE_FAILURE_WINDOW_SEC = 600
export const CODE_LOCKED_MESSAGE = '验证码输错次数过多，请 10 分钟后再试或重新获取验证码。'

export const consumeVerificationCode = async (
  payload: Payload,
  input: { channel: CodeChannel; target: string; code: string; purpose: CodePurpose },
): Promise<ConsumeResult> => {
  const lockKey = `code:${input.channel}:${input.purpose}:${input.target}`
  const locked: ConsumeResult = { ok: false, message: CODE_LOCKED_MESSAGE, rateLimited: true }
  if ((await peekRateLimit({ key: lockKey, windowSec: CODE_FAILURE_WINDOW_SEC })) >= CODE_MAX_FAILURES) return locked
  // 每一次失败都记一笔；这一笔正好把额度用完时改成「次数过多」的提示
  const fail = async (message: string, details?: unknown): Promise<ConsumeResult> => {
    const rl = await checkRateLimit({ key: lockKey, limit: CODE_MAX_FAILURES, windowSec: CODE_FAILURE_WINDOW_SEC })
    return rl.allowed ? { ok: false, message, details } : locked
  }

  const tokens = await payload.find({
    collection: 'verification-tokens',
    where: {
      and: [
        { channel: { equals: input.channel } },
        { target: { equals: input.target } },
        { purpose: { equals: input.purpose } },
        { status: { equals: 'active' } },
        // 邮箱按哈希精确定位；短信 provider 模式的哈希是服务侧值，取最新令牌后再判定
        ...(input.channel === 'email' ? [{ tokenHash: { equals: hashVerificationCode(input.code) } }] : []),
      ],
    },
    sort: '-createdAt',
    limit: 1,
    overrideAccess: true,
  })

  const token = tokens.docs[0]
  if (!token) return fail('验证码无效或已过期')
  if (new Date(token.expiresAt).getTime() < Date.now()) return fail('验证码已过期，请重新获取')

  let providerPayload = token.providerPayload
  if (input.channel === 'sms' && usesProviderVerification(token.providerPayload)) {
    const checked = await checkSmsCode(input.target, input.code)
    if (!checked.passed) return fail('验证码无效或已过期', checked.providerPayload)
    providerPayload = { issued: token.providerPayload, verification: checked.providerPayload }
  } else if (token.tokenHash !== hashVerificationCode(input.code)) {
    return fail('验证码无效或已过期')
  }

  await payload.update({
    collection: 'verification-tokens',
    id: token.id,
    data: { status: 'consumed', consumedAt: new Date().toISOString(), providerPayload: providerPayload as any },
    overrideAccess: true,
  })
  return { ok: true }
}

// 便捷别名（邮箱注册验证沿用）
export const consumeEmailVerificationCode = (
  payload: Payload,
  input: { email: string; code: string; purpose: CodePurpose },
) => consumeVerificationCode(payload, { channel: 'email', target: input.email, code: input.code, purpose: input.purpose })
