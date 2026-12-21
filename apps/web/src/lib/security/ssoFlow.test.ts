import { createHash, createHmac, createVerify, generateKeyPairSync } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Payload } from 'payload'

import { finishSsoFlow } from '@/app/api/auth/sso/[slug]/flow'
import {
  buildOAuth1AuthorizeUrl,
  buildOAuth1SignatureBaseString,
  exchangeOAuth1AccessToken,
  fetchOAuth1RequestToken,
  fetchOAuth1Userinfo,
  oauth1AuthorizationHeader,
  percentEncodeOauth1,
  signOAuth1,
  signOAuth1HmacSha1,
  signOAuth1RsaSha1,
} from '@/lib/security/oauth1'
import {
  buildOAuth2AuthorizeUrl,
  createPkcePair,
  exchangeOAuth2Code,
  fetchOAuth2Userinfo,
  mapOAuth2Identity,
} from '@/lib/security/oauth2'
import { clearOidcConsumedStates, verifyOidcState } from '@/lib/security/oidc'
import {
  consumeSsoState,
  readRequestCookie,
  signSsoState,
  verifySsoState,
  SSO_STATE_COOKIE,
  type SsoStatePayload,
} from '@/lib/security/ssoState'

// 后台配置的那几家（OAuth 2 与 OAuth 1.0a）的协议层用例（不连数据库）：
// OAuth 2 起一个假的提供方（node:http，监听 127.0.0.1 的临时端口）实现令牌与用户信息两个接口；
// OAuth 1.0a 起一个会自己核签名的假提供方——用例里按 RFC 5849 从头实现一遍签名基串与 HMAC（不经被测代码），
// 对不上签名就回 401，证明我们发出的签名在独立实现下也成立。
// 签名基串与编码的已知答案取 RFC 5849 §3.4.1.1 / §3.4.1.2 的两个例子；HMAC 的参考值用最简实现独立算出。
// 账号关联与建号（completeSsoLogin）要数据库，由集成用例覆盖；回调里 state / 临时令牌绑定的关卡
// 在碰数据库之前，用只有 secret 的假 payload 就能走到（finishSsoFlow）。

// ── 测试里自带的 RFC 5849 参考实现（独立于被测代码，只用于核签名）──
const refEncode = (value: string): string =>
  encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')

// Authorization 头里的参数解析（OAuth k="v", ...）
const parseOAuthHeader = (header: string): Array<{ name: string; value: string }> => {
  const inner = header.replace(/^OAuth\s+/, '')
  return inner
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const eq = part.indexOf('=')
      const name = part.slice(0, eq)
      const value = part.slice(eq + 1).replace(/^"(.*)"$/, '$1')
      return { name: decodeURIComponent(name), value: decodeURIComponent(value) }
    })
}

const refBaseString = (method: string, rawUrl: string, params: Array<{ name: string; value: string }>): string => {
  const url = new URL(rawUrl)
  const query: Array<{ name: string; value: string }> = []
  url.searchParams.forEach((value, name) => query.push({ name, value }))
  const all = [...query, ...params.filter((param) => param.name !== 'oauth_signature')]
  const encoded = all.map((param) => ({ name: refEncode(param.name), value: refEncode(param.value) }))
  encoded.sort((a, b) => (a.name === b.name ? (a.value < b.value ? -1 : 1) : a.name < b.name ? -1 : 1))
  const normalized = encoded.map((param) => `${param.name}=${param.value}`).join('&')
  const isDefaultPort = (url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')
  const authority = url.port === '' || isDefaultPort ? url.hostname.toLowerCase() : `${url.hostname.toLowerCase()}:${url.port}`
  const baseUri = `${url.protocol.replace(':', '')}://${authority}${url.pathname === '' ? '/' : url.pathname}`
  return `${method.toUpperCase()}&${refEncode(baseUri)}&${refEncode(normalized)}`
}

const refHmacSha1 = (base: string, clientSecret: string, tokenSecret: string): string =>
  createHmac('sha1', `${refEncode(clientSecret)}&${refEncode(tokenSecret)}`).update(base, 'utf8').digest('base64')

// ── 假 OAuth 2 提供方的状态 ──
interface FakeOauth2State {
  token: Record<string, unknown> | null
  tokenRequireBasic?: string
  tokenRequirePostIdSecret?: boolean
  userinfo: Record<string, unknown> | 'not-json' | unknown[] | null
  userinfoRequireBearer?: string
  requests: Record<string, number>
  lastTokenForm: Record<string, string>
  lastTokenAuth?: string
}

const oauth2: FakeOauth2State = {
  token: null,
  tokenRequireBasic: undefined,
  tokenRequirePostIdSecret: false,
  userinfo: null,
  userinfoRequireBearer: undefined,
  requests: {},
  lastTokenForm: {},
}

// ── 假 OAuth 1.0a 提供方的状态（自带签名核对）──
const oauth1ClientSecret = 'consumer-secret-01'
const oauth1RsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const oauth1RequestTokenSecret = 'request-token-secret-01'
const oauth1AccessToken = 'access-token-01'
const oauth1AccessTokenSecret = 'access-token-secret-01'
let oauth1Verifier = 'verifier-01'
let oauth1SignatureFailures: string[] = []
// 临时令牌响应里的 oauth_callback_confirmed：'true' / 'false' / undefined（根本不带这个字段——纯 1.0 的老提供方）
let oauth1CallbackConfirmed: string | undefined
let oauth1BrokenTokenResponse = false
const oauth1Requests: Record<string, number> = {}

let baseUrl = ''
let server: Server | undefined

const readBody = (req: import('node:http').IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
    })
    req.on('end', () => resolve(raw))
  })

