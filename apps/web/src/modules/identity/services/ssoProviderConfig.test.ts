import { describe, expect, it } from 'vitest'

import { dictionaries } from '@/i18n/dictionaries'
import { labelText } from '@/lib/payload/labels'
import { decryptSecret, encryptSecret } from '@/lib/security/secretBox'
import { PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { decryptTotpSecret, encryptTotpSecret } from '@/lib/security/totp'

import {
  collectSsoProviderProblems,
  normalizeSsoProvider,
  ssoEndpointProblem,
  ssoSlugProblem,
  SSO_MAPPING_DEFAULTS,
} from './ssoProviderConfig'

// 提供方配置的归一化与校验（纯函数，不连数据库）：
// slug 规则、端点的 https 策略、各类必填的端点与密钥、字段映射必填、签名方式只认两种。
// 密钥加密盒的往返与「用途隔离」（TOTP 的密文不能当提供方的秘密解开）也在这里核对。
// sso.manage 权限点的六种语言叫法由 labelTranslations.test 兜底，这里再逐语言断言一遍。

const keysOf = (problems: ReturnType<typeof collectSsoProviderProblems>): string[] => problems.map((problem) => problem.key)

describe('提供方标识（slug）的规则', () => {
  it('小写字母、数字与连字符；以字母或数字开头；最长 64', () => {
    expect(ssoSlugProblem('acme')).toBeNull()
    expect(ssoSlugProblem('a1')).toBeNull()
    expect(ssoSlugProblem('ok-slug-2')).toBeNull()
    expect(ssoSlugProblem('')).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem(undefined)).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem('-lead')).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem('UPPER')).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem('a_b')).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem('a'.repeat(65))).toMatchObject({ key: 'adm.sso.reason.slugInvalid' })
    expect(ssoSlugProblem('a'.repeat(64))).toBeNull()
  })

  it('oidc 是内置那一家保留的', () => {
    expect(ssoSlugProblem('oidc')).toMatchObject({ key: 'adm.sso.reason.slugReserved' })
  })
})

describe('端点的 https 策略（与运行时同一套公共件）', () => {
  it('https 一律可以；http 只有回环 + 显式放行才可；别的不合语法的一律拒', () => {
    expect(ssoEndpointProblem('https://idp.example.com/token', false, 'token endpoint')).toBeNull()
    expect(ssoEndpointProblem('http://idp.example.com/token', true, 'token endpoint')).toMatchObject({ key: 'adm.sso.reason.endpointInsecure' })
    expect(ssoEndpointProblem('http://127.0.0.1:9000/token', true, 'token endpoint')).toBeNull()
    expect(ssoEndpointProblem('http://127.0.0.1:9000/token', false, 'token endpoint')).toMatchObject({ key: 'adm.sso.reason.endpointInsecure' })
    expect(ssoEndpointProblem('not a url', true, 'token endpoint')).toMatchObject({ key: 'adm.sso.reason.endpointInsecure' })
    expect(ssoEndpointProblem('', true, 'token endpoint')).toBeNull()
  })
})

