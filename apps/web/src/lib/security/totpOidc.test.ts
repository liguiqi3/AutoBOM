import { describe, expect, it } from 'vitest'

import {
  buildOidcAuthorizeUrl,
  clearOidcStateCookieHeader,
  clearOidcConsumedStates,
  consumeOidcState,
  createPkcePair,
  getOidcConfig,
  oidcStateCookieHeader,
  resolveAllowedIdTokenAlgs,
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

  it('OIDC：PKCE S256、签名 state 防篡改/过期、state 用过即清与配置解析', () => {
    const cfg = getOidcConfig({
      OIDC_ISSUER_URL: 'https://sso.example.com',
      OIDC_CLIENT_ID: 'autobom-web',
      OIDC_CLIENT_SECRET: 'super-secret',
      PAYLOAD_SERVER_URL: 'https://bom.example.com',
    })
    expect(cfg.enabled).toBe(true)
    expect(cfg.redirectUri).toBe('https://bom.example.com/api/auth/oidc/callback')
    // 2026-12-19 起的默认配置：验签算法允许清单、令牌端点用 Basic、邮箱归属按最严处理
    expect(cfg.idTokenAlgs).toEqual(['RS256', 'PS256', 'ES256'])
    expect(cfg.tokenAuthMethod).toBe('basic')
    expect(cfg.trustEmail).toBe(false)
    expect(cfg.allowUnverifiedEmailProvision).toBe(false)
    expect(cfg.jwksUri).toBe('')

    // OIDC_ID_TOKEN_ALGS 只能缩小不能放开：HS256 与 none 永远进不了清单
    expect(resolveAllowedIdTokenAlgs('ES256,HS256')).toEqual(['ES256'])
    expect(resolveAllowedIdTokenAlgs('none')).toEqual([])
    expect(resolveAllowedIdTokenAlgs('rs256, ps256')).toEqual(['RS256', 'PS256'])

    const pkce = createPkcePair()
    const authUrl = buildOidcAuthorizeUrl(cfg, { state: 'st1', nonce: 'nc1', codeChallenge: pkce.codeChallenge })
    expect(authUrl).toContain('code_challenge_method=S256')
    expect(authUrl).toContain('state=st1')

    const nowSec = Math.floor(Date.now() / 1000)
    const signed = signOidcState({ state: 'st1', nonce: 'nc1', codeVerifier: pkce.codeVerifier, nextPath: '/dashboard', exp: nowSec + 300 }, 'app-secret')
    expect(verifyOidcState(signed, 'app-secret', nowSec)?.state).toBe('st1')
    expect(verifyOidcState(signed, 'wrong-secret', nowSec)).toBeNull()
    expect(verifyOidcState(signed, 'app-secret', nowSec + 600)).toBeNull()

    // state 用过即清：Cookie 之外进程内再记一层，同一个签名 state 第二次消费要被拒（重放）
    clearOidcConsumedStates()
    expect(consumeOidcState(signed)).toBe(true)
    expect(consumeOidcState(signed)).toBe(false)
    clearOidcConsumedStates()

    // state Cookie 的属性与 payload-token 同一套：HttpOnly、SameSite=Lax、生产加 Secure、Path 限定到 OIDC 路由
    expect(oidcStateCookieHeader('v1', false)).toContain('HttpOnly; SameSite=Lax')
    expect(oidcStateCookieHeader('v1', false)).toContain(`Path=/api/auth/oidc`)
    expect(oidcStateCookieHeader('v1', true)).toContain('; Secure')
    expect(clearOidcStateCookieHeader(true)).toContain('Max-Age=0')
    expect(clearOidcStateCookieHeader(true)).toContain(`Path=/api/auth/oidc`)
  })
})