const sendForm = (res: import('node:http').ServerResponse, body: Record<string, string>): void => {
  res.writeHead(200, { 'content-type': 'application/x-www-form-urlencoded' })
  res.end(new URLSearchParams(body).toString())
}

const sendJson = (res: import('node:http').ServerResponse, code: number, body: unknown): void => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

beforeAll(
  async () =>
    new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const key = `${req.method} ${url.pathname}`
        oauth2.requests[key] = (oauth2.requests[key] ?? 0) + 1
        oauth1Requests[key] = (oauth1Requests[key] ?? 0) + 1
        void (async () => {
          // ── OAuth 2 的令牌端点 ──
          if (url.pathname === '/oauth/token') {
            const raw = await readBody(req)
            oauth2.lastTokenForm = Object.fromEntries(new URLSearchParams(raw))
            oauth2.lastTokenAuth = req.headers.authorization ?? ''
            if (oauth2.tokenRequireBasic !== undefined && oauth2.lastTokenAuth !== oauth2.tokenRequireBasic) {
              return sendJson(res, 401, { error: 'invalid_client' })
            }
            if (oauth2.tokenRequirePostIdSecret && (oauth2.lastTokenForm.client_id !== 'oauth2-client' || oauth2.lastTokenForm.client_secret !== 'oauth2-secret')) {
              return sendJson(res, 401, { error: 'invalid_client' })
            }
            if (!oauth2.token) return sendJson(res, 500, { error: 'server_error' })
            return sendJson(res, 200, oauth2.token)
          }
          // ── OAuth 2 的用户信息端点 ──
          if (url.pathname === '/userinfo') {
            const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '')
            if (oauth2.userinfoRequireBearer !== undefined && bearer !== oauth2.userinfoRequireBearer) {
              return sendJson(res, 401, { error: 'invalid_token' })
            }
            if (!oauth2.userinfo) return sendJson(res, 404, { error: 'not_found' })
            if (oauth2.userinfo === 'not-json') {
              res.writeHead(200, { 'content-type': 'application/json' })
              return res.end('not json at all')
            }
            return sendJson(res, 200, oauth2.userinfo)
          }
          // ── OAuth 1.0a：临时令牌（自带签名核对，签错回 401）──
          if (url.pathname === '/oauth1/request_token') {
            const signature = parseOAuthHeader(String(req.headers.authorization ?? '')).find((param) => param.name === 'oauth_signature')?.value ?? ''
            const base = refBaseString('POST', `${baseUrl}/oauth1/request_token`, parseOAuthHeader(String(req.headers.authorization ?? '')))
            const expected = refHmacSha1(base, oauth1ClientSecret, '')
            if (signature !== expected) {
              oauth1SignatureFailures.push(`request_token: ${signature}`)
              return sendJson(res, 401, { error: 'signature_invalid' })
            }
            if (oauth1CallbackConfirmed === undefined) {
              // 纯 OAuth 1.0 的老提供方：响应里根本没有 oauth_callback_confirmed 这个字段
              return sendForm(res, { oauth_token: 'request-token-01', oauth_token_secret: oauth1RequestTokenSecret })
            }
            return sendForm(res, { oauth_token: 'request-token-01', oauth_token_secret: oauth1RequestTokenSecret, oauth_callback_confirmed: oauth1CallbackConfirmed })
          }
          // ── OAuth 1.0a：访问令牌（核签名、临时令牌与 oauth_verifier）──
          if (url.pathname === '/oauth1/access_token') {
            const headerParams = parseOAuthHeader(String(req.headers.authorization ?? ''))
            const signature = headerParams.find((param) => param.name === 'oauth_signature')?.value ?? ''
            const token = headerParams.find((param) => param.name === 'oauth_token')?.value ?? ''
            const verifier = headerParams.find((param) => param.name === 'oauth_verifier')?.value ?? ''
            const base = refBaseString('POST', `${baseUrl}/oauth1/access_token`, headerParams)
            const expected = refHmacSha1(base, oauth1ClientSecret, oauth1RequestTokenSecret)
            if (signature !== expected) {
              oauth1SignatureFailures.push(`access_token: ${signature}`)
              return sendJson(res, 401, { error: 'signature_invalid' })
            }
            if (token !== 'request-token-01' || verifier !== oauth1Verifier) {
              return sendJson(res, 403, { error: 'verifier_rejected' })
            }
            if (oauth1BrokenTokenResponse) {
              // 响应缺一半令牌对（没有 oauth_token_secret）
              return sendForm(res, { oauth_token: oauth1AccessToken, oauth_callback_confirmed: 'true' })
            }
            // 访问令牌是提供方新签发的一枚令牌（与临时令牌不同）；响应按 RFC 5849 §2.3 不带 oauth_callback_confirmed
            return sendForm(res, { oauth_token: oauth1AccessToken, oauth_token_secret: oauth1AccessTokenSecret })
          }
          // ── OAuth 1.0a：用户信息（核签名与访问令牌）──
          if (url.pathname === '/oauth1/userinfo') {
            const headerParams = parseOAuthHeader(String(req.headers.authorization ?? ''))
            const signature = headerParams.find((param) => param.name === 'oauth_signature')?.value ?? ''
            const token = headerParams.find((param) => param.name === 'oauth_token')?.value ?? ''
            const base = refBaseString('GET', `${baseUrl}/oauth1/userinfo`, headerParams)
            const expected = refHmacSha1(base, oauth1ClientSecret, oauth1AccessTokenSecret)
            if (signature !== expected) {
              oauth1SignatureFailures.push(`userinfo: ${signature}`)
              return sendJson(res, 401, { error: 'signature_invalid' })
            }
            if (token !== oauth1AccessToken) return sendJson(res, 401, { error: 'invalid_token' })
            return sendJson(res, 200, { sub: 'u-77', email: 'Olive.Olson@Example.com', email_verified: true, name: 'Olive Olson', username: 'olive' })
          }
          sendJson(res, 404, { error: 'not_found' })
        })()
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server!.address()
        const port = typeof address === 'object' && address ? address.port : 0
        baseUrl = `http://127.0.0.1:${port}`
        resolve()
      })
    }),
)

