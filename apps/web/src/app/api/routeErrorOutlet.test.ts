import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { localizeApiMessage } from '@/i18n/apiMessages'
import { type Locale, PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'
import { OIDC_PROVIDER_UNAVAILABLE_MESSAGE, OIDC_STATE_COOKIE, OidcProtocolError } from '@/lib/security/oidc'

import { GET as callback } from '@/app/api/auth/oidc/callback/route'
import { GET as login } from '@/app/api/auth/oidc/login/route'
import { GET as status } from '@/app/api/auth/oidc/status/route'
import { GET as health } from '@/app/api/health/route'
import { GET as openapi } from '@/app/api/v1/openapi.json/route'
import { GET as v1Health } from '@/app/api/v1/health/route'

// 清单第 145 节：单点登录的登录、状态与回调，两个健康检查，OpenAPI 文档——这六个路由此前不经统一错误出口，
// 出了意外错误回的是框架默认的 500 页面（没有追踪号，也不进接口错误记录），拒绝原因还写死成中文。
// 这里只看「失败从哪里出去」；健康探测本身在 api/health/route.test.ts 里有用例
const state = vi.hoisted(() => ({
  runHealthChecks: vi.fn<() => Promise<unknown>>(),
  buildOpenApiSpec: vi.fn<() => unknown>(),
  getPayloadClient: vi.fn<() => Promise<unknown>>(),
  recordRequestError: vi.fn(async () => 'recorded' as const),
  fetchOidcDiscovery: vi.fn<() => Promise<unknown>>(),
}))
// 健康探测替身：只换掉探测本身，回给没登录的调用方的那一份（publicHealthChecks）用真的
vi.mock('@/lib/health/checks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/health/checks')>()),
  runHealthChecks: state.runHealthChecks,
}))
vi.mock('@/lib/openapi/spec', () => ({ buildOpenApiSpec: state.buildOpenApiSpec }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: state.getPayloadClient }))
vi.mock('@/lib/errors/record', () => ({ recordRequestError: state.recordRequestError }))
// 单点登录的配置照旧读环境变量；个别用例让「读配置」这一步自己抛错
vi.mock('@/lib/security/oidc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/oidc')>()
  return { ...actual, getOidcConfig: vi.fn((env?: Record<string, string | undefined>) => actual.getOidcConfig(env)) }
})
// 发现文档一律走替身：这组用例不连任何真实网络；默认取不到（模拟没有发现文档的提供方），
// 需要的用例自己 mockResolvedValue 一份
vi.mock('@/lib/security/oidcDiscovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/oidcDiscovery')>()),
  fetchOidcDiscovery: state.fetchOidcDiscovery,
}))

const NOT_CONFIGURED = '未配置企业单点登录（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。'
const NOT_ENABLED = '未启用 OIDC 单点登录。'
const MISSING_PARAMS = 'OIDC 回调缺少 code 或 state 参数。'
const BAD_STATE = 'OIDC state 校验失败或已过期，请重新发起登录。'
const UNAVAILABLE = OIDC_PROVIDER_UNAVAILABLE_MESSAGE
const ENGLISH: Record<string, string> = {
  [NOT_CONFIGURED]: 'Enterprise single sign-on (OIDC) is not configured (OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET).',
  [NOT_ENABLED]: 'OIDC single sign-on is not enabled.',
  [MISSING_PARAMS]: 'The OIDC callback is missing the code or state parameter.',
  [BAD_STATE]: 'The OIDC state is invalid or has expired. Start the sign-in again.',
  [UNAVAILABLE]: 'Enterprise single sign-on is temporarily unavailable. Contact an administrator.',
}