describe('保存前的完整校验（collectSsoProviderProblems）', () => {
  const base = { slug: 'acme', kind: 'oauth2', clientId: 'client-1', clientSecretEncrypted: 'v1:x:y:z', subjectField: 'sub' }

  it('oauth2：三个端点与客户端秘密必填；缺一个报一个；密钥已存（密文在库里）就算配了', () => {
    const problems = collectSsoProviderProblems(base, { allowLoopbackHttp: false, hasClientSecret: true })
    expect(keysOf(problems)).toEqual([
      'adm.sso.reason.endpointRequired',
      'adm.sso.reason.endpointRequired',
      'adm.sso.reason.endpointRequired',
    ])
    // 密文不在、也没提交新的：秘密缺失这一条也要报
    const noSecret = collectSsoProviderProblems(
      { ...base, authorizationEndpoint: 'https://a/authorize', tokenEndpoint: 'https://a/token', userinfoEndpoint: 'https://a/u' },
      { allowLoopbackHttp: false },
    )
    expect(keysOf(noSecret)).toEqual(['adm.sso.reason.secretRequired'])
    const complete = collectSsoProviderProblems(
      {
        ...base,
        authorizationEndpoint: 'https://a/authorize',
        tokenEndpoint: 'https://a/token',
        userinfoEndpoint: 'https://a/u',
      },
      { allowLoopbackHttp: false, hasClientSecret: true },
    )
    expect(complete).toEqual([])
  })

  it('oauth1：四个端点必填；签名方式只认 HMAC-SHA1 / RSA-SHA1（PLAINTEXT 不配不出来）；HMAC 要秘密、RSA 要私钥', () => {
    const endpoints = {
      requestTokenEndpoint: 'https://a/request_token',
      authorizationEndpoint: 'https://a/authorize',
      accessTokenEndpoint: 'https://a/access_token',
      userinfoEndpoint: 'https://a/u',
      subjectField: 'sub',
    }
    const hmacMissing = collectSsoProviderProblems({ slug: 'acme', kind: 'oauth1', clientId: 'c', signatureMethod: 'HMAC-SHA1', ...endpoints }, { allowLoopbackHttp: false })
    expect(keysOf(hmacMissing)).toEqual(['adm.sso.reason.hmacSecretRequired'])
    const hmacOk = collectSsoProviderProblems(
      { slug: 'acme', kind: 'oauth1', clientId: 'c', signatureMethod: 'HMAC-SHA1', clientSecretEncrypted: 'v1:x:y:z', ...endpoints },
      { allowLoopbackHttp: false, hasClientSecret: true },
    )
    expect(hmacOk).toEqual([])
    expect(keysOf(collectSsoProviderProblems({ slug: 'acme', kind: 'oauth1', clientId: 'c', signatureMethod: 'PLAINTEXT', clientSecretEncrypted: 'v1:x:y:z', ...endpoints }, { allowLoopbackHttp: false }))).toContain(
      'adm.sso.reason.signatureInvalid',
    )
    expect(keysOf(collectSsoProviderProblems({ slug: 'acme', kind: 'oauth1', clientId: 'c', signatureMethod: 'RSA-SHA1', clientSecretEncrypted: 'v1:x:y:z', ...endpoints }, { allowLoopbackHttp: false }))).toContain(
      'adm.sso.reason.rsaKeyRequired',
    )
    const rsaOk = collectSsoProviderProblems(
      { slug: 'acme', kind: 'oauth1', clientId: 'c', signatureMethod: 'RSA-SHA1', rsaPrivateKeyEncrypted: 'v1:x:y:z', ...endpoints },
      { allowLoopbackHttp: false, hasRsaPrivateKey: true },
    )
    expect(rsaOk).toEqual([])
  })

  it('oidc：issuerUrl 必填，端点可以全空（走发现文档）；客户端秘密必填', () => {
    const missing = collectSsoProviderProblems({ slug: 'acme', kind: 'oidc', clientId: 'c', clientSecretEncrypted: 'v1:x:y:z' }, { allowLoopbackHttp: false, hasClientSecret: true })
    expect(keysOf(missing)).toEqual(['adm.sso.reason.issuerRequired'])
    const complete = collectSsoProviderProblems(
      { slug: 'acme', kind: 'oidc', clientId: 'c', clientSecretEncrypted: 'v1:x:y:z', issuerUrl: 'https://idp.example.com' },
      { allowLoopbackHttp: false, hasClientSecret: true },
    )
    expect(complete).toEqual([])
    const noSecret = collectSsoProviderProblems({ slug: 'acme', kind: 'oidc', clientId: 'c', issuerUrl: 'https://idp.example.com' }, { allowLoopbackHttp: false })
    expect(keysOf(noSecret)).toEqual(['adm.sso.reason.secretRequired'])
  })

  it('字段映射：oauth2 / oauth1 的 subject 字段必填；oidc 不需要；clientId 缺失每类都报', () => {
    expect(keysOf(collectSsoProviderProblems({ slug: 'acme', kind: 'oauth2', clientId: 'c', authorizationEndpoint: 'https://a/authorize', tokenEndpoint: 'https://a/t', userinfoEndpoint: 'https://a/u', clientSecretEncrypted: 'v1:x:y:z' }, { allowLoopbackHttp: false, hasClientSecret: true }))).toContain(
      'adm.sso.reason.subjectFieldRequired',
    )
    expect(collectSsoProviderProblems({ slug: 'acme', kind: 'oidc', clientId: 'c', issuerUrl: 'https://i', clientSecretEncrypted: 'v1:x:y:z' }, { allowLoopbackHttp: false, hasClientSecret: true })).toEqual([])
    expect(keysOf(collectSsoProviderProblems({ slug: 'acme', kind: 'oauth2', clientSecretEncrypted: 'v1:x:y:z' }, { allowLoopbackHttp: false }))).toContain('adm.sso.reason.clientIdRequired')
  })

  it('端点给了值就逐个过 https 策略；kind 写错按无效拒', () => {
    const insecure = collectSsoProviderProblems(
      { ...base, authorizationEndpoint: 'http://idp.example.com/authorize', tokenEndpoint: 'https://a/t', userinfoEndpoint: 'https://a/u' },
      { allowLoopbackHttp: false, hasClientSecret: true },
    )
    expect(keysOf(insecure)).toEqual(['adm.sso.reason.endpointInsecure'])
    const badKind = collectSsoProviderProblems({ slug: 'acme', kind: 'saml', clientId: 'c' }, { allowLoopbackHttp: false })
    expect(keysOf(badKind)).toEqual(['adm.sso.reason.kindInvalid'])
  })
})