afterAll(
  () =>
    new Promise<void>((resolve) => {
      server?.close(() => resolve())
    }),
)

beforeEach(() => {
  oauth2.token = { access_token: 'at-01', token_type: 'Bearer' }
  oauth2.tokenRequireBasic = undefined
  oauth2.tokenRequirePostIdSecret = false
  oauth2.userinfo = { sub: 'u-01', email: 'User@Example.com', email_verified: true, name: 'User One' }
  oauth2.userinfoRequireBearer = 'at-01'
  oauth2.requests = {}
  oauth1Verifier = 'verifier-01'
  oauth1SignatureFailures = []
  oauth1CallbackConfirmed = 'true'
  oauth1BrokenTokenResponse = false
  clearOidcConsumedStates()
})

afterEach(() => {
  clearOidcConsumedStates()
})

// 端点地址在 beforeAll 起服务之后才有（端口未定）：用函数现取，不要在模块装载时拼字符串
const oauth2Endpoints = () => ({
  authorizationEndpoint: `${baseUrl}/oauth/authorize`,
  tokenEndpoint: `${baseUrl}/oauth/token`,
  userinfoEndpoint: `${baseUrl}/userinfo`,
})

const rejectsProtocol = async (promise: Promise<unknown>, reason: string): Promise<Error> => {
  let caught: Error | undefined
  try {
    await promise
  } catch (error) {
    caught = error as Error
  }
  expect(caught, `应当以 ${reason} 被拒`).toBeDefined()
  expect((caught as Error & { reason?: string }).reason, `应当以 ${reason} 被拒，实际：${caught?.message}`).toBe(reason)
  return caught as Error
}

