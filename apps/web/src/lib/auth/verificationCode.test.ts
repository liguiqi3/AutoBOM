import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashVerificationCode, issueEmailVerificationCode, issueSmsVerificationCode } from './verificationCode'
import { clearOutbox, listOutbox, resetMessagingConfig } from '@/lib/messaging'

// 验证码的签发：位数与有效期取自 config/messaging.json；提供方是 mock 时才把验证码作为 devCode 带回。
// 数据库用替身：只看签发时写进 verification-tokens 的内容
let dir: string
const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'token-1', ...data }))
const payload = { create } as unknown as Payload

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'autobom-code-'))
  vi.stubEnv('MESSAGING_CONFIG_FILE', path.join(dir, 'none.json'))
  resetMessagingConfig()
  clearOutbox()
  create.mockClear()
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetMessagingConfig()
  clearOutbox()
  rmSync(dir, { recursive: true, force: true })
})

const useConfig = (value: unknown) => {
  const file = path.join(dir, 'messaging.local.json')
  writeFileSync(file, JSON.stringify(value))
  vi.stubEnv('MESSAGING_CONFIG_FILE', file)
  resetMessagingConfig()
}

const stored = () => create.mock.calls[0]?.[0].data as { tokenHash: string; expiresAt: string; channel: string; target: string }

describe('验证码的签发', () => {
  it('提供方是 mock：验证码作为 devCode 带回，令牌按哈希落库，有效期取自配置', async () => {
    const before = Date.now()
    const issued = await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'register' })

    expect(issued.devCode).toMatch(/^\d{6}$/)
    const token = stored()
    expect(token.tokenHash).toBe(hashVerificationCode(issued.devCode!))
    expect(token.channel).toBe('email')
    expect(token.target).toBe('a@example.com')
    // 有效期取自配置（600 秒）；取时间与签发之间隔着几毫秒，留 5 秒的余量
    expect(Date.parse(token.expiresAt) - before).toBeGreaterThan(600_000 - 5_000)
    expect(Date.parse(token.expiresAt) - before).toBeLessThanOrEqual(600_000 + 5_000)
    expect(listOutbox({ channel: 'email' })[0]?.text).toContain(issued.devCode!)
  })

  it('位数与有效期可以配置', async () => {
    useConfig({ code: { length: 4, ttlSeconds: 300 } })
    const before = Date.now()
    const issued = await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'register' })

    expect(issued.devCode).toMatch(/^\d{4}$/)
    expect(Date.parse(stored().expiresAt) - before).toBeLessThanOrEqual(300_000 + 5_000)
  })

  it('选了真实提供方（哪怕没配置完整、被跳过）也不带回验证码', async () => {
    useConfig({ email: { provider: 'smtp' } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const issued = await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'register' })
    expect(issued.devCode).toBeUndefined()
    expect(issued.providerPayload).toMatchObject({ skipped: true, provider: 'smtp' })
    // 验证码照样落库（只是没人收到）
    expect(stored().tokenHash).toMatch(/^[0-9a-f]{64}$/)
    error.mockRestore()
  })

  it('配置关掉了带回', async () => {
    useConfig({ code: { exposeInMock: false } })
    const issued = await issueSmsVerificationCode(payload, { phone: '13800000000', purpose: 'login' })
    expect(issued.devCode).toBeUndefined()
    expect(issued.outboxId).toBeTruthy()
  })

  // 邮件用发码时界面的语言写（入口路由把语言带过来）；没带、或不是六种语言之一时按中文
  it('邮件的标题与正文跟着传入的语言写，验证码与有效期都带进去', async () => {
    const sent = () => listOutbox({ channel: 'email' })
    const zh = await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'login' })
    expect(sent()[0]).toMatchObject({ to: 'a@example.com', subject: 'AutoBOM 邮箱验证码' })
    expect(sent()[0]?.text).toBe(`你的验证码是 ${zh.devCode}，10 分钟内有效。如非本人操作请忽略本邮件。`)

    clearOutbox()
    const ja = await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'login', locale: 'ja' })
    expect(sent()[0]?.subject).toBe('AutoBOM メール認証コード')
    expect(sent()[0]?.text).toContain(`認証コードは ${ja.devCode} です。10 分間有効です。`)

    clearOutbox()
    await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'login', locale: 'fr' })
    expect(sent()[0]?.subject).toBe('Code de vérification AutoBOM')
    expect(sent()[0]?.text).toMatch(/^Votre code de vérification est \d{6}\. Il est valable 10 minutes\./)

    clearOutbox()
    await issueEmailVerificationCode(payload, { email: 'a@example.com', purpose: 'login', locale: 'xx' })
    expect(sent()[0]?.subject).toBe('AutoBOM 邮箱验证码')
  })
})
