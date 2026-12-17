import { describe, expect, it } from 'vitest'

import {
  buildOidcAuthorizeUrl,
  createPkcePair,
  getOidcConfig,
  parseAndValidateIdTokenClaims,
  signOidcState,
  verifyOidcState,
} from '@/lib/security/oidc'
import {
  buildOtpAuthUri,
  consumeBackupCodeHash,
  decryptTotpSecret,
  encryptTotpSecret,
  generateBackupCodes,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from '@/lib/security/totp'

describe('N8-03 单元测试：TOTP 2FA 与 OIDC/SSO 安全原语', () => {
  it('TOTP：生成密钥、RFC 6238 6 位口令、±1 时间片容错、AES-256-GCM 加解密与一次性备用码', () => {
    const secret = generateTotpSecret()
    expect(secret.length).toBeGreaterThanOrEqual(26)

    const fixedMs = 1_700_000_000_000
    const codeNow = generateTotpCode(secret, fixedMs)
    const codePrev = generateTotpCode(secret, fixedMs - 30_000)
    const codeFar = generateTotpCode(secret, fixedMs - 180_000)

    expect(codeNow).toMatch(/^\d{6}$/)
    expect(verifyTotpCode(secret, codeNow, { timestampMs: fixedMs })).toBe(true)
    expect(verifyTotpCode(secret, codePrev, { timestampMs: fixedMs, window: 1 })).toBe(true)
    expect(verifyTotpCode(secret, codeFar, { timestampMs: fixedMs, window: 1 })).toBe(false)

    const uri = buildOtpAuthUri({ issuer: 'AutoBOM', account: 'alice@autobom.test', secret })
    expect(uri).toContain('otpauth://totp/')
    expect(uri).toContain(`secret=${secret}`)

    // AES-256-GCM 加解密与防篡改
    const enc = encryptTotpSecret(secret, 'unit-test-secret-key')
    expect(enc).not.toContain(secret)
    expect(decryptTotpSecret(enc, 'unit-test-secret-key')).toBe(secret)
    expect(() => decryptTotpSecret(enc, 'wrong-secret')).toThrow()

    // 备用恢复码一次性消费
    const { plainCodes, hashes } = generateBackupCodes(4)
    expect(plainCodes).toHaveLength(4)
    const first = consumeBackupCodeHash(hashes, plainCodes[0]!)
    expect(first.matched).toBe(true)
    expect(first.remaining).toHaveLength(3)
    const second = consumeBackupCodeHash(first.remaining, plainCodes[0]!)
    expect(second.matched).toBe(false)
  })

  it('OIDC：PKCE S256、签名 state 防篡改/过期与 ID Token 声明校验', () => {
    const cfg = getOidcConfig({
      OIDC_ISSUER_URL: 'https://sso.example.com',
      OIDC_CLIENT_ID: 'autobom-web',
      OIDC_CLIENT_SECRET: 'super-secret',
      PAYLOAD_SERVER_URL: 'https://bom.example.com',
    })
    expect(cfg.enabled).toBe(true)
    expect(cfg.redirectUri).toBe('https://bom.example.com/api/auth/oidc/callback')

    const pkce = createPkcePair()
    const authUrl = buildOidcAuthorizeUrl(cfg, { state: 'st1', nonce: 'nc1', codeChallenge: pkce.codeChallenge })
    expect(authUrl).toContain('code_challenge_method=S256')
    expect(authUrl).toContain('state=st1')

    const nowSec = Math.floor(Date.now() / 1000)
    const signed = signOidcState({ state: 'st1', nonce: 'nc1', codeVerifier: pkce.codeVerifier, nextPath: '/dashboard', exp: nowSec + 300 }, 'app-secret')
    expect(verifyOidcState(signed, 'app-secret', nowSec)?.state).toBe('st1')
    expect(verifyOidcState(signed, 'wrong-secret', nowSec)).toBeNull()
    expect(verifyOidcState(signed, 'app-secret', nowSec + 600)).toBeNull()

    // 构造模拟 JWT ID Token 载荷核对声明验证
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
    const body = Buffer.from(
      JSON.stringify({ iss: 'https://sso.example.com', aud: 'autobom-web', sub: 'u-42', email: 'SSO@Example.com', nonce: 'nc1', exp: nowSec + 300 }),
    ).toString('base64url')
    const idToken = `${header}.${body}.sig`

    const claims = parseAndValidateIdTokenClaims(idToken, { issuerUrl: cfg.issuerUrl, clientId: cfg.clientId, nonce: 'nc1', nowSec })
    expect(claims).toMatchObject({ sub: 'u-42', email: 'sso@example.com', subjectKey: 'https://sso.example.com|u-42' })

    expect(() =>
      parseAndValidateIdTokenClaims(idToken, { issuerUrl: cfg.issuerUrl, clientId: cfg.clientId, nonce: 'bad-nonce', nowSec }),
    ).toThrow()
    expect(() =>
      parseAndValidateIdTokenClaims(idToken, { issuerUrl: cfg.issuerUrl, clientId: cfg.clientId, nonce: 'nc1', nowSec: nowSec + 600 }),
    ).toThrow()
  })
})