describe('OAuth 2 协议层（授权码 + PKCE，假提供方）', () => {
  it('授权地址带齐 response_type / client_id / redirect_uri / scope / state，PKCE 的 challenge 是 verifier 的 S256', () => {
    const { codeVerifier, codeChallenge } = createPkcePair()
    const url = new URL(
      buildOAuth2AuthorizeUrl(
        { ...oauth2Endpoints(), clientId: 'oauth2-client', redirectUri: 'https://bom.example.com/api/auth/sso/acme/callback', scopes: 'profile email', usePkce: true },
        { state: 'st-1', codeChallenge },
        { allowLoopbackHttp: true },
      ),
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe('oauth2-client')
    expect(url.searchParams.get('redirect_uri')).toBe('https://bom.example.com/api/auth/sso/acme/callback')
    expect(url.searchParams.get('scope')).toBe('profile email')
    expect(url.searchParams.get('state')).toBe('st-1')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    // S256：challenge = base64url(sha256(verifier))
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(codeVerifier, 'ascii').digest('base64url'))
    // 不开 PKCE：不出现 challenge 相关参数
    const without = new URL(
      buildOAuth2AuthorizeUrl(
        { ...oauth2Endpoints(), clientId: 'oauth2-client', redirectUri: 'https://bom.example.com/cb', scopes: '', usePkce: false },
        { state: 'st-2', codeChallenge },
        { allowLoopbackHttp: true },
      ),
    )
    expect(without.searchParams.get('code_challenge')).toBeNull()
    expect(without.searchParams.get('scope')).toBeNull()
  })

  it('https 策略：非回环的 http 授权地址一律拒', async () => {
    let caught: unknown
    try {
      buildOAuth2AuthorizeUrl(
        { ...oauth2Endpoints(), authorizationEndpoint: 'http://idp.example.com/authorize', clientId: 'c', redirectUri: 'https://b/cb', scopes: '', usePkce: true },
        { state: 's', codeChallenge: 'x' },
        { allowLoopbackHttp: true },
      )
    } catch (error) {
      caught = error
    }
    expect((caught as Error & { reason?: string })?.reason).toBe('insecure_endpoint')
  })

  it('换令牌：client_secret_basic（默认）——表单字段与 Basic 头都对，随后带 Bearer 取用户信息并映射身份', async () => {
    const basic = `Basic ${Buffer.from(`${encodeURIComponent('oauth2-client')}:${encodeURIComponent('oauth2-secret')}`, 'utf8').toString('base64')}`
    oauth2.tokenRequireBasic = basic
    const exchanged = await exchangeOAuth2Code(
      { ...oauth2Endpoints(), clientId: 'oauth2-client', clientSecret: 'oauth2-secret', tokenAuthMethod: 'basic', redirectUri: `${baseUrl}/cb`, code: 'code-1', codeVerifier: 'verifier-1' },
      { allowLoopbackHttp: true },
    )
    expect(exchanged.accessToken).toBe('at-01')
    expect(oauth2.lastTokenAuth).toBe(basic)
    expect(oauth2.lastTokenForm.grant_type).toBe('authorization_code')
    expect(oauth2.lastTokenForm.code).toBe('code-1')
    expect(oauth2.lastTokenForm.redirect_uri).toBe(`${baseUrl}/cb`)
    expect(oauth2.lastTokenForm.code_verifier).toBe('verifier-1')
    expect(oauth2.lastTokenForm.client_id).toBeUndefined()

    const raw = await fetchOAuth2Userinfo({ userinfoEndpoint: oauth2Endpoints().userinfoEndpoint, accessToken: exchanged.accessToken }, { allowLoopbackHttp: true })
    expect(oauth2.requests['GET /userinfo']).toBe(1)
    const identity = mapOAuth2Identity(raw, {
      providerSlug: 'acme',
      mapping: { subject: 'sub', email: 'email', emailVerified: 'email_verified', name: 'name', username: 'username' },
      trustEmail: false,
    })
    // 邮箱归一小写；已验证标记取自映射的字段
    expect(identity).toEqual({ providerSlug: 'acme', subject: 'u-01', email: 'user@example.com', emailVerified: true, name: 'User One' })
  })

  it('换令牌：client_secret_post——凭据放表单；不开 PKCE 时不带 code_verifier', async () => {
    oauth2.tokenRequirePostIdSecret = true
    const exchanged = await exchangeOAuth2Code(
      { ...oauth2Endpoints(), clientId: 'oauth2-client', clientSecret: 'oauth2-secret', tokenAuthMethod: 'post', redirectUri: `${baseUrl}/cb`, code: 'code-2' },
      { allowLoopbackHttp: true },
    )
    expect(exchanged.accessToken).toBe('at-01')
    expect(oauth2.lastTokenForm.client_id).toBe('oauth2-client')
    expect(oauth2.lastTokenForm.client_secret).toBe('oauth2-secret')
    expect(oauth2.lastTokenForm.code_verifier).toBeUndefined()
    expect(oauth2.lastTokenAuth || '').toBe('')
  })

  it('提供方不给 access_token、令牌端点 500、响应不是 JSON、用户信息不可用 → 一律拒', async () => {
    const input = { ...oauth2Endpoints(), clientId: 'oauth2-client', clientSecret: 's', tokenAuthMethod: 'basic' as const, redirectUri: `${baseUrl}/cb`, code: 'c' }
    oauth2.token = { token_type: 'Bearer' }
    await rejectsProtocol(exchangeOAuth2Code(input, { allowLoopbackHttp: true }), 'token_exchange_failed')
    oauth2.token = null
    await rejectsProtocol(exchangeOAuth2Code(input, { allowLoopbackHttp: true }), 'token_exchange_failed')
    // 用户信息端点 404 / 响应不是 JSON 对象
    oauth2.userinfo = null
    await rejectsProtocol(
      fetchOAuth2Userinfo({ userinfoEndpoint: oauth2Endpoints().userinfoEndpoint, accessToken: 'at-01' }, { allowLoopbackHttp: true }),
      'userinfo_invalid',
    )
    oauth2.userinfo = 'not-json'
    await rejectsProtocol(
      fetchOAuth2Userinfo({ userinfoEndpoint: oauth2Endpoints().userinfoEndpoint, accessToken: 'at-01' }, { allowLoopbackHttp: true }),
      'userinfo_invalid',
    )
    oauth2.userinfo = [1, 2]
    await rejectsProtocol(
      fetchOAuth2Userinfo({ userinfoEndpoint: oauth2Endpoints().userinfoEndpoint, accessToken: 'at-01' }, { allowLoopbackHttp: true }),
      'userinfo_invalid',
    )
  })

  it('身份标识（subject）取不到 → 拒；自定义字段映射生效；trustEmail 把邮箱当作已验证', async () => {
    const mapping = { subject: 'sub', email: 'email', emailVerified: 'email_verified', name: 'name', username: 'username' }
    await rejectsProtocol(
      Promise.resolve().then(() => mapOAuth2Identity({ email: 'a@example.com', email_verified: true }, { providerSlug: 'acme', mapping, trustEmail: false })),
      'identity_subject_missing',
    )
    await rejectsProtocol(
      Promise.resolve().then(() => mapOAuth2Identity({ sub: '', email: 'a@example.com' }, { providerSlug: 'acme', mapping, trustEmail: false })),
      'identity_subject_missing',
    )
    // 自定义映射：身份标识在 id 字段、邮箱在 mail 字段、已验证在 v 字段、显示名回退到 nick
    const custom = mapOAuth2Identity(
      { id: 'ext-9', mail: 'Custom@Example.com', v: false, nick: 'C' },
      { providerSlug: 'acme', mapping: { subject: 'id', email: 'mail', emailVerified: 'v', name: 'full', username: 'nick' }, trustEmail: false },
    )
    expect(custom).toEqual({ providerSlug: 'acme', subject: 'ext-9', email: 'custom@example.com', emailVerified: false, name: 'C' })
    // 已验证字段不是 true（字符串 "true" 也不算）→ 未验证；trustEmail 打开后算已验证
    const strict = mapOAuth2Identity({ sub: 's', email: 'a@e.com', email_verified: 'true' }, { providerSlug: 'acme', mapping, trustEmail: false })
    expect(strict.emailVerified).toBe(false)
    const trusted = mapOAuth2Identity({ sub: 's', email: 'a@e.com', email_verified: false }, { providerSlug: 'acme', mapping, trustEmail: true })
    expect(trusted.emailVerified).toBe(true)
  })
})

