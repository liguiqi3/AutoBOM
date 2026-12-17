import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 真实的 SMTP 与阿里云客户端都换成替身：这个文件里不会出现任何网络请求
const { sendMail, createTransport, smsRequests } = vi.hoisted(() => ({
  sendMail: vi.fn(),
  createTransport: vi.fn(),
  smsRequests: [] as Array<{ fields: Record<string, unknown> }>,
}))

vi.mock('nodemailer', () => {
  createTransport.mockImplementation(() => ({ sendMail }))
  return { createTransport }
})

vi.mock('@alicloud/dypnsapi20170525', () => {
  class FakeRequest {
    constructor(public fields: Record<string, unknown>) {}
  }
  return {
    default: class FakeDypnsClient {
      async sendSmsVerifyCodeWithOptions(request: FakeRequest) {
        smsRequests.push(request)
        return { body: { success: true, code: 'OK', model: { bizId: 'biz-1', verifyCode: request.fields.returnVerifyCode ? '654321' : undefined } } }
      }
      async checkSmsVerifyCodeWithOptions(request: FakeRequest) {
        smsRequests.push(request)
        return { body: { success: true, code: 'OK', model: { verifyResult: request.fields.verifyCode === '111111' ? 'PASS' : 'FAIL' } } }
      }
    },
    SendSmsVerifyCodeRequest: FakeRequest,
    CheckSmsVerifyCodeRequest: FakeRequest,
  }
})

import { resetMessagingConfig } from './config'
import { messagingCheck } from './check'
import { checkSmsCode, clearOutbox, codeChannelUsable, isEmailConfigured, isSmsConfigured, listOutbox, sendEmail, sendSmsCode } from './index'
import { messagingEmailAdapter } from './payloadAdapter'
import { resetSmtpTransport } from './smtp'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'autobom-messaging-'))
  vi.stubEnv('MESSAGING_CONFIG_FILE', path.join(dir, 'none.json'))
  resetMessagingConfig()
  resetSmtpTransport()
  clearOutbox()
  sendMail.mockReset()
  smsRequests.length = 0
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetMessagingConfig()
  resetSmtpTransport()
  clearOutbox()
  rmSync(dir, { recursive: true, force: true })
})

const useConfig = (value: unknown) => {
  const file = path.join(dir, 'messaging.local.json')
  writeFileSync(file, JSON.stringify(value))
  vi.stubEnv('MESSAGING_CONFIG_FILE', file)
  resetMessagingConfig()
}

describe('默认的 mock 提供方', () => {
  it('邮件不发出，记进发件箱；「配置好了没有」是 false', async () => {
    const result = await sendEmail({ to: 'a@example.com', subject: '主题', text: '正文', html: '<p>正文</p>' })
    expect(result).toMatchObject({ skipped: true, mock: true, provider: 'mock' })
    expect(sendMail).not.toHaveBeenCalled()
    expect(isEmailConfigured()).toBe(false)

    const [message] = listOutbox({ channel: 'email' })
    expect(message).toMatchObject({ channel: 'email', to: 'a@example.com', subject: '主题', text: '正文', html: '<p>正文</p>' })
    expect(message.id).toBe((result as { outboxId?: string }).outboxId)
  })

  it('短信不发出，验证码记进发件箱，签发结果按「本地核对」给', async () => {
    const result = await sendSmsCode('13800000000', '123456')
    expect(result).toMatchObject({ skipped: true, mock: true, provider: 'mock', verificationMode: 'local', expiresInSeconds: 300 })
    expect(isSmsConfigured()).toBe(false)

    const [message] = listOutbox({ channel: 'sms', to: '13800000000' })
    expect(message).toMatchObject({ channel: 'sms', code: '123456' })
    expect(message.id).toBe((result as { outboxId?: string }).outboxId)
    expect(listOutbox({ channel: 'email' })).toEqual([])
  })

  it('发件箱只留最近的一批，最新的排在前面', async () => {
    for (let index = 0; index < 205; index++) await sendEmail({ to: `u${index}@example.com`, subject: 's', text: 't' })
    const all = listOutbox({ limit: 500 })
    expect(all).toHaveLength(200)
    // 最早的五条被挤掉，u5 之后的都在
    expect(all[0].to).toBe('u204@example.com')
    expect(all[199].to).toBe('u5@example.com')
    expect(listOutbox({ to: 'u3@example.com' })).toEqual([])
    expect(listOutbox({ to: 'u10@example.com' })).toHaveLength(1)
  })
})

