import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { schemaPushEnabled } from '@/lib/env'

import { getMessagingConfig, messagingSchema, resetMessagingConfig } from './config'
import { mockCodeExposed } from './index'

// 消息配置：仓库默认是 mock；覆盖文件与环境变量怎么叠加；写坏了要报得出原因
let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'autobom-messaging-'))
  // 测试不读开发机上的覆盖文件
  vi.stubEnv('MESSAGING_CONFIG_FILE', path.join(dir, 'none.json'))
  resetMessagingConfig()
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetMessagingConfig()
  rmSync(dir, { recursive: true, force: true })
})

const writeOverride = (value: unknown) => {
  const file = path.join(dir, 'messaging.local.json')
  writeFileSync(file, JSON.stringify(value))
  vi.stubEnv('MESSAGING_CONFIG_FILE', file)
  resetMessagingConfig()
  return file
}

describe('消息配置的读取', () => {
  it('仓库里的默认值：邮件与短信都是 mock，验证码 6 位、10 分钟', () => {
    const config = getMessagingConfig()
    expect(config.email.provider).toBe('mock')
    expect(config.sms.provider).toBe('mock')
    expect(config.email.smtp).toMatchObject({ host: '', port: 465, secure: true, passwordEnv: 'EMAIL_SMTP_PASSWORD' })
    expect(config.sms.codeSeconds).toBe(300)
    expect(config.code).toEqual({ length: 6, ttlSeconds: 600, exposeInMock: true })
  })

  it('覆盖文件里没写的项沿用默认值', () => {
    writeOverride({ email: { provider: 'smtp', smtp: { host: 'smtp.example.com' } }, code: { ttlSeconds: 300 } })
    const config = getMessagingConfig()
    expect(config.email).toMatchObject({ provider: 'smtp', from: 'noreply@autobom.local', fromName: 'AutoBOM', smtp: { host: 'smtp.example.com', port: 465 } })
    expect(config.code.ttlSeconds).toBe(300)
    expect(config.code.length).toBe(6)
    expect(config.sms.provider).toBe('mock')
  })

  it('环境变量覆盖文件里的值，变量名与旧版一致', () => {
    writeOverride({ email: { smtp: { host: 'file.example.com', port: 25 } }, sms: { codeSeconds: 600 } })
    vi.stubEnv('EMAIL_SMTP_HOST', 'env.example.com')
    vi.stubEnv('EMAIL_SMTP_PORT', '587')
    vi.stubEnv('EMAIL_SMTP_SECURE', 'false')
    vi.stubEnv('EMAIL_SMTP_USER', 'noreply@example.com')
    vi.stubEnv('EMAIL_FROM', 'bom@example.com')
    vi.stubEnv('MESSAGING_SMS_PROVIDER', 'aliyun')
    vi.stubEnv('ALIYUN_SMS_SIGN_NAME', '示例签名')
    vi.stubEnv('ALIYUN_DYPNS_TEMPLATE_CODE', 'SMS_100')
    vi.stubEnv('ALIYUN_SMS_VALID_SECONDS', '120')
    resetMessagingConfig()

    const config = getMessagingConfig()
    expect(config.email.smtp).toMatchObject({ host: 'env.example.com', port: 587, secure: false, user: 'noreply@example.com' })
    expect(config.email.from).toBe('bom@example.com')
    expect(config.sms.provider).toBe('aliyun')
    expect(config.sms.codeSeconds).toBe(120)
    expect(config.sms.aliyun).toMatchObject({ signName: '示例签名', templateCode: 'SMS_100' })
  })

  it('环境变量里的空值不覆盖；端口不是数字也不覆盖', () => {
    writeOverride({ email: { smtp: { host: 'file.example.com', port: 25 } } })
    vi.stubEnv('EMAIL_SMTP_HOST', '   ')
    vi.stubEnv('EMAIL_SMTP_PORT', 'abc')
    resetMessagingConfig()
    expect(getMessagingConfig().email.smtp).toMatchObject({ host: 'file.example.com', port: 25 })
  })

  it('覆盖文件不是合法的 JSON、或者值不合法时，错误里说得出文件与原因', () => {
    const file = path.join(dir, 'broken.json')
    writeFileSync(file, '{ "email": {')
    vi.stubEnv('MESSAGING_CONFIG_FILE', file)
    resetMessagingConfig()
    expect(() => getMessagingConfig()).toThrow(/broken\.json 读不出来或不是合法的 JSON/)

    writeOverride({ email: { provider: 'sendgrid' }, code: { length: 3 } })
    expect(() => getMessagingConfig()).toThrow(/email\.provider.*code\.length/)
  })

  it('一份写全了的配置能原样通过校验', () => {
    const config = messagingSchema.parse({
      email: { provider: 'smtp', from: 'noreply@example.com', fromName: 'BOM', smtp: { host: 'h', port: 465, secure: true, user: 'u', passwordEnv: 'SMTP_PASS' } },
      sms: { provider: 'aliyun', codeSeconds: 300, aliyun: { endpoint: 'e', signName: 's', templateCode: 't', templateParam: '', schemeName: 'AutoBOM', countryCode: '86', accessKeyIdEnv: 'K', accessKeySecretEnv: 'S' } },
      code: { length: 6, ttlSeconds: 600, exposeInMock: true },
    })
    expect(config.email.smtp.passwordEnv).toBe('SMTP_PASS')
    expect(config.sms.aliyun.accessKeyIdEnv).toBe('K')
  })
})

