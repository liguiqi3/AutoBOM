// 邮件与短信的统一出口：按 config/messaging.json 里选的提供方分发。业务代码只认这里
// （lib/notifications/email.ts 与认证用的 verificationCode.ts 也只是转到这里）。
// mock 提供方不连任何服务；smtp 与 aliyun 只在配置完整时才创建客户端——开发、测试与流水线里永远不会有真实的网络请求
import { aliyunReadiness, checkAliyunSmsCode, sendAliyunSmsCode, type AliyunSmsSendPayload } from './aliyunSms'
import { getMessagingConfig, type ImProvider } from './config'
import { imReadiness, sendImWebhook, type ImMessage } from './imWebhook'
import { recordOutbox } from './outbox'
import { sendSmtpEmail, smtpReadiness } from './smtp'

export { clearOutbox, listOutbox } from './outbox'
export type { OutboxChannel, OutboxMessage } from './outbox'
export { getMessagingConfig, resetMessagingConfig, type ImProvider } from './config'
export { messagingCheck, type CheckLine } from './check'
export { buildDingtalkPayload, buildFeishuPayload, buildWecomPayload, imReadiness, ProviderDeliveryError, signDingtalkUrl, signFeishu, type ImMessage } from './imWebhook'

export type EmailMessage = { to: string; subject: string; text: string; html?: string }

export type EmailSendResult =
  | { skipped: true; provider: 'mock' | 'smtp'; mock?: boolean; reason: string; outboxId?: string }
  | { skipped?: undefined; provider: 'smtp'; response: unknown }

export type SmsSendResult = { skipped: true; provider: 'mock' | 'aliyun'; mock?: true; reason: string; outboxId?: string } | AliyunSmsSendPayload

const MOCK_EMAIL_REASON = '邮件提供方是 mock（config/messaging.json）'
const MOCK_SMS_REASON = '短信提供方是 mock（config/messaging.json）'

export const emailProvider = () => getMessagingConfig().email.provider
export const smsProvider = () => getMessagingConfig().sms.provider
export const imProvider = (): ImProvider => getMessagingConfig().im.provider

export type ImSendResult =
  | { skipped: true; provider: ImProvider; mock?: boolean; reason: string; outboxId?: string }
  | { skipped?: undefined; provider: 'wecom' | 'dingtalk' | 'feishu'; status: number }

export const isImConfigured = () => {
  const { im } = getMessagingConfig()
  if (im.provider === 'none' || im.provider === 'mock') return false
  return imReadiness(im).ok
}

export const messagingChannelStatus = () => {
  const cfg = getMessagingConfig()
  const smtp = smtpReadiness(cfg.email.smtp)
  const aliyun = aliyunReadiness(cfg.sms.aliyun)
  const im = imReadiness(cfg.im)
  return {
    email: { provider: cfg.email.provider, ready: cfg.email.provider === 'mock' || smtp.ok, missing: cfg.email.provider === 'smtp' && !smtp.ok ? smtp.missing : [] },
    sms: { provider: cfg.sms.provider, ready: cfg.sms.provider === 'mock' || aliyun.ok, missing: cfg.sms.provider === 'aliyun' && !aliyun.ok ? aliyun.missing : [] },
    im: {
      provider: cfg.im.provider,
      ready: cfg.im.provider === 'mock' || (cfg.im.provider !== 'none' && im.ok),
      missing: cfg.im.provider !== 'none' && cfg.im.provider !== 'mock' && !im.ok ? im.missing : [],
    },
  }
}

export const sendImMessage = async (message: ImMessage, fetchImpl?: typeof fetch): Promise<ImSendResult> => {
  const { im } = getMessagingConfig()
  if (im.provider === 'none') {
    return { skipped: true, provider: 'none', reason: '即时通讯渠道已关闭（im.provider = none）' }
  }
  if (im.provider === 'mock') {
    const stored = recordOutbox({
      channel: 'im',
      to: 'im:mock',
      subject: message.title,
      text: message.linkUrl ? `${message.text}\n${message.linkUrl}` : message.text,
    })
    console.log(`[messaging:mock] 即时通讯 → ${message.title}（没有真的发出，记在发件箱 ${stored.id}）`)
    return { skipped: true, mock: true, provider: 'mock', reason: '即时通讯提供方是 mock（config/messaging.json）', outboxId: stored.id }
  }
  const readiness = imReadiness(im)
  if (!readiness.ok) {
    console.error(`[messaging] 即时通讯提供方选的是 ${im.provider}，但没配置完整（缺 ${readiness.missing.join('、')}）：消息未发出 → ${message.title}`)
    return { skipped: true, provider: im.provider, reason: `即时通讯未配置完整：缺 ${readiness.missing.join('、')}` }
  }
  return sendImWebhook(readiness, message, fetchImpl)
}