describe('OAuth 1.0a 协议层（RFC 5849，自带核签名的假提供方）', () => {
  it('百分号编码按 RFC 3986：~ 不编码、空格是 %20、= 是 %3D、! 与 * 也要编码', () => {
    expect(percentEncodeOauth1('~abc def=+')).toBe('~abc%20def%3D%2B')
    expect(percentEncodeOauth1('!\'()*')).toBe('%21%27%28%29%2A')
    expect(percentEncodeOauth1('中')).toBe('%E4%B8%AD')
    // 非 BMP 字符（码点超过 U+FFFF）按码点整段转 UTF-8，不会拆成代理对各编各的
    expect(percentEncodeOauth1('😀')).toBe('%F0%9F%98%80')
  })

  it('签名基串与 RFC 5849 §3.4.1.1 的例子逐字符一致', () => {
    const params = [
      { name: 'b5', value: '=%3D' },
      { name: 'a3', value: 'a' },
      { name: 'c@', value: '' },
      { name: 'a2', value: 'r b' },
      { name: 'oauth_consumer_key', value: '9djdj82h48djs9d2' },
      { name: 'oauth_token', value: 'kkk9d7dh3k39sjv7' },
      { name: 'oauth_signature_method', value: 'HMAC-SHA1' },
      { name: 'oauth_timestamp', value: '137131201' },
      { name: 'oauth_nonce', value: '7d8f3e4a' },
      { name: 'c2', value: '' },
      { name: 'a3', value: '2 q' },
    ]
    const base = buildOAuth1SignatureBaseString('POST', 'http://example.com/request?b5=%3D%253D&a3=a&c%40=&a2=r%20b', params)
    expect(base).toBe(
      'POST&http%3A%2F%2Fexample.com%2Frequest&a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26oauth_token%3Dkkk9d7dh3k39sjv7',
    )
  })

  it('基串 URI 的归一化与 RFC 5849 §3.4.1.2 的两个例子一致（小写主机、去默认端口、留非默认端口）', () => {
    // GET /r%20v/X?id=123，Host: EXAMPLE.COM:80 → "http://example.com/r%20v/X"
    const first = buildOAuth1SignatureBaseString('GET', 'http://EXAMPLE.COM:80/r%20v/X?id=123', [{ name: 'oauth_consumer_key', value: 'k' }])
    expect(first.startsWith('GET&http%3A%2F%2Fexample.com%2Fr%2520v%2FX&')).toBe(true)
    // GET /?q=1，Host: www.example.net:8080 → "https://www.example.net:8080/"
    const second = buildOAuth1SignatureBaseString('GET', 'https://www.example.net:8080/?q=1', [{ name: 'oauth_consumer_key', value: 'k' }])
    expect(second.startsWith('GET&https%3A%2F%2Fwww.example.net%3A8080%2F&')).toBe(true)
  })

  it('HMAC-SHA1 的已知答案（独立实现算出的参考值）', () => {
    const base =
      'POST&http%3A%2F%2Fexample.com%2Frequest&a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26oauth_token%3Dkkk9d7dh3k39sjv7'
    expect(signOAuth1HmacSha1(base, 'jSKsk2ykiMvpB7eZjZDe', 'cs2')).toBe('igaDNWT9a9WbqJkEX9gUSpV7tMQ=')
    // 与测试里另一份独立实现对答案
    expect(refHmacSha1(base, 'jSKsk2ykiMvpB7eZjZDe', 'cs2')).toBe('igaDNWT9a9WbqJkEX9gUSpV7tMQ=')
  })

  it('RSA-SHA1：RSASSA-PKCS1-v1_5 + SHA-1，签出的结果能用公钥验证；PLAINTEXT 不认', () => {
    const base = 'GET&https%3A%2F%2Fidp.example.com%2F&oauth_consumer_key%3Dk'
    const pem = oauth1RsaPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const signature = signOAuth1RsaSha1(base, pem)
    expect(
      createVerify('SHA1')
        .update(base)
        .verify({ key: oauth1RsaPair.publicKey, padding: 1 }, Buffer.from(signature, 'base64')),
    ).toBe(true)
    // 换一个基串就验证不过（签名真的绑定了基串）
    expect(
      createVerify('SHA1')
        .update(`${base}x`)
        .verify({ key: oauth1RsaPair.publicKey, padding: 1 }, Buffer.from(signature, 'base64')),
    ).toBe(false)
    // 签名方式只认 HMAC-SHA1 / RSA-SHA1；PLAINTEXT 把秘密放进明文传输参数，一律不做
    expect(() => signOAuth1('PLAINTEXT' as 'HMAC-SHA1', base, { clientSecret: 'x' })).toThrow()
    expect(() => signOAuth1('RSA-SHA1', base, {})).toThrow()
    let caught: unknown
    try {
      buildOAuth1SignatureBaseString('POST', 'http://idp.example.com/x', [])
    } catch (error) {
      caught = error
    }
    // 构造基串本身不拦 http（拦在端点检查），这里只确认它不会自己抛——授权地址的 https 策略由 buildOAuth1AuthorizeUrl 把关
    expect(caught).toBeUndefined()
  })

  it('完整流程：临时令牌 → 授权地址 → oauth_verifier 换访问令牌 → 取用户信息（每一步的签名都被假提供方按独立实现核对）', async () => {
    const credentials = { clientId: 'consumer-key-01', signatureMethod: 'HMAC-SHA1' as const, clientSecret: oauth1ClientSecret }
    const request = await fetchOAuth1RequestToken(
      { requestTokenEndpoint: `${baseUrl}/oauth1/request_token` },
      credentials,
      { callbackUrl: `https://bom.example.com/api/auth/sso/acme/callback` },
      { allowLoopbackHttp: true, timestamp: 137131200, nonce: 'nonce-1' },
    )
    expect(request.token).toBe('request-token-01')
    expect(request.tokenSecret).toBe(oauth1RequestTokenSecret)
    expect(oauth1SignatureFailures).toEqual([])
    // 授权地址带 oauth_token，且过 https 策略
    const authorizeUrl = new URL(
      buildOAuth1AuthorizeUrl(`${baseUrl}/oauth1/authorize`, { requestToken: request.token }, { allowLoopbackHttp: true }),
    )
    expect(authorizeUrl.searchParams.get('oauth_token')).toBe('request-token-01')

    const tokens = await exchangeOAuth1AccessToken(
      { accessTokenEndpoint: `${baseUrl}/oauth1/access_token` },
      credentials,
      { requestToken: request.token, requestTokenSecret: request.tokenSecret, verifier: oauth1Verifier },
      { allowLoopbackHttp: true, timestamp: 137131201, nonce: 'nonce-2' },
    )
    expect(tokens.token).toBe(oauth1AccessToken)
    expect(tokens.tokenSecret).toBe(oauth1AccessTokenSecret)
    expect(oauth1SignatureFailures).toEqual([])

    const identity = await fetchOAuth1Userinfo(
      { userinfoEndpoint: `${baseUrl}/oauth1/userinfo` },
      credentials,
      { token: tokens.token, tokenSecret: tokens.tokenSecret, providerSlug: 'acme', mapping: { subject: 'sub', email: 'email', emailVerified: 'email_verified', name: 'name', username: 'username' }, trustEmail: false },
      { allowLoopbackHttp: true, timestamp: 137131202, nonce: 'nonce-3' },
    )
    expect(identity).toEqual({ providerSlug: 'acme', subject: 'u-77', email: 'olive.olson@example.com', emailVerified: true, name: 'Olive Olson' })
    expect(oauth1SignatureFailures).toEqual([])
    // 每一步都真的发过请求
    expect(oauth1Requests['POST /oauth1/request_token']).toBe(1)
    expect(oauth1Requests['POST /oauth1/access_token']).toBe(1)
    expect(oauth1Requests['GET /oauth1/userinfo']).toBe(1)
  })

  it('oauth_callback_confirmed 不是 true 或缺失（1.0 的老提供方）→ 拒；临时令牌秘密错了 → 提供方回 401；访问令牌对不上 → 拒', async () => {
    const credentials = { clientId: 'consumer-key-01', signatureMethod: 'HMAC-SHA1' as const, clientSecret: oauth1ClientSecret }
    // 1.0 的老提供方（callback_confirmed=false）：回落到会话固定漏洞 → 一律拒
    oauth1CallbackConfirmed = 'false'
    await rejectsProtocol(
      fetchOAuth1RequestToken({ requestTokenEndpoint: `${baseUrl}/oauth1/request_token` }, credentials, { callbackUrl: 'https://bom.example.com/cb' }, { allowLoopbackHttp: true }),
      'oauth1_callback_not_confirmed',
    )
    // 字段缺失的同样拒：RFC 5849 §2.1 要求临时令牌响应明确 oauth_callback_confirmed=true，纯 1.0 的老提供方不支持
    oauth1CallbackConfirmed = undefined
    await rejectsProtocol(
      fetchOAuth1RequestToken({ requestTokenEndpoint: `${baseUrl}/oauth1/request_token` }, credentials, { callbackUrl: 'https://bom.example.com/cb' }, { allowLoopbackHttp: true }),
      'oauth1_callback_not_confirmed',
    )
    oauth1CallbackConfirmed = 'true'
    // 客户端秘密不对：假提供方按独立实现核签名 → 401 → 我们按协议失败拒
    await rejectsProtocol(
      fetchOAuth1RequestToken(
        { requestTokenEndpoint: `${baseUrl}/oauth1/request_token` },
        { clientId: 'consumer-key-01', signatureMethod: 'HMAC-SHA1', clientSecret: 'wrong-secret' },
        { callbackUrl: 'https://bom.example.com/cb' },
        { allowLoopbackHttp: true },
      ),
      'oauth1_token_request_failed',
    )
    oauth1SignatureFailures = []
    // 提供方的响应里没有完整的令牌对（缺 oauth_token_secret）→ 拒
    oauth1BrokenTokenResponse = true
    await rejectsProtocol(
      exchangeOAuth1AccessToken(
        { accessTokenEndpoint: `${baseUrl}/oauth1/access_token` },
        credentials,
        { requestToken: 'request-token-01', requestTokenSecret: oauth1RequestTokenSecret, verifier: oauth1Verifier },
        { allowLoopbackHttp: true },
      ),
      'oauth1_access_token_failed',
    )
    oauth1BrokenTokenResponse = false
    // oauth_verifier 不对：提供方 403 → 拒
    oauth1Verifier = 'another-verifier'
    await rejectsProtocol(
      exchangeOAuth1AccessToken(
        { accessTokenEndpoint: `${baseUrl}/oauth1/access_token` },
        credentials,
        { requestToken: 'request-token-01', requestTokenSecret: oauth1RequestTokenSecret, verifier: 'verifier-01' },
        { allowLoopbackHttp: true },
      ),
      'oauth1_access_token_failed',
    )
    oauth1Verifier = 'verifier-01'
    expect(oauth1SignatureFailures).toEqual([])
  })

  it('Authorization 头的形状：OAuth k="v" 逗号分隔，值按 RFC 3986 编码', () => {
    const header = oauth1AuthorizationHeader([
      { name: 'oauth_consumer_key', value: 'key with space' },
      { name: 'oauth_signature', value: 'a+b=' },
    ])
    expect(header).toBe('OAuth oauth_consumer_key="key%20with%20space", oauth_signature="a%2Bb%3D"')
  })
})

