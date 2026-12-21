import { createServer, type Server } from 'node:http'
import { constants, generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { localizeApiMessage } from '@/i18n/apiMessages'
import {
  OIDC_PROVIDER_UNAVAILABLE_MESSAGE,
  OidcProtocolError,
  clearOidcConsumedStates,
  collectOidcIdentity,
  consumeOidcState,
  exchangeOidcCode,
  getOidcConfig,
  oidcProtocolFailure,
  oidcReadiness,
  resolveOidcRuntime,
  signOidcState,
  verifyOidcIdTokenWithProvider,
  verifyOidcState,
} from '@/lib/security/oidc'
import { clearOidcDiscoveryCache } from '@/lib/security/oidcDiscovery'
import { clearOidcJwksCache, fetchOidcJwks } from '@/lib/security/oidcJwks'
import { assertAllowedOidcUrl, isAllowedOidcUrl, type OidcFetch } from '@/lib/security/oidcProtocol'

// 企业单点登录的协议层全链路用例（不连数据库）：起一个假的企业身份提供方（node:http，监听 127.0.0.1 的临时端口），
// 实现发现文档、JWKS、令牌、userinfo 四个接口，用 generateKeyPairSync 现生成 RSA 与 EC 密钥、crypto.sign 现签 ID Token。
// 走的链路与回调路由一致：resolveOidcRuntime（发现文档 + JWKS 地址）→ exchangeOidcCode（令牌端点）→
// verifyOidcIdTokenWithProvider（强制验签 + 声明校验）→ collectOidcIdentity（userinfo 与邮箱归属）。
// 账号关联与建号那一步（completeOidcLogin）要数据库，由集成用例覆盖；这里的出口是身份对象。

const CLIENT_ID = 'autobom-web'
const CLIENT_SECRET = 'unit-secret'

interface FakeIdpState {
  /** null → 404；issuer 写错用 issuerOverride */
  discovery: Record<string, unknown> | null
  /** 'fail' → 500；null → 404 */
  jwks: Record<string, unknown> | 'fail' | null
  jwksCacheControl?: string
  /** 'auto' → 按当前签名配置现签一张；null → 500；对象 → 原样回 */
  token: Record<string, unknown> | 'auto' | null
  /** 令牌端点要求的 Basic 凭据头（不等就 401） */
  tokenRequireBasic?: string
  /** 要求 client_id / client_secret 在表单里（client_secret_post） */
  tokenRequirePostIdSecret?: boolean
  /** null → 404 */
  userinfo: Record<string, unknown> | null
  requests: Record<string, number>
}

const idp: FakeIdpState = { discovery: null, jwks: null, token: null, userinfo: null, requests: {} }
let baseUrl = ''
let server: Server | undefined

// 「auto」令牌的现签配置（每个用例自己改）
let currentNonce = 'nonce-1'
let tokenClaimsOverride: Record<string, unknown> = {}
let tokenKey: KeyObject
let tokenKid: string | undefined
let tokenHeaderAlg = 'RS256'
let tokenDsaEncoding: 'ieee-p1363' | undefined

const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const rsaPair2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ecPair = generateKeyPairSync('ec', { namedCurve: 'P-256' })

// 公钥 JWK：默认不带私有成分（d 等）；withPrivate 时保留（模拟配错的服务端）
const publicJwk = (pair: { publicKey: KeyObject; privateKey: KeyObject }, kid: string, opts: { alg?: string; withPrivate?: boolean } = {}): Record<string, unknown> => {
  const exported = opts.withPrivate ? pair.privateKey.export({ format: 'jwk' }) : pair.publicKey.export({ format: 'jwk' })
  const jwk = exported as Record<string, unknown>
  if (!opts.withPrivate) {
    for (const field of ['d', 'p', 'q', 'dp', 'dq', 'qi']) delete jwk[field]
  }
  return { kid, use: 'sig', ...(opts.alg ? { alg: opts.alg } : {}), ...jwk }
}

const b64u = (value: string | Record<string, unknown>): string =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8').toString('base64url')

const signJwt = (
  payload: Record<string, unknown>,
  key: KeyObject,
  opts: { headerAlg?: string; kid?: string; dsaEncoding?: 'ieee-p1363'; headerExtra?: Record<string, unknown> } = {},
): string => {
  const header = { alg: opts.headerAlg ?? 'RS256', typ: 'JWT', ...(opts.kid ? { kid: opts.kid } : {}), ...(opts.headerExtra ?? {}) }
  const head = b64u(header)
  const body = b64u(payload)
  const signedInput = Buffer.from(`${head}.${body}`, 'utf8')
  // PS256 的签名要用 PSS padding（RS256 是默认的 PKCS#1 v1.5）；ES256 可选 ieee-p1363 定长格式
  const keyOptions =
    opts.headerAlg === 'PS256'
      ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST, ...(opts.dsaEncoding ? { dsaEncoding: opts.dsaEncoding } : {}) }
      : { key, ...(opts.dsaEncoding ? { dsaEncoding: opts.dsaEncoding } : {}) }
  const signature = cryptoSign('sha256', signedInput, keyOptions)
  return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`
}

const nowSec = (): number => Math.floor(Date.now() / 1000)

const claimsFor = (nonce: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: baseUrl,
  aud: CLIENT_ID,
  sub: 'user-1',
  email: 'user@example.com',
  email_verified: true,
  name: '测试用户',
  nonce,
  iat: nowSec() - 5,
  exp: nowSec() + 300,
  ...overrides,
})

const autoToken = (): Record<string, unknown> => ({
  access_token: 'at-1',
  token_type: 'Bearer',
  id_token: signJwt(claimsFor(currentNonce, tokenClaimsOverride), tokenKey, {
    headerAlg: tokenHeaderAlg,
    kid: tokenKid,
    dsaEncoding: tokenDsaEncoding,
  }),
})

// 默认的标准提供方：发现文档齐全、JWKS 给两把公钥（RSA 不带 alg，ES256 的带）、令牌现签
const setStandardIdp = (): void => {
  idp.discovery = {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    userinfo_endpoint: `${baseUrl}/userinfo`,
    jwks_uri: `${baseUrl}/jwks.json`,
  }
  idp.jwks = { keys: [publicJwk(rsaPair, 'rsa-1'), publicJwk(ecPair, 'ec-1', { alg: 'ES256' })] }
  idp.jwksCacheControl = undefined
  idp.token = 'auto'
  idp.tokenRequireBasic = undefined
  idp.tokenRequirePostIdSecret = false
  idp.userinfo = null
  currentNonce = 'nonce-1'
  tokenClaimsOverride = {}
  tokenKey = rsaPair.privateKey
  tokenKid = 'rsa-1'
  tokenHeaderAlg = 'RS256'
  tokenDsaEncoding = undefined
}

// 与回调路由一致的完整链路。返回各步结果供断言；预期失败时抛 OidcProtocolError
const runFlow = async (
  envOverrides: Record<string, string> = {},
  opts: { idToken?: string; accessToken?: string | undefined; nonce?: string; nowSec?: number } = {},
) => {
  const cfg = getOidcConfig({
    OIDC_ISSUER_URL: baseUrl,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    PAYLOAD_SERVER_URL: 'https://bom.example.com',
    ...envOverrides,
  })
  expect(cfg.enabled).toBe(true)
  const runtime = await resolveOidcRuntime(cfg, { allowLoopbackHttp: true })
  const exchanged = await exchangeOidcCode(cfg, { code: 'code-1', codeVerifier: 'verifier-1' }, { allowLoopbackHttp: true })
  const verified = await verifyOidcIdTokenWithProvider(cfg, runtime, opts.idToken ?? exchanged.idToken, {
    nonce: opts.nonce ?? currentNonce,
    nowSec: opts.nowSec,
    allowLoopbackHttp: true,
  })
  const identity = await collectOidcIdentity({
    claims: verified.claims as { sub: string; email?: unknown; email_verified?: unknown; name?: unknown },
    subjectKey: verified.subjectKey,
    accessToken: opts.accessToken ?? exchanged.accessToken,
    userinfoEndpoint: runtime.userinfoEndpoint,
    trustEmail: cfg.trustEmail,
    allowLoopbackHttp: true,
  })
  return { cfg, runtime, exchanged, verified, identity }
}

// 期望协议层拒绝的写法：断言原因类别（不匹配时测试自己红在断言上）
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

beforeAll(
  async () =>
    new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        idp.requests[url.pathname] = (idp.requests[url.pathname] ?? 0) + 1
        const sendJson = (code: number, body: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(code, { 'content-type': 'application/json', ...headers })
          res.end(JSON.stringify(body))
        }
        if (url.pathname === '/.well-known/openid-configuration') {
          if (!idp.discovery) return sendJson(404, { error: 'not_found' })
          return sendJson(200, idp.discovery)
        }
        if (url.pathname === '/jwks.json') {
          if (idp.jwks === 'fail') return sendJson(500, { error: 'boom' })
          if (!idp.jwks) return sendJson(404, { error: 'not_found' })
          return sendJson(200, idp.jwks, idp.jwksCacheControl ? { 'cache-control': idp.jwksCacheControl } : {})
        }
        if (url.pathname === '/oauth/token') {
          let raw = ''
          req.on('data', (chunk: Buffer) => {
            raw += chunk.toString('utf8')
          })
          req.on('end', () => {
            if (idp.tokenRequireBasic !== undefined && (req.headers.authorization ?? '') !== idp.tokenRequireBasic) {
              return sendJson(401, { error: 'invalid_client' })
            }
            const form = new URLSearchParams(raw)
            if (idp.tokenRequirePostIdSecret && (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET)) {
              return sendJson(401, { error: 'invalid_client' })
            }
            if (idp.token === null) return sendJson(500, { error: 'server_error' })
            return sendJson(200, idp.token === 'auto' ? autoToken() : idp.token)
          })
          return
        }
        if (url.pathname === '/userinfo') {
          if (!idp.userinfo) return sendJson(404, { error: 'not_found' })
          return sendJson(200, idp.userinfo)
        }
        sendJson(404, { error: 'not_found' })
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
  clearOidcDiscoveryCache()
  clearOidcJwksCache()
  clearOidcConsumedStates()
  setStandardIdp()
  idp.requests = {}
})

afterEach(() => {
  setStandardIdp()
})

describe('企业单点登录协议层（假身份提供方全链路）', () => {
  it('正常登录一次通过：发现文档 → JWKS → 令牌（RS256）→ 验签 → 身份', async () => {
    const { runtime, verified, identity } = await runFlow()
    expect(runtime.discoveryUsed).toBe(true)
    expect(runtime.authorizationEndpoint).toBe(`${baseUrl}/authorize`)
    expect(runtime.tokenEndpoint).toBe(`${baseUrl}/oauth/token`)
    expect(runtime.jwksUri).toBe(`${baseUrl}/jwks.json`)
    expect(runtime.userinfoEndpoint).toBe(`${baseUrl}/userinfo`)
    expect(verified.subjectKey).toBe(`${baseUrl}|user-1`)
    // 邮箱已验证（email_verified=true）→ 允许按邮箱关联；userinfo 不需要（ID Token 字段齐全）
    expect(identity).toEqual({
      provider: 'oidc',
      subject: `${baseUrl}|user-1`,
      email: 'user@example.com',
      emailVerified: true,
      name: '测试用户',
    })
    expect(idp.requests['/userinfo']).toBeUndefined()
  })

  it('PS256 与 ES256 也通过（ES256 用 ieee-p1363 的 r||s）', async () => {
    tokenHeaderAlg = 'PS256'
    const ps = await runFlow()
    expect(ps.identity.subject).toBe(`${baseUrl}|user-1`)

    tokenHeaderAlg = 'ES256'
    tokenKey = ecPair.privateKey
    tokenKid = 'ec-1'
    tokenDsaEncoding = 'ieee-p1363'
    const es = await runFlow()
    expect(es.verified.subjectKey).toBe(`${baseUrl}|user-1`)
  })

  it('payload 被改一个字节 → 拒（验签不过）', async () => {
    const { exchanged } = await runFlow()
    const parts = exchanged.idToken.split('.')
    const payloadPart = parts[1]!
    const lastChar = payloadPart.slice(-1)
    const tampered = [parts[0], `${payloadPart.slice(0, -1)}${lastChar === 'A' ? 'B' : 'A'}`, parts[2]].join('.')
    await rejectsProtocol(
      verifyOidcIdTokenWithProvider(getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET }), { jwksUri: `${baseUrl}/jwks.json` }, tampered, {
        nonce: currentNonce,
        allowLoopbackHttp: true,
      }),
      'id_token_signature',
    )
  })

  it('alg none、HS256、crit 头与坏编码一律拒；alg 不在允许清单时不给挑密钥的机会', async () => {
    const config = getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET })
    const jwksRuntime = { jwksUri: `${baseUrl}/jwks.json` }
    // alg none：签名段为空 → 不是三段紧凑 JWS
    const noneEmpty = `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u(claimsFor(currentNonce))}.`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, noneEmpty, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_malformed')
    // alg none：带了假签名段 → alg 不在允许清单
    const noneFakeSig = `${b64u({ alg: 'none' })}.${b64u(claimsFor(currentNonce))}.${b64u('forged')}`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, noneFakeSig, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_alg_not_allowed')
    // HS256（对称算法）：服务端到服务端的令牌没有客户端 HMAC 密钥这回事，一律拒
    const hs256 = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(claimsFor(currentNonce))}.${b64u('forged')}`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, hs256, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_alg_not_allowed')
    // crit 头（本实现不支持任何扩展头）
    const withCrit = `${b64u({ alg: 'RS256', typ: 'JWT', crit: ['bogus'] })}.${b64u(claimsFor(currentNonce))}.${b64u('forged')}`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, withCrit, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_crit_header')
    // base64url 里混入非法字符（+）
    const badEncoding = `${b64u({ alg: 'RS256' })}.${b64u(claimsFor(currentNonce))}.aa+bb`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, badEncoding, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_malformed')
    // 令牌超过 64 KB
    const huge = `${'a'.repeat(70_000)}`
    await rejectsProtocol(verifyOidcIdTokenWithProvider(config, jwksRuntime, huge, { nonce: currentNonce, allowLoopbackHttp: true }), 'id_token_too_long')
  })

  it('过期、iat/nbf 在未来 → 拒', async () => {
    tokenClaimsOverride = { exp: nowSec() - 10 }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { iat: nowSec() + 300 }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { nbf: nowSec() + 300 }
    await rejectsProtocol(runFlow(), 'id_token_claims')
  })

  it('签发方、受众、azp、nonce、sub 任一不对 → 拒；多受众带正确的 azp → 通过', async () => {
    tokenClaimsOverride = { iss: 'https://evil.example.com' }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { aud: 'other-client' }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { aud: [CLIENT_ID, 'other-client'] }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { aud: [CLIENT_ID, 'other-client'], azp: 'other-client' }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    tokenClaimsOverride = { nonce: 'wrong-nonce' }
    await rejectsProtocol(runFlow({ OIDC_JWKS_URI: `${baseUrl}/jwks.json` }), 'id_token_claims')
    tokenClaimsOverride = { sub: '' }
    await rejectsProtocol(runFlow(), 'id_token_claims')
    // 多受众但 azp 等于 client_id：放行
    tokenClaimsOverride = { aud: [CLIENT_ID, 'other-client'], azp: CLIENT_ID }
    const ok = await runFlow()
    expect(ok.identity.email).toBe('user@example.com')
  })

  it('kid 换了之后重取 JWKS → 通过', async () => {
    // 第一次：只用 rsa-1，缓存 JWKS
    idp.jwks = { keys: [publicJwk(rsaPair, 'rsa-1')] }
    await runFlow()
    const fetchesAfterFirst = idp.requests['/jwks.json'] ?? 0
    expect(fetchesAfterFirst).toBeGreaterThan(0)
    // 轮换：JWKS 换成 rsa-2，令牌用 rsa-2 签 → 旧缓存里没有这个 kid，强制重取后通过
    idp.jwks = { keys: [publicJwk(rsaPair2, 'rsa-2')] }
    tokenKey = rsaPair2.privateKey
    tokenKid = 'rsa-2'
    const { verified } = await runFlow()
    expect(verified.subjectKey).toBe(`${baseUrl}|user-1`)
    expect((idp.requests['/jwks.json'] ?? 0) - fetchesAfterFirst).toBe(1)
  })

  it('kid 仍不认识 → 拒；JWKS 取不到 → 拦住', async () => {
    tokenKey = rsaPair2.privateKey
    tokenKid = 'rsa-2'
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
    idp.jwks = 'fail'
    clearOidcJwksCache()
    tokenKey = rsaPair.privateKey
    tokenKid = 'rsa-1'
    await rejectsProtocol(runFlow(), 'jwks_unavailable')
    // JWKS 的形状不对（缺 keys 数组）也按不可用处理
    idp.jwks = {}
    clearOidcJwksCache()
    await rejectsProtocol(runFlow(), 'jwks_unavailable')
  })

  it('发现文档取不到但有显式的端点与 JWKS 地址 → 通过（不走发现文档）', async () => {
    idp.discovery = null
    const { runtime, identity } = await runFlow({
      OIDC_AUTHORIZATION_ENDPOINT: `${baseUrl}/authorize`,
      OIDC_TOKEN_ENDPOINT: `${baseUrl}/oauth/token`,
      OIDC_JWKS_URI: `${baseUrl}/jwks.json`,
    })
    expect(runtime.discoveryUsed).toBe(false)
    expect(runtime.jwksUri).toBe(`${baseUrl}/jwks.json`)
    expect(identity.email).toBe('user@example.com')
    expect(idp.requests['/.well-known/openid-configuration']).toBeUndefined()
  })

  it('发现文档与显式配置都没有 → 拦住（拿不到 JWKS 不让登录）', async () => {
    idp.discovery = null
    const cfg = getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET })
    await rejectsProtocol(resolveOidcRuntime(cfg, { allowLoopbackHttp: true }), 'jwks_unavailable')
  })

  it('发现文档的 issuer 与配置不一致 → 发现失败；显式配置齐时照常通过', async () => {
    idp.discovery = { ...(idp.discovery ?? {}), issuer: 'https://someone-else.example.com' }
    // 什么都没显式配：拿不到 JWKS → 拦
    const cfg = getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET })
    await rejectsProtocol(resolveOidcRuntime(cfg, { allowLoopbackHttp: true }), 'jwks_unavailable')
    // 显式配齐：发现文档失败不拦路
    const { runtime, identity } = await runFlow({
      OIDC_AUTHORIZATION_ENDPOINT: `${baseUrl}/authorize`,
      OIDC_TOKEN_ENDPOINT: `${baseUrl}/oauth/token`,
      OIDC_JWKS_URI: `${baseUrl}/jwks.json`,
    })
    expect(runtime.discoveryUsed).toBe(false)
    expect(identity.emailVerified).toBe(true)
  })

  it('发现文档与 JWKS 的缓存：进程内各取一次（1 小时 / Cache-Control 上下限）', async () => {
    await runFlow()
    const discoveryFetches = idp.requests['/.well-known/openid-configuration'] ?? 0
    const jwksFetches = idp.requests['/jwks.json'] ?? 0
    await runFlow()
    expect(idp.requests['/.well-known/openid-configuration']).toBe(discoveryFetches)
    expect(idp.requests['/jwks.json']).toBe(jwksFetches)

    // Cache-Control: max-age=60 → 夹到下限 5 分钟：4 分钟后命中缓存，6 分钟后重取
    idp.jwksCacheControl = 'max-age=60'
    clearOidcJwksCache()
    const jwksUri = `${baseUrl}/jwks.json`
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true })
    const baseline = idp.requests['/jwks.json'] ?? 0
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true, nowMs: Date.now() + 4 * 60_000 })
    expect(idp.requests['/jwks.json']).toBe(baseline)
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true, nowMs: Date.now() + 6 * 60_000 })
    expect(idp.requests['/jwks.json']).toBe(baseline + 1)
    // max-age=7200 → 夹到上限 1 小时：30 分钟后命中缓存，61 分钟后重取
    idp.jwksCacheControl = 'max-age=7200'
    clearOidcJwksCache()
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true })
    const baseline2 = idp.requests['/jwks.json'] ?? 0
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true, nowMs: Date.now() + 30 * 60_000 })
    expect(idp.requests['/jwks.json']).toBe(baseline2)
    await fetchOidcJwks(jwksUri, { allowLoopbackHttp: true, nowMs: Date.now() + 61 * 60_000 })
    expect(idp.requests['/jwks.json']).toBe(baseline2 + 1)
  })

  it('带私有成分的 JWK 不用；use/key_ops/alg 声明不合的公钥不选', async () => {
    // JWKS 把私钥也发了（配错的服务端）：kid 对得上也不用，按「找不到可用公钥」拒
    idp.jwks = { keys: [publicJwk(rsaPair, 'rsa-1', { withPrivate: true })] }
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
    // use=enc 的密钥不做验签
    idp.jwks = { keys: [{ ...publicJwk(rsaPair, 'rsa-1'), use: 'enc' }] }
    clearOidcJwksCache()
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
    // key_ops 不含 verify
    idp.jwks = { keys: [{ ...publicJwk(rsaPair, 'rsa-1'), key_ops: ['encrypt'] }] }
    clearOidcJwksCache()
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
    // JWK 声明的 alg 与令牌的 alg 不一致
    idp.jwks = { keys: [{ ...publicJwk(rsaPair, 'rsa-1'), alg: 'ES256' }] }
    clearOidcJwksCache()
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
    // 声明合乎规则的照常选
    idp.jwks = { keys: [{ ...publicJwk(rsaPair, 'rsa-1'), key_ops: ['verify'] }] }
    clearOidcJwksCache()
    const { identity } = await runFlow()
    expect(identity.emailVerified).toBe(true)
  })

  it('令牌头不带 kid：只有一把可用公钥时放行，两把可用时拒', async () => {
    tokenKid = undefined
    idp.jwks = { keys: [publicJwk(rsaPair, 'rsa-1')] }
    const ok = await runFlow()
    expect(ok.identity.subject).toBe(`${baseUrl}|user-1`)
    // 两把 RSA（对 RS256 都可用）又不带 kid：不猜，拒（先清缓存，免得上一把的缓存还在）
    idp.jwks = { keys: [publicJwk(rsaPair, 'rsa-1'), publicJwk(rsaPair2, 'rsa-2')] }
    clearOidcJwksCache()
    await rejectsProtocol(runFlow(), 'jwks_unknown_kid')
  })

  it('ES256 的 DER 包裹签名 → 长度不对先拒（不给 BER/DER 怪输入进解析的机会）', async () => {
    tokenHeaderAlg = 'ES256'
    tokenKey = ecPair.privateKey
    tokenKid = 'ec-1'
    // 不指定 dsaEncoding 时 node:crypto 默认出 DER：长度不是 64 字节
    tokenDsaEncoding = undefined
    await rejectsProtocol(runFlow(), 'id_token_signature_format')
  })

  it('state 重放 → 拒；篡改的 state → 验不过', () => {
    const nowSecValue = Math.floor(Date.now() / 1000)
    const signed = signOidcState({ state: 's1', nonce: 'n1', codeVerifier: 'v1', nextPath: '/dashboard', exp: nowSecValue + 300 }, 'app-secret')
    expect(verifyOidcState(signed, 'app-secret', nowSecValue)?.state).toBe('s1')
    // 第一次消费成功，第二次（重放）被拒
    expect(consumeOidcState(signed)).toBe(true)
    expect(consumeOidcState(signed)).toBe(false)
    // 篡改一个字符：HMAC 验不过
    const flipped = `${signed.slice(0, -1)}${signed.endsWith('A') ? 'B' : 'A'}`
    expect(verifyOidcState(flipped, 'app-secret', nowSecValue)).toBeNull()
    expect(consumeOidcState(signed)).toBe(false)
  })

  it('ID Token 没有 email → 拿访问令牌问 userinfo 补齐；userinfo 的 sub 对不上 → 拒', async () => {
    // ID Token 不带 email：userinfo 补齐
    tokenClaimsOverride = { email: undefined, email_verified: undefined }
    idp.userinfo = { sub: 'user-1', email: 'from-userinfo@example.com', email_verified: true }
    const ok = await runFlow()
    expect(ok.identity.email).toBe('from-userinfo@example.com')
    expect(ok.identity.emailVerified).toBe(true)
    // userinfo 的 sub 与 ID Token 的 sub 不是同一个主体：一律拒
    idp.userinfo = { sub: 'someone-else', email: 'from-userinfo@example.com', email_verified: true }
    await rejectsProtocol(runFlow(), 'userinfo_sub_mismatch')
    // userinfo 取不到（404）：降级为「拿不到邮箱」，不放过断言
    idp.userinfo = null
    const degraded = await runFlow()
    expect(degraded.identity.email).toBeNull()
    expect(degraded.identity.emailVerified).toBe(false)
  })

  it('email_verified=false 或缺失 → 不当已验证；OIDC_TRUST_EMAIL=true → 一律当已验证', async () => {
    tokenClaimsOverride = { email_verified: false }
    expect((await runFlow()).identity.emailVerified).toBe(false)
    // 提供方根本不带 email_verified：也当未验证
    tokenClaimsOverride = { email_verified: undefined }
    expect((await runFlow()).identity.emailVerified).toBe(false)
    // 运维显式确认这家提供方（OIDC_TRUST_EMAIL=true）
    expect((await runFlow({ OIDC_TRUST_EMAIL: 'true' })).identity.emailVerified).toBe(true)
    tokenClaimsOverride = { email_verified: false }
    expect((await runFlow({ OIDC_TRUST_EMAIL: 'true' })).identity.emailVerified).toBe(true)
  })

  it('令牌端点：client_secret_basic 默认；OIDC_TOKEN_AUTH_METHOD=post 换成表单；缺 id_token 拒', async () => {
    const basic = `Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`, 'utf8').toString('base64')}`
    idp.tokenRequireBasic = basic
    const ok = await runFlow()
    expect(ok.exchanged.accessToken).toBe('at-1')
    // Basic 凭据不对 → 令牌交换失败
    idp.tokenRequireBasic = `Basic ${Buffer.from('autobom-web:wrong', 'utf8').toString('base64')}`
    const cfg = getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET })
    await rejectsProtocol(exchangeOidcCode(cfg, { code: 'code-1', codeVerifier: 'v1' }, { allowLoopbackHttp: true }), 'token_exchange_failed')
    // client_secret_post
    idp.tokenRequireBasic = undefined
    idp.tokenRequirePostIdSecret = true
    const viaPost = await runFlow({ OIDC_TOKEN_AUTH_METHOD: 'post' })
    expect(viaPost.exchanged.accessToken).toBe('at-1')
    // 响应里没有 id_token：fail closed
    idp.tokenRequirePostIdSecret = false
    idp.token = { access_token: 'at-1' }
    await rejectsProtocol(exchangeOidcCode(cfg, { code: 'code-1', codeVerifier: 'v1' }, { allowLoopbackHttp: true }), 'token_exchange_failed')
    // 令牌端点 500：fail closed
    idp.token = null
    await rejectsProtocol(exchangeOidcCode(cfg, { code: 'code-1', codeVerifier: 'v1' }, { allowLoopbackHttp: true }), 'token_exchange_failed')
  })

  it('https 策略：非回环的 http 一律拒；回环的 http 只在显式放行时可用', async () => {
    expect(isAllowedOidcUrl('https://idp.example.com/jwks.json', false)).toBe(true)
    expect(isAllowedOidcUrl('http://idp.example.com/jwks.json', true)).toBe(false)
    expect(isAllowedOidcUrl('http://127.0.0.1:9000/jwks.json', true)).toBe(true)
    expect(isAllowedOidcUrl('http://localhost:9000/jwks.json', true)).toBe(true)
    // 生产语义（allowLoopbackHttp=false）：连回环的 http 也拒
    expect(isAllowedOidcUrl('http://127.0.0.1:9000/jwks.json', false)).toBe(false)
    expect(() => assertAllowedOidcUrl('http://idp.example.com', true, 'jwks_uri')).toThrow()

    // 显式配置了非回环的 http JWKS：整个配置不合策略
    const cfg = getOidcConfig({
      OIDC_ISSUER_URL: baseUrl,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_JWKS_URI: 'http://idp.example.com/jwks.json',
    })
    await rejectsProtocol(resolveOidcRuntime(cfg, { allowLoopbackHttp: true }), 'insecure_endpoint')
    // 生产语义：回环 http 也拒（skipDiscovery 免得对假提供方发起一次注定失败的 https 取数）
    const loopbackCfg = getOidcConfig({
      OIDC_ISSUER_URL: `https://127.0.0.1:${(server!.address() as { port: number }).port}`,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_JWKS_URI: 'http://127.0.0.1:9000/jwks.json',
    })
    await rejectsProtocol(resolveOidcRuntime(loopbackCfg, { allowLoopbackHttp: false, skipDiscovery: true }), 'insecure_endpoint')
    // 非回环的 http 签发方：发现文档一步都不发
    idp.requests = {}
    const httpIssuerCfg = getOidcConfig({
      OIDC_ISSUER_URL: 'http://idp.example.com',
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_JWKS_URI: 'https://idp.example.com/jwks.json',
    })
    await rejectsProtocol(resolveOidcRuntime(httpIssuerCfg, { allowLoopbackHttp: true, skipDiscovery: false }), 'insecure_endpoint')
    expect(idp.requests['/.well-known/openid-configuration']).toBeUndefined()
  })

  it('就绪检查：not_configured / config_invalid / insecure_endpoint / keys_unavailable / ready', async () => {
    // 什么都没配
    const empty = await oidcReadiness(getOidcConfig({}), { probe: true, allowLoopbackHttp: true })
    expect(empty).toEqual({ ready: false, reason: 'not_configured' })
    // OIDC_ID_TOKEN_ALGS 缩成了空
    const badAlgs = await oidcReadiness(
      getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET, OIDC_ID_TOKEN_ALGS: 'none,HS256' }),
      { probe: true, allowLoopbackHttp: true },
    )
    expect(badAlgs).toEqual({ ready: false, reason: 'config_invalid' })
    // 显式的端点不合 https 策略
    const insecure = await oidcReadiness(
      getOidcConfig({
        OIDC_ISSUER_URL: baseUrl,
        OIDC_CLIENT_ID: CLIENT_ID,
        OIDC_CLIENT_SECRET: CLIENT_SECRET,
        OIDC_JWKS_URI: 'http://idp.example.com/jwks.json',
      }),
      { probe: true, allowLoopbackHttp: true },
    )
    expect(insecure).toEqual({ ready: false, reason: 'insecure_endpoint' })
    // JWKS 没配、发现文档取不到
    idp.discovery = null
    const keysMissing = await oidcReadiness(getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET }), {
      probe: true,
      allowLoopbackHttp: true,
    })
    expect(keysMissing).toEqual({ ready: false, reason: 'keys_unavailable' })
    // 发现文档给得出 jwks_uri
    idp.discovery = {
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      jwks_uri: `${baseUrl}/jwks.json`,
    }
    const ready = await oidcReadiness(getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET }), {
      probe: true,
      allowLoopbackHttp: true,
    })
    expect(ready).toEqual({ ready: true })
  })

  it('协议层失败的出口：503、code=oidc_unavailable、追踪号，日志只有原因类别，六种语言都有文案', async () => {
    const caught = await rejectsProtocol(runFlow({ OIDC_JWKS_URI: `${baseUrl}/jwks.json` }, { nonce: 'wrong-nonce' }), 'id_token_claims')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const plan = oidcProtocolFailure(caught as unknown as OidcProtocolError)
    expect(plan.status).toBe(503)
    expect(plan.message).toBe(OIDC_PROVIDER_UNAVAILABLE_MESSAGE)
    expect(plan.extra).toMatchObject({ code: 'oidc_unavailable' })
    expect(String((plan.extra as { requestId: string }).requestId)).toMatch(/^[0-9A-F]{12}$/)
    // 日志里只有原因类别与追踪号：没有令牌、邮箱或提供方的原始报错
    expect(warnSpy.mock.calls.join('\n')).not.toContain('nonce-1')
    expect(warnSpy.mock.calls.join('\n')).not.toContain('user@example.com')
    warnSpy.mockRestore()

    // 六种语言的文案
    expect(localizeApiMessage(OIDC_PROVIDER_UNAVAILABLE_MESSAGE, 'zh')).toEqual({ text: OIDC_PROVIDER_UNAVAILABLE_MESSAGE, localized: false })
    expect(localizeApiMessage(OIDC_PROVIDER_UNAVAILABLE_MESSAGE, 'en').text).toBe('Enterprise single sign-on is temporarily unavailable. Contact an administrator.')
    for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
      const result = localizeApiMessage(OIDC_PROVIDER_UNAVAILABLE_MESSAGE, locale)
      expect(result.localized, locale).toBe(true)
      expect(result.text, locale).not.toBe(OIDC_PROVIDER_UNAVAILABLE_MESSAGE)
    }
    // 邮箱归属与限流的新文案也六语言齐
    for (const [zh, en] of [
      ['企业账号的邮箱没有通过验证，暂时不能登录，请联系管理员。', 'The email of the enterprise account has not been verified, so signing in is not possible for now. Contact an administrator.'],
      ['企业登录没有返回可用的邮箱地址，暂时不能登录，请联系管理员。', 'Enterprise single sign-on did not return a usable email address, so signing in is not possible for now. Contact an administrator.'],
      ['企业登录发起过于频繁，请在 30 秒后重试。', 'Too many enterprise SSO attempts. Try again in 30 seconds.'],
      ['企业登录回调过于频繁，请在 30 秒后重试。', 'Too many enterprise SSO callbacks. Try again in 30 seconds.'],
    ] as Array<[string, string]>) {
      expect(localizeApiMessage(zh, 'en').text, zh).toBe(en)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(zh, locale)
        expect(result.localized, `${zh} ${locale}`).toBe(true)
        if (locale !== 'ja') expect(result.text, `${zh} ${locale}`).not.toMatch(/[\u3400-\u9fff]/)
      }
    }
  })

  it('取数函数可注入（OidcFetch 形状兼容全局 fetch）', async () => {
    // 用注入的取数函数替代默认 fetch：直接转发到假提供方，证明整条链路不依赖隐藏的全局状态
    const injected: OidcFetch = (input, init) => fetch(input, init)
    const cfg = getOidcConfig({ OIDC_ISSUER_URL: baseUrl, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET })
    const runtime = await resolveOidcRuntime(cfg, { allowLoopbackHttp: true, fetchImpl: injected })
    expect(runtime.jwksUri).toBe(`${baseUrl}/jwks.json`)
  })

  it('内置的那一家经新路由发起与回调：/api/auth/sso/oidc/* 原样转到 /api/auth/oidc/*', async () => {
    // 路由处理函数读的是 process.env（getOidcConfig 的默认入参）：这里把内置那一家指到假提供方，收尾还原
    const previous = {
      OIDC_ISSUER_URL: process.env.OIDC_ISSUER_URL,
      OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
      OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET,
      PAYLOAD_SERVER_URL: process.env.PAYLOAD_SERVER_URL,
    }
    process.env.OIDC_ISSUER_URL = baseUrl
    process.env.OIDC_CLIENT_ID = CLIENT_ID
    process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET
    process.env.PAYLOAD_SERVER_URL = 'https://bom.example.com'
    try {
      // 发起：307 到 /api/auth/oidc/login，next 原样带过去；这条路上不需要数据库（限流在进程内）
      const { GET: ssoLogin } = await import('@/app/api/auth/sso/[slug]/login/route')
      const loginRes = await ssoLogin(new Request('https://bom.example.com/api/auth/sso/oidc/login?next=%2Fmaterials'), {
        params: Promise.resolve({ slug: 'oidc' }),
      } as never)
      expect(loginRes.status).toBe(307)
      expect(loginRes.headers.get('location')).toBe('https://bom.example.com/api/auth/oidc/login?next=%2Fmaterials')
      // 没配置环境变量时回 404（可读原因，经 jsonError 渲染）
      delete process.env.OIDC_ISSUER_URL
      delete process.env.OIDC_CLIENT_ID
      delete process.env.OIDC_CLIENT_SECRET
      const notConfigured = await ssoLogin(new Request('https://bom.example.com/api/auth/sso/oidc/login'), {
        params: Promise.resolve({ slug: 'oidc' }),
      } as never)
      expect(notConfigured.status).toBe(404)
      // 回调：code / state 原样带到 /api/auth/oidc/callback
      const { GET: ssoCallback } = await import('@/app/api/auth/sso/[slug]/callback/route')
      const callbackRes = await ssoCallback(new Request('https://bom.example.com/api/auth/sso/oidc/callback?code=code-1&state=st-1'), {
        params: Promise.resolve({ slug: 'oidc' }),
      } as never)
      expect(callbackRes.status).toBe(307)
      expect(callbackRes.headers.get('location')).toBe('https://bom.example.com/api/auth/oidc/callback?code=code-1&state=st-1')
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