describe('mock 下验证码要不要带回', () => {
  it('提供方是 mock、配置允许、且不是生产环境：带回', () => {
    expect(mockCodeExposed('email')).toBe(true)
    expect(mockCodeExposed('sms')).toBe(true)
  })

  it('配置关掉了就不带回', () => {
    writeOverride({ code: { exposeInMock: false } })
    expect(mockCodeExposed('email')).toBe(false)
  })

  it('生产环境下即使提供方是 mock 也不带回，除非显式打开', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(mockCodeExposed('sms')).toBe(false)
    vi.stubEnv('MESSAGING_EXPOSE_MOCK_CODE', 'true')
    expect(mockCodeExposed('sms')).toBe(true)
  })

  it('选了真实提供方的渠道永远不带回', () => {
    vi.stubEnv('MESSAGING_EMAIL_PROVIDER', 'smtp')
    resetMessagingConfig()
    expect(mockCodeExposed('email')).toBe(false)
    expect(mockCodeExposed('sms')).toBe(true)
  })
})

describe('表结构推送的开关', () => {
  it('只有环境变量打开、并且库名以 _push 结尾时才生效', () => {
    const env = { PAYLOAD_DB_PUSH: 'true', DATABASE_URL: 'postgres://u:p@h:5433/autobom_push' }
    expect(schemaPushEnabled(env)).toBe(true)
    expect(schemaPushEnabled({ ...env, DATABASE_URL: 'postgres://u:p@h:5433/autobom_push?sslmode=disable' })).toBe(true)
    // 开发库、生产库、测试副本：变量怎么写都不推
    expect(schemaPushEnabled({ ...env, DATABASE_URL: 'postgres://u:p@h:5433/autobom' })).toBe(false)
    expect(schemaPushEnabled({ ...env, DATABASE_URL: 'postgres://u:p@h:5433/autobom_e2e' })).toBe(false)
    expect(schemaPushEnabled({ ...env, DATABASE_URL: 'postgres://u:p@h:5433/autobom_pushed' })).toBe(false)
    expect(schemaPushEnabled({ ...env, PAYLOAD_DB_PUSH: 'false' })).toBe(false)
    expect(schemaPushEnabled({ DATABASE_URL: 'postgres://u:p@h:5433/autobom_push' })).toBe(false)
  })
})