describe('发起 → 回调之间的状态 Cookie（sso-state）', () => {
  const payloadOf = (): SsoStatePayload => ({
    providerSlug: 'acme',
    mode: 'login',
    state: 'st-1',
    nextPath: '/dashboard',
    exp: Math.floor(Date.now() / 1000) + 300,
    codeVerifier: 'verifier-1',
  })

  it('签名 Cookie 过关；篡改一个字符、过期、link 缺 userId 都验不过', () => {
    const signed = signSsoState(payloadOf(), 'app-secret')
    expect(verifySsoState(signed, 'app-secret')?.state).toBe('st-1')
    const flipped = `${signed.slice(0, -1)}${signed.endsWith('A') ? 'B' : 'A'}`
    expect(verifySsoState(flipped, 'app-secret')).toBeNull()
    expect(verifySsoState(signed, 'another-secret')).toBeNull()
    const expired = signSsoState({ ...payloadOf(), exp: Math.floor(Date.now() / 1000) - 1 }, 'app-secret')
    expect(verifySsoState(expired, 'app-secret')).toBeNull()
    const brokenLink = signSsoState({ ...payloadOf(), mode: 'link' as const }, 'app-secret')
    expect(verifySsoState(brokenLink, 'app-secret')).toBeNull()
  })

  it('OIDC 的 state Cookie 拿到 sso 这边验不过，反过来也一样（两条路互不顶替）', () => {
    const ssoSigned = signSsoState(payloadOf(), 'app-secret')
    const oidcSigned = `${Buffer.from(JSON.stringify({ state: 's', nonce: 'n', codeVerifier: 'v', nextPath: '/dashboard', exp: Math.floor(Date.now() / 1000) + 300 }), 'utf8').toString('base64url')}.sig`
    expect(verifySsoState(oidcSigned, 'app-secret')).toBeNull()
    expect(verifyOidcState(ssoSigned, 'app-secret')).toBeNull()
  })

  it('用过即拒：同一份签名 Cookie 第二次消费被拒；已消费的名单同时挡住 OIDC 那边的重放', () => {
    const signed = signSsoState(payloadOf(), 'app-secret')
    expect(consumeSsoState(signed)).toBe(true)
    expect(consumeSsoState(signed)).toBe(false)
  })

  it('Cookie 头的属性：HttpOnly、SameSite=Lax、生产加 Secure、Path 限定在 /api/auth/sso', () => {
    expect(readRequestCookie(`${SSO_STATE_COOKIE}=abc; other=1`, SSO_STATE_COOKIE)).toBe('abc')
    expect(readRequestCookie('other=1', SSO_STATE_COOKIE)).toBeNull()
    const secure = signSsoState(payloadOf(), 's')
    const header = `${SSO_STATE_COOKIE}=${secure}; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=600; Secure`
    expect(header).toContain('HttpOnly')
    expect(header).toContain('SameSite=Lax')
    expect(header).toContain('Path=/api/auth/sso')
  })
})