describe('选了 smtp', () => {
  it('配置齐了才建客户端、才真的发；发件人带上名称', async () => {
    useConfig({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com', user: 'noreply@example.com' } } })
    vi.stubEnv('EMAIL_SMTP_PASSWORD', 'secret')

    expect(isEmailConfigured()).toBe(true)
    sendMail.mockResolvedValueOnce({ accepted: ['a@example.com'] })
    const result = await sendEmail({ to: 'a@example.com', subject: '主题', text: '正文' })
    expect(result).toEqual({ provider: 'smtp', response: { accepted: ['a@example.com'] } })
    expect(createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'noreply@example.com', pass: 'secret' },
    })
    expect(sendMail).toHaveBeenCalledWith({ from: '"AutoBOM" <noreply@autobom.local>', to: 'a@example.com', subject: '主题', text: '正文' })
    // 真实提供方发的邮件不进发件箱
    expect(listOutbox()).toEqual([])
  })

  it('缺口令时同样不建客户端：口令只认环境变量', async () => {
    useConfig({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com', user: 'noreply@example.com' } } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(isEmailConfigured()).toBe(false)
    const result = await sendEmail({ to: 'a@example.com', subject: 's', text: 't' })
    expect(result).toMatchObject({ skipped: true, provider: 'smtp' })
    expect((result as { reason: string }).reason).toContain('EMAIL_SMTP_PASSWORD')
    expect(sendMail).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('发件人在配置里已经写了名称的原样用', async () => {
    useConfig({ email: { provider: 'smtp', from: 'BOM <bom@example.com>', smtp: { host: 'smtp.example.com', user: 'bom@example.com' } } })
    vi.stubEnv('EMAIL_SMTP_PASSWORD', 'secret')
    sendMail.mockResolvedValueOnce({})
    await sendEmail({ to: 'a@example.com', subject: 's', text: 't' })
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: 'BOM <bom@example.com>' }))
  })

  it('缺项时不建客户端，结果说明缺什么', async () => {
    useConfig({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com' } } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(isEmailConfigured()).toBe(false)

    const result = await sendEmail({ to: 'a@example.com', subject: 's', text: 't' })
    expect(result).toMatchObject({ skipped: true, provider: 'smtp' })
    expect((result as { reason: string }).reason).toContain('email.smtp.user')
    expect((result as { reason: string }).reason).toContain('EMAIL_SMTP_PASSWORD')
    expect(sendMail).not.toHaveBeenCalled()
    expect(messagingCheck().ok).toBe(false)
    error.mockRestore()
  })
})

describe('选了 aliyun', () => {
  it('配置齐了才调用短信服务：服务端不带回验证码时由服务端校验', async () => {
    useConfig({ sms: { provider: 'aliyun', codeSeconds: 600, aliyun: { signName: '示例', templateCode: 'SMS_100' } } })
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'key')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'secret')
    expect(isSmsConfigured()).toBe(true)

    const result = await sendSmsCode('13800000000', '123456')
    expect(result).toMatchObject({ provider: 'aliyun', verificationMode: 'provider', expiresInSeconds: 600 })
    expect(smsRequests[0].fields).toMatchObject({ signName: '示例', templateCode: 'SMS_100', phoneNumber: '13800000000', validTime: 600, returnVerifyCode: false })
    // 分钟数按有效秒数换算：600 秒是 10 分钟
    expect(JSON.parse(smsRequests[0].fields.templateParam as string)).toEqual({ code: '##code##', min: '10' })

    expect((await checkSmsCode('13800000000', '111111')).passed).toBe(true)
    expect((await checkSmsCode('13800000000', '000000')).passed).toBe(false)
    expect(listOutbox()).toEqual([])
  })

  it('服务端带回验证码时（本机核对）把它交出去', async () => {
    useConfig({ sms: { provider: 'aliyun', aliyun: { signName: '示例', templateCode: 'SMS_100' } } })
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'key')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'secret')
    vi.stubEnv('ALIYUN_SMS_RETURN_VERIFY_CODE', 'true')

    const result = await sendSmsCode('13800000000', '123456')
    expect(result).toMatchObject({ verificationMode: 'local', verifyCode: '654321' })
  })

  it('缺签名或模板时不调用短信服务', async () => {
    useConfig({ sms: { provider: 'aliyun', aliyun: { signName: '示例' } } })
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'key')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'secret')
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(isSmsConfigured()).toBe(false)
    const result = await sendSmsCode('13800000000', '123456')
    expect(result).toMatchObject({ skipped: true, provider: 'aliyun' })
    expect((result as { reason: string }).reason).toContain('sms.aliyun.templateCode')
    expect(smsRequests).toEqual([])
    expect((await checkSmsCode('13800000000', '111111')).passed).toBe(false)
    expect(smsRequests).toEqual([])
    error.mockRestore()
  })

  it('没有签名、没有密钥：都不调用短信服务', async () => {
    useConfig({ sms: { provider: 'aliyun', aliyun: { templateCode: 'SMS_100' } } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(isSmsConfigured()).toBe(false)
    const result = await sendSmsCode('13800000000', '123456')
    expect((result as { reason: string }).reason).toContain('sms.aliyun.signName')
    expect((result as { reason: string }).reason).toContain('ALIYUN_ACCESS_KEY_ID')
    expect(smsRequests).toEqual([])
    error.mockRestore()
  })
})