// 驱动的原始报错：里面有内网地址与账号，不能回到调用方
const secret = 'connect ECONNREFUSED 10.0.0.5:5432 for user "autobom"'
const plain = (url = 'https://autobom.example/api/anything') => new Request(url)
const inLocale = (locale: Locale, url = 'https://autobom.example/api/anything') =>
  new Request(url, { headers: { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` } })

// 统一出口对意外错误的响应：500、通用文案、追踪号在正文与响应头、原文不回，落库拿到的是同一个请求对象
const expectOutlet = async (response: Response, request: Request, error: unknown) => {
  expect(response.status).toBe(500)
  const body = (await response.json()) as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['code', 'message', 'requestId', 'success'])
  expect(body.code).toBe('internal_error')
  expect(body.requestId).toMatch(/^[0-9A-F]{12}$/)
  expect(response.headers.get('x-request-id')).toBe(body.requestId)
  expect(JSON.stringify(body)).not.toContain('ECONNREFUSED')
  expect(state.recordRequestError).toHaveBeenCalledWith({ requestId: body.requestId, error, request })
}

const OIDC_KEYS = ['OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'] as const
const savedEnv: Partial<Record<(typeof OIDC_KEYS)[number], string | undefined>> = {}

describe('此前不经统一出口的路由都从统一出口出去', () => {
  beforeEach(() => {
    for (const key of OIDC_KEYS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    state.recordRequestError.mockClear()
    // 发现文档默认取不到：模拟没有发现文档的企业提供方；需要的用例自己给一份
    state.fetchOidcDiscovery.mockImplementation(async () => {
      throw new OidcProtocolError('discovery_unavailable', '用例里默认没有发现文档')
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    for (const key of OIDC_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    vi.restoreAllMocks()
  })

  it('两个健康检查：某一项不通是 503、不落库；探测代码自己出了意外才走统一出口', async () => {
    const report = {
      ok: false,
      checks: { database: { ok: true }, redis: { ok: false, reason: 'unreachable', message: 'connect ECONNREFUSED 10.0.0.9:6379' }, objectStorage: { ok: true } },
    }
    // 两个接口都不要登录：回的每一项只有通没通与原因归类，不带驱动的原始报错（清单第 146 节）
    const publicChecks = { database: { ok: true }, redis: { ok: false, reason: 'unreachable' }, objectStorage: { ok: true } }
    for (const handler of [health, v1Health]) {
      state.runHealthChecks.mockResolvedValueOnce(report)
      const degraded = await handler(plain())
      expect(degraded.status).toBe(503)
      const body = (await degraded.json()) as Record<string, unknown>
      expect(body.status).toBe('degraded')
      expect(body.checks).toEqual(publicChecks)
      expect(JSON.stringify(body)).not.toContain('10.0.0.9')
    }
    expect(state.recordRequestError).not.toHaveBeenCalled()

    for (const handler of [health, v1Health]) {
      const request = plain()
      const error = new Error(secret)
      state.runHealthChecks.mockRejectedValueOnce(error)
      await expectOutlet(await handler(request), request, error)
    }
    expect(state.recordRequestError).toHaveBeenCalledTimes(2)
  })

  it('OpenAPI 文档：正常时回规范（可以缓存）；生成规范时出了意外走统一出口', async () => {
    state.buildOpenApiSpec.mockReturnValueOnce({ openapi: '3.1.0', paths: {} })
    const ok = await openapi(plain())
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBe('public, max-age=60')
    expect(await ok.json()).toEqual({ openapi: '3.1.0', paths: {} })

    const request = plain()
    const error = new Error(secret)
    state.buildOpenApiSpec.mockImplementationOnce(() => {
      throw error
    })
    await expectOutlet(await openapi(request), request, error)
  })

  it('单点登录的登录：没配置时 404，文案跟着请求的语言走；配置了照旧跳到身份提供方；出了意外走统一出口', async () => {
    const expected: Array<[Locale, string]> = [
      ['zh', NOT_CONFIGURED],
      ['en', ENGLISH[NOT_CONFIGURED]],
      ['ja', '企業シングルサインオン (OIDC) が設定されていません（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。'],
      ['fr', "L'authentification unique d'entreprise (OIDC) n'est pas configurée (OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET)."],
      ['de', 'Enterprise Single Sign-On (OIDC) ist nicht konfiguriert (OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET).'],
      ['ko', '기업 SSO (OIDC)가 설정되어 있지 않습니다(OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET).'],
    ]
    for (const [locale, message] of expected) {
      const response = await login(inLocale(locale))
      expect(response.status, locale).toBe(404)
      expect(await response.json(), locale).toEqual({ success: false, message })
    }
    // 没带语言 cookie 的请求按中文
    expect(await (await login(plain())).json()).toEqual({ success: false, message: NOT_CONFIGURED })

    process.env.OIDC_ISSUER_URL = 'https://idp.example.com'
    process.env.OIDC_CLIENT_ID = 'client-1'
    process.env.OIDC_CLIENT_SECRET = 'secret-1'
    state.getPayloadClient.mockResolvedValue({ secret: 'unit-test-secret' })

    // 2026-12-19 起发起登录前要解析端点与 JWKS：发现文档取不到、显式的也没配齐时不再跳转，
    // 回 503「企业登录暂时不可用」（fail closed；六种语言）
    for (const locale of ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const) {
      const blocked = await login(inLocale(locale))
      expect(blocked.status, locale).toBe(503)
      const blockedBody = (await blocked.json()) as Record<string, unknown>
      expect(blockedBody.message, locale).toBe(locale === 'zh' ? UNAVAILABLE : localizeApiMessage(UNAVAILABLE, locale).text)
      expect(blockedBody.code).toBe('oidc_unavailable')
      expect(String(blockedBody.requestId)).toMatch(/^[0-9A-F]{12}$/)
    }

    // 发现文档给得出端点与 JWKS：照旧跳到身份提供方；state Cookie 的 Path 限定到 OIDC 路由
    state.fetchOidcDiscovery.mockResolvedValueOnce({
      issuer: 'https://idp.example.com',
      authorization_endpoint: 'https://idp.example.com/authorize',
      token_endpoint: 'https://idp.example.com/oauth/token',
      jwks_uri: 'https://idp.example.com/jwks.json',
    })
    const redirect = await login(plain('https://autobom.example/api/auth/oidc/login?next=/projects'))
    expect(redirect.status).toBe(307)
    expect(redirect.headers.get('location')).toMatch(/^https:\/\/idp\.example\.com\/authorize\?/)
    expect(redirect.headers.get('set-cookie')).toMatch(new RegExp(`^${OIDC_STATE_COOKIE}=`))
    expect(redirect.headers.get('set-cookie')).toContain('Path=/api/auth/oidc')
    expect(redirect.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Lax')

    const request = plain()
    const error = new Error(secret)
    state.getPayloadClient.mockRejectedValueOnce(error)
    await expectOutlet(await login(request), request, error)
  })

  it('单点登录的状态：只暴露是否启用、配置是否齐备（ready 与原因类别）、显示名称与登录地址；读配置时出了意外走统一出口', async () => {
    expect(await (await status(plain())).json()).toEqual({
      success: true,
      enabled: false,
      ready: false,
      readyReason: 'not_configured',
      providerName: '',
      loginUrl: null,
    })

    process.env.OIDC_ISSUER_URL = 'https://idp.example.com'
    process.env.OIDC_CLIENT_ID = 'client-1'
    process.env.OIDC_CLIENT_SECRET = 'do-not-leak-this'
    process.env.OIDC_PROVIDER_NAME = 'Contoso ID'
    // 没配 OIDC_JWKS_URI 且发现文档取不到：ready=false、原因类别 keys_unavailable（不回任何地址）
    const keysMissing = await status(plain())
    expect(await keysMissing.json()).toEqual({
      success: true,
      enabled: true,
      ready: false,
      readyReason: 'keys_unavailable',
      providerName: 'Contoso ID',
      loginUrl: '/api/auth/oidc/login',
    })

    // 发现文档给得出 jwks_uri：ready=true
    state.fetchOidcDiscovery.mockResolvedValueOnce({
      issuer: 'https://idp.example.com',
      authorization_endpoint: 'https://idp.example.com/authorize',
      token_endpoint: 'https://idp.example.com/oauth/token',
      jwks_uri: 'https://idp.example.com/jwks.json',
    })
    const enabled = await status(plain())
    expect(await enabled.json()).toEqual({
      success: true,
      enabled: true,
      ready: true,
      providerName: 'Contoso ID',
      loginUrl: '/api/auth/oidc/login',
    })

    const { getOidcConfig } = await import('@/lib/security/oidc')
    const request = plain()
    const error = new Error(secret)
    vi.mocked(getOidcConfig).mockImplementationOnce(() => {
      throw error
    })
    await expectOutlet(await status(request), request, error)
  })

  it('单点登录的回调：三句拒绝原因跟着请求的语言走；出了意外走统一出口', async () => {
    const cases: Array<[string, string, string]> = [
      ['?code=&state=', NOT_ENABLED, '404'],
      ['?code=c&state=', MISSING_PARAMS, '400'],
      ['?code=c&state=s', BAD_STATE, '400'],
    ]
    for (const [query, zh, status_code] of cases) {
      for (const locale of ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const) {
        // 第一句只在没配置时回；后两句要先配好单点登录
        if (zh !== NOT_ENABLED) {
          process.env.OIDC_ISSUER_URL = 'https://idp.example.com'
          process.env.OIDC_CLIENT_ID = 'client-1'
          process.env.OIDC_CLIENT_SECRET = 'secret-1'
        }
        state.getPayloadClient.mockResolvedValue({ secret: 'unit-test-secret' })
        const response = await callback(inLocale(locale, `https://autobom.example/api/auth/oidc/callback${query}`))
        expect(response.status, `${zh} ${locale}`).toBe(Number(status_code))
        const expected = locale === 'zh' ? zh : localizeApiMessage(zh, locale).text
        expect(locale === 'zh' || localizeApiMessage(zh, locale).localized, `${locale} ${zh}`).toBe(true)
        expect(await response.json(), `${locale} ${zh}`).toEqual({ success: false, message: expected })
        if (locale === 'en') expect(expected, `${locale} ${zh}`).toBe(ENGLISH[zh])
        // state Cookie 用过即清：配置好之后的拒绝响应都带上删 Cookie 的头（Path 与设置时一致）
        if (zh !== NOT_ENABLED) {
          const cookie = response.headers.get('set-cookie')
          expect(cookie, `${zh} ${locale}`).toContain(`${OIDC_STATE_COOKIE}=; Path=/api/auth/oidc`)
          expect(cookie, `${zh} ${locale}`).toContain('Max-Age=0')
        }
      }
    }
    expect(state.recordRequestError).not.toHaveBeenCalled()

    process.env.OIDC_ISSUER_URL = 'https://idp.example.com'
    process.env.OIDC_CLIENT_ID = 'client-1'
    process.env.OIDC_CLIENT_SECRET = 'secret-1'
    const request = plain('https://autobom.example/api/auth/oidc/callback?code=c&state=s')
    const error = new Error(secret)
    state.getPayloadClient.mockRejectedValueOnce(error)
    await expectOutlet(await callback(request), request, error)
  })
})