// 「配置完整」= 选了真实提供方，并且它要的项都齐了。通知模块据此决定要不要尝试发邮件
export const isEmailConfigured = () => {
  const { email } = getMessagingConfig()
  return email.provider === 'smtp' && smtpReadiness(email.smtp).ok
}

export const isSmsConfigured = () => {
  const { sms } = getMessagingConfig()
  return sms.provider === 'aliyun' && aliyunReadiness(sms.aliyun).ok
}

// 提供方是 mock 时，签发验证码的接口要不要把验证码带回来。真实提供方下永远不带回；
// 生产环境下即使提供方是 mock 也不带回，除非显式设置 MESSAGING_EXPOSE_MOCK_CODE=true
export const mockCodeExposed = (channel: 'email' | 'sms') => {
  const config = getMessagingConfig()
  const mock = channel === 'email' ? config.email.provider === 'mock' : config.sms.provider === 'mock'
  if (!mock || !config.code.exposeInMock) return false
  return process.env.NODE_ENV !== 'production' || process.env.MESSAGING_EXPOSE_MOCK_CODE === 'true'
}

// 验证码这条通道现在能不能把码送到使用者手里：真实的提供方配置完整，或者提供方是 mock 且配置允许把码带回来。
// 对外的部署里两头都不满足时（没配邮件 / 短信服务），注册验证、找回密码、验证码登录都是走不通的——入口要收起来，接口要明说
export const codeChannelUsable = (channel: 'email' | 'sms'): boolean =>
  channel === 'email' ? isEmailConfigured() || mockCodeExposed('email') : isSmsConfigured() || mockCodeExposed('sms')

const sendMockEmail = (message: EmailMessage): EmailSendResult => {
  const stored = recordOutbox({ channel: 'email', ...message })
  console.log(`[messaging:mock] 邮件 → ${message.to}｜${message.subject}（没有真的发出，记在发件箱 ${stored.id}）`)
  return { skipped: true, mock: true, provider: 'mock', reason: MOCK_EMAIL_REASON, outboxId: stored.id }
}

export const sendEmail = async (message: EmailMessage): Promise<EmailSendResult> => {
  const { email } = getMessagingConfig()
  if (email.provider === 'mock') return sendMockEmail(message)

  const readiness = smtpReadiness(email.smtp)
  if (!readiness.ok) {
    console.error(`[messaging] 邮件提供方选的是 smtp，但没配置完整（缺 ${readiness.missing.join('、')}）：这封邮件没有发出 → ${message.to}`)
    return { skipped: true, provider: 'smtp', reason: `SMTP 未配置完整：缺 ${readiness.missing.join('、')}` }
  }
  return { provider: 'smtp', response: await sendSmtpEmail(email, readiness.value, message) }
}

export const sendSmsCode = async (phone: string, code: string): Promise<SmsSendResult> => {
  const { sms } = getMessagingConfig()
  if (sms.provider === 'mock') {
    const stored = recordOutbox({
      channel: 'sms',
      to: phone,
      text: `验证码 ${code}，${Math.ceil(sms.codeSeconds / 60)} 分钟内有效。`,
      code,
    })
    console.log(`[messaging:mock] 短信 → ${phone}（没有真的发出，记在发件箱 ${stored.id}）`)
    return {
      skipped: true,
      mock: true,
      provider: 'mock',
      reason: MOCK_SMS_REASON,
      verificationMode: 'local',
      expiresInSeconds: sms.codeSeconds,
      outboxId: stored.id,
    }
  }

  const readiness = aliyunReadiness(sms.aliyun)
  if (!readiness.ok) {
    console.error(`[messaging] 短信提供方选的是 aliyun，但没配置完整（缺 ${readiness.missing.join('、')}）：这条短信没有发出 → ${phone}`)
    return { skipped: true, provider: 'aliyun', reason: `阿里云短信没配置完整：缺 ${readiness.missing.join('、')}` }
  }
  return sendAliyunSmsCode(sms, readiness, phone)
}

// 只在服务端校验模式（签发时服务端没有带回验证码）下会走到；mock 下签发时带回的是应用自己的码，不走这里
export const checkSmsCode = async (phone: string, code: string) => {
  const { sms } = getMessagingConfig()
  const readiness = sms.provider === 'aliyun' ? aliyunReadiness(sms.aliyun) : { ok: false as const, missing: ['短信提供方不是 aliyun'] }
  if (!readiness.ok) {
    return { passed: false, providerPayload: { skipped: true, reason: `阿里云短信没配置完整：缺 ${readiness.missing.join('、')}` } }
  }
  return checkAliyunSmsCode(sms, readiness, phone, code)
}