describe('Payload 自己发的邮件', () => {
  it('接到统一的出口上：多个收件人并成一个地址，mock 下进发件箱', async () => {
    const adapter = messagingEmailAdapter({ payload: {} as never })
    expect(adapter.defaultFromAddress).toBe('noreply@autobom.local')
    expect(adapter.defaultFromName).toBe('AutoBOM')

    await adapter.sendEmail({ to: ['a@example.com', { name: 'B', address: 'b@example.com' }], subject: '重置密码', text: '点这里', html: '<a>点这里</a>' })
    expect(listOutbox()[0]).toMatchObject({ channel: 'email', to: 'a@example.com, b@example.com', subject: '重置密码', html: '<a>点这里</a>' })
  })

  it('收件人是嵌套数组或分组时也全部摊平，没有地址的条目丢掉', async () => {
    const adapter = messagingEmailAdapter({ payload: {} as never })
    await adapter.sendEmail({
      to: [['a@example.com', [{ name: 'B', address: 'b@example.com' }]], { name: '审核组', group: [{ address: 'c@example.com' }, { name: 'D', address: 'd@example.com' }] }, { name: '没有地址' }],
      subject: '邀请',
      text: '正文',
    })
    expect(listOutbox()[0]).toMatchObject({ channel: 'email', to: 'a@example.com, b@example.com, c@example.com, d@example.com', subject: '邀请' })
  })
})

describe('交付前的核对', () => {
  it('默认配置：全部是 mock，没有必须处理的问题', () => {
    const { lines, ok } = messagingCheck()
    expect(ok).toBe(true)
    expect(lines.map((line) => line.text).join('\n')).toMatch(/邮件：提供方 mock/)
    expect(lines.some((line) => line.level === 'error')).toBe(false)
  })

  it('生产环境还是 mock：提醒但不算错误；选了真实提供方却缺项：算错误', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(messagingCheck().lines.some((line) => line.level === 'warn' && /邮件提供方是 mock/.test(line.text))).toBe(true)

    useConfig({ email: { provider: 'smtp' } })
    const report = messagingCheck()
    expect(report.ok).toBe(false)
    expect(report.lines.some((line) => line.level === 'error' && /email\.smtp\.host/.test(line.text))).toBe(true)
  })

  it('凭据齐了但提供方还是 mock：提醒不会发，也不算配置好了', () => {
    vi.stubEnv('EMAIL_SMTP_HOST', 'smtp.example.com')
    vi.stubEnv('EMAIL_SMTP_USER', 'noreply@example.com')
    vi.stubEnv('EMAIL_SMTP_PASSWORD', 'secret')
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'key')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'secret')
    resetMessagingConfig()
    expect(isEmailConfigured()).toBe(false)
    expect(isSmsConfigured()).toBe(false)
    expect(messagingCheck().lines.some((line) => line.level === 'warn' && /还是 mock/.test(line.text))).toBe(true)
  })
})

describe('验证码通道能不能用（codeChannelUsable）', () => {
  it('本地与测试环境：提供方是 mock 时验证码带得回来，两条通道都能用', () => {
    expect(codeChannelUsable('email')).toBe(true)
    expect(codeChannelUsable('sms')).toBe(true)
  })

  it('生产环境还是 mock：验证码不带回，两条通道都不能用——入口要收起来', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(codeChannelUsable('email')).toBe(false)
    expect(codeChannelUsable('sms')).toBe(false)
  })

  it('生产环境显式允许带回时（演示、流水线）能用', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('MESSAGING_EXPOSE_MOCK_CODE', 'true')
    expect(codeChannelUsable('email')).toBe(true)
    expect(codeChannelUsable('sms')).toBe(true)
  })

  it('选了真实提供方并且配置齐了就能用；选了却缺项的不能用', () => {
    vi.stubEnv('NODE_ENV', 'production')
    useConfig({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com', user: 'noreply@example.com' } } })
    vi.stubEnv('EMAIL_SMTP_PASSWORD', 'secret')
    expect(codeChannelUsable('email')).toBe(true)
    expect(codeChannelUsable('sms')).toBe(false)
    // 配置里有主机但没有账号：SMTP 不算配置完整
    useConfig({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com' } } })
    expect(codeChannelUsable('email')).toBe(false)
    useConfig({ sms: { provider: 'aliyun', codeSeconds: 600, aliyun: { signName: '示例', templateCode: 'SMS_100' } } })
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'key')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'secret')
    expect(codeChannelUsable('sms')).toBe(true)
  })
})