describe('归一化（normalizeSsoProvider）', () => {
  it('映射留空补默认、scopes 按类型补默认、开关布尔化、空白裁掉', () => {
    const normalized = normalizeSsoProvider({
      slug: ' acme ',
      kind: 'oauth2',
      clientId: ' c ',
      scopes: '  ',
      tokenAuthMethod: 'post',
      signatureMethod: 'nope',
      linkByEmail: 'yes',
      usePkce: false,
      subjectField: ' ',
    })
    expect(normalized.slug).toBe('acme')
    expect(normalized.clientId).toBe('c')
    expect(normalized.scopes).toBe('profile email')
    expect(normalized.mapping).toEqual({ subject: SSO_MAPPING_DEFAULTS.subjectField, email: 'email', emailVerified: 'email_verified', name: 'name', username: 'username' })
    expect(normalized.tokenAuthMethod).toBe('post')
    expect(normalized.signatureMethod).toBe('HMAC-SHA1')
    expect(normalized.linkByEmail).toBe(false)
    expect(normalized.usePkce).toBe(false)
    // oidc 的默认 scope 与空白的 issuerUrl / jwksUri
    const oidc = normalizeSsoProvider({ slug: 'o', kind: 'oidc', clientId: 'c' })
    expect(oidc.scopes).toBe('openid email profile')
    expect(oidc.issuerUrl).toBe('')
    expect(oidc.jwksUri).toBe('')
    expect(oidc.usePkce).toBe(false)
    // oauth1 的令牌端点
    const oauth1 = normalizeSsoProvider({ slug: 'o', kind: 'oauth1', clientId: 'c', requestTokenEndpoint: ' https://a/request ', accessTokenEndpoint: 'https://a/access' })
    expect(oauth1.requestTokenEndpoint).toBe('https://a/request')
    expect(oauth1.accessTokenEndpoint).toBe('https://a/access')
  })
})

describe('密钥加密盒（secretBox）与用途隔离', () => {
  it('往返一致；换应用秘密或换用途解不开；密文里没有明文', () => {
    const ciphertext = encryptSecret('client-secret-plain', 'app-secret', 'sso-client-v1')
    expect(ciphertext).not.toContain('client-secret-plain')
    expect(decryptSecret(ciphertext, 'app-secret', 'sso-client-v1')).toBe('client-secret-plain')
    expect(() => decryptSecret(ciphertext, 'another-app-secret', 'sso-client-v1')).toThrow()
    // 用途隔离：拿「客户端秘密」的密文当「RSA 私钥」（或 TOTP）解，认证标签对不上
    expect(() => decryptSecret(ciphertext, 'app-secret', 'sso-rsa-v1')).toThrow()
    expect(() => decryptSecret(ciphertext, 'app-secret', 'totp-v1')).toThrow()
  })

  it('TOTP 的封装改到 secretBox 之后行为不变（同一前缀，已入库的密文解得开）', () => {
    const encrypted = encryptTotpSecret('JBSWY3DPEHPK3PXP', 'app-secret')
    expect(encrypted.startsWith('v1:')).toBe(true)
    expect(decryptTotpSecret(encrypted, 'app-secret')).toBe('JBSWY3DPEHPK3PXP')
    // 旧实现产出的密文（同一派生前缀 autobom-totp-v1）照样解得开
    const legacyShape = encryptSecret('JBSWY3DPEHPK3PXP', 'app-secret', 'totp-v1')
    expect(decryptTotpSecret(legacyShape, 'app-secret')).toBe('JBSWY3DPEHPK3PXP')
    expect(() => decryptTotpSecret('v1:bad:bad:bad', 'app-secret')).toThrow()
  })
})

describe('sso.manage 权限点的六种语言叫法', () => {
  it('在权限点全集里；中文、英文各有一份；日、法、德、韩各有译文且不与英文相同', () => {
    expect(PERMISSIONS).toContain('sso.manage')
    const label = permissionCatalog['sso.manage'].label
    expect(label.zh).toBe('企业登录：管理')
    expect(label.en).toBe('Enterprise SSO: manage')
    for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
      const text = labelText(label, locale)
      expect(text.trim(), locale).not.toBe('')
      expect(text, locale).not.toBe(label.en)
      // 法、德、韩的译文里不残留中文（日语用汉字是正常的）
      if (locale !== 'ja') expect(text, locale).not.toMatch(/[\u3400-\u9fff]/)
    }
    // 词典里（六语言的界面词典）也不缺这个键组的译文：抽三条核对存在
    expect(dictionaries.zh['adm.sso.reason.slugLocked']).toBeTruthy()
    expect(dictionaries.en['sec.ssoUnlink']).toBeTruthy()
    expect(dictionaries.ko['login.ssoButton']).toContain('{name}')
  })
})