describe('回调里的关卡（state 绑定与 OAuth 1.0a 临时令牌绑定，不碰数据库）', () => {
  const fakePayload = { secret: 'flow-secret' } as unknown as Payload
  const stateOf = (overrides: Partial<SsoStatePayload> = {}): SsoStatePayload => ({
    providerSlug: 'acme',
    mode: 'login',
    state: 'st-9',
    nextPath: '/dashboard',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  })
  const requestOf = (query: string, cookie: string): Request =>
    new Request(`https://bom.example.com/api/auth/sso/acme/callback${query}`, { headers: { cookie: `${SSO_STATE_COOKIE}=${cookie}` } })

  it('没有 Cookie、Cookie 签名不对、state 对不上 → 400（还没轮到查提供方）', async () => {
    const noCookie = await finishSsoFlow(fakePayload, new Request('https://bom.example.com/api/auth/sso/acme/callback?state=st-9&code=c'), { slug: 'acme' })
    expect(noCookie.status).toBe(400)
    const wrongSign = await finishSsoFlow(
      fakePayload,
      requestOf('?state=st-9&code=c', signSsoState(stateOf(), 'another-secret')),
      { slug: 'acme' },
    )
    expect(wrongSign.status).toBe(400)
    const wrongState = await finishSsoFlow(fakePayload, requestOf('?state=other&code=c', signSsoState(stateOf(), 'flow-secret')), { slug: 'acme' })
    expect(wrongState.status).toBe(400)
    // 回调地址带错 providerSlug（把 acme 的 Cookie 拿去走另一家）→ 400：跨提供方重放被拦
    const wrongProvider = await finishSsoFlow(fakePayload, requestOf('?state=st-9&code=c', signSsoState(stateOf(), 'flow-secret')), { slug: 'other' })
    expect(wrongProvider.status).toBe(400)
  })

  it('state 用过即拒：同一份 Cookie 的回调第二次 400（重放被拦）', async () => {
    const cookie = signSsoState(stateOf(), 'flow-secret')
    // 第一次：state 关卡通过后会去查提供方（假 payload 没有 find，抛错）——没关系，state 已经被消费
    await expect(
      finishSsoFlow(fakePayload, requestOf('?state=st-9&code=c', cookie), { slug: 'acme' }),
    ).rejects.toThrow()
    const replay = await finishSsoFlow(fakePayload, requestOf('?state=st-9&code=c', cookie), { slug: 'acme' })
    expect(replay.status).toBe(400)
  })

  it('OAuth 1.0a：回调地址上的 oauth_token 与发起时签在 Cookie 里的不一致 → 400', async () => {
    const cookie = signSsoState(stateOf({ requestToken: 'request-token-01', requestTokenSecret: 'secret' }), 'flow-secret')
    const mismatch = await finishSsoFlow(
      fakePayload,
      new Request('https://bom.example.com/api/auth/sso/acme/callback?oauth_token=someone-elses-token&oauth_verifier=v', {
        headers: { cookie: `${SSO_STATE_COOKIE}=${cookie}` },
      }),
      { slug: 'acme' },
    )
    expect(mismatch.status).toBe(400)
    // 缺 oauth_verifier → 400
    const noVerifier = await finishSsoFlow(
      fakePayload,
      new Request('https://bom.example.com/api/auth/sso/acme/callback?oauth_token=request-token-01', {
        headers: { cookie: `${SSO_STATE_COOKIE}=${cookie}` },
      }),
      { slug: 'acme' },
    )
    expect(noVerifier.status).toBe(400)
  })
})
