import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { fetchOidcDiscovery, type OidcDiscoveryDocument } from './oidcDiscovery'
import { fetchOidcJwks, selectOidcSigningKey } from './oidcJwks'
import {
  defaultOidcFetch,
  isAllowedOidcUrl,
  normalizeOidcIssuer,
  OIDC_PROVIDER_UNAVAILABLE_MESSAGE,
  OidcProtocolError,
  oidcProtocolFailure,
  oidcTimeoutSignal,
  assertAllowedOidcUrl,
  type OidcFetch,
} from './oidcProtocol'
import { verifyOidcIdToken, resolveAllowedIdTokenAlgs } from './idToken'

// userinfo 的取数超时（任务约定 5 秒）
export const OIDC_USERINFO_TIMEOUT_MS = 5_000
// 令牌端点的超时：换令牌是一次登录里唯一要等对端处理的一次请求，给到 10 秒
export const OIDC_TOKEN_TIMEOUT_MS = 10_000

// OIDC / SSO 单点登录工具（平台蓝图 4.1 / N8-03）：
// 全部凭据仅从环境变量读取（绝不入库或进 JSON 配置文件），使用 PKCE (S256) + HMAC-SHA256 签名 state Cookie 防 CSRF，
// state Cookie 用过即清（回调处理完就删，进程内再记一层已消费，重放一律拒）。
// ID Token 强制验签（见 idToken.ts / oidcJwks.ts / oidcDiscovery.ts）：
// 拿不到 JWKS、验签不过一律不让登录；协议层的失败对外只回「企业登录暂时不可用」，具体原因进服务端日志（带追踪号）。
//
// 环境变量清单（全部可选，除注明外）：
// - OIDC_ISSUER_URL            签发方地址；配置了企业登录必须有它（与 OIDC_CLIENT_ID / OIDC_CLIENT_SECRET 一起构成 enabled）
// - OIDC_CLIENT_ID / OIDC_CLIENT_SECRET   客户端凭据（令牌端点认证用）
// - OIDC_PROVIDER_NAME         登录按钮上显示的提供方名称（可空，空时用通用叫法）
// - OIDC_REDIRECT_URI          回调地址（默认 ${PAYLOAD_SERVER_URL}/api/auth/oidc/callback）
// - OIDC_SCOPES                授权范围（默认 openid email profile）
// - OIDC_AUTO_PROVISION        'true' 时对没有匹配账号的企业身份自动建号（默认关）
// - OIDC_DEFAULT_ROLE          自动建号的默认角色编码（默认 user）
// - OIDC_AUTHORIZATION_ENDPOINT / OIDC_TOKEN_ENDPOINT / OIDC_USERINFO_ENDPOINT / OIDC_JWKS_URI
//                              显式端点；优先于发现文档。只允许 https（本机回环的 http 只在非生产或用例里放行）
// - OIDC_TOKEN_AUTH_METHOD     令牌端点的客户端认证：默认 basic（client_secret_basic，HTTP Basic 头），
//                              'post' 换成 client_secret_post（凭据放表单）；其它值按 basic 处理
// - OIDC_ID_TOKEN_ALGS         ID Token 允许的签名算法（逗号分隔），与默认清单 [RS256, PS256, ES256] 的交集，
//                              只能缩小不能放开；none 与 HS* 永远不在清单里
// - OIDC_TRUST_EMAIL           'true' 时这家提供方的邮箱一律当作已验证（有的提供方不带 email_verified，由运维确认后打开）
// - OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION  'true' 时未验证的邮箱也允许用来新建账号（默认不许；
//                              按邮箱关联已有账号永远要求已验证，没有例外开关）

export const OIDC_STATE_COOKIE = 'autobom-oidc-state'
// state Cookie 的 Path 限定在 OIDC 的两个路由下（login 设、callback 读与清），不随其它请求带出去
export const OIDC_STATE_COOKIE_PATH = '/api/auth/oidc'
// state Cookie 与 state 本身的有效期（秒）：走完一次企业登录用不了这么久
export const OIDC_STATE_MAX_AGE_SEC = 600

// 非生产环境放行回环地址上的 http（用例里的假提供方监听 127.0.0.1）。
// 生产环境永远是 false：http 的端点一律拒
export const oidcAllowLoopbackHttp = (env: Record<string, string | undefined> = process.env): boolean => env.NODE_ENV !== 'production'

export interface OidcConfig {
  enabled: boolean
  providerName: string
  issuerUrl: string
  authorizationEndpoint: string
  tokenEndpoint: string
  clientId: string
  clientSecret: string
  redirectUri: string
  scopes: string
  autoProvision: boolean
  defaultRoleCode: string
  /** 环境变量显式给的授权端点标记：resolveOidcRuntime 用它决定要不要去取发现文档 */
  authorizationEndpointFromEnv: boolean
  tokenEndpointFromEnv: boolean
  /** 环境变量 OIDC_JWKS_URI；空串表示要从发现文档取 */
  jwksUri: string
  /** 环境变量 OIDC_USERINFO_ENDPOINT；可为空（ID Token 带齐字段时用不到） */
  userinfoEndpoint: string
  /** 令牌端点的客户端认证方式：basic（默认）或 post */
  tokenAuthMethod: 'basic' | 'post'
  /** ID Token 允许的签名算法（默认与 OIDC_ID_TOKEN_ALGS 的交集，只能缩小） */
  idTokenAlgs: string[]
  /** 这家提供方的邮箱一律当作已验证（OIDC_TRUST_EMAIL） */
  trustEmail: boolean
  /** 未验证的邮箱也允许用来新建账号（OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION，默认不许） */
  allowUnverifiedEmailProvision: boolean
}

export const getOidcConfig = (env: Record<string, string | undefined> = process.env): OidcConfig => {
  const issuerUrl = (env.OIDC_ISSUER_URL || '').trim().replace(/\/+$/, '')
  const clientId = (env.OIDC_CLIENT_ID || '').trim()
  const clientSecret = (env.OIDC_CLIENT_SECRET || '').trim()
  const baseUrl = (env.PAYLOAD_SERVER_URL || 'http://localhost:3000').trim().replace(/\/+$/, '')
  const redirectUri = (env.OIDC_REDIRECT_URI || `${baseUrl}/api/auth/oidc/callback`).trim()
  const envAuthorizationEndpoint = (env.OIDC_AUTHORIZATION_ENDPOINT || '').trim()
  const envTokenEndpoint = (env.OIDC_TOKEN_ENDPOINT || '').trim()
  // 环境变量没给端点时的旧版回退（${issuer}/authorize、${issuer}/oauth/token）：
  // 只在发现文档也没有这两个字段时才用；resolveOidcRuntime 里按「显式配置 > 发现文档 > 旧版回退」取值
  const authorizationEndpoint = envAuthorizationEndpoint || (issuerUrl ? `${issuerUrl}/authorize` : '')
  const tokenEndpoint = envTokenEndpoint || (issuerUrl ? `${issuerUrl}/oauth/token` : '')
  const authMethodRaw = (env.OIDC_TOKEN_AUTH_METHOD || '').trim().toLowerCase()

  return {
    enabled: Boolean(issuerUrl && clientId && clientSecret),
    // 没配置名称时留空：登录页按当前语言显示通用的叫法（词典的 login.ssoDefault），不在这里写死某一种语言
    providerName: (env.OIDC_PROVIDER_NAME || '').trim(),
    issuerUrl,
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    clientSecret,
    redirectUri,
    scopes: (env.OIDC_SCOPES || 'openid email profile').trim(),
    autoProvision: env.OIDC_AUTO_PROVISION === 'true',
    defaultRoleCode: (env.OIDC_DEFAULT_ROLE || 'user').trim(),
    authorizationEndpointFromEnv: envAuthorizationEndpoint !== '',
    tokenEndpointFromEnv: envTokenEndpoint !== '',
    jwksUri: (env.OIDC_JWKS_URI || '').trim(),
    userinfoEndpoint: (env.OIDC_USERINFO_ENDPOINT || '').trim(),
    // 只认 'post'；写错值按默认的 basic 处理（宁可退回更常见的做法，也不拦死登录）
    tokenAuthMethod: authMethodRaw === 'post' ? 'post' : 'basic',
    idTokenAlgs: resolveAllowedIdTokenAlgs(env.OIDC_ID_TOKEN_ALGS),
    trustEmail: env.OIDC_TRUST_EMAIL === 'true',
    allowUnverifiedEmailProvision: env.OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION === 'true',
  }
}

export const createPkcePair = (): { codeVerifier: string; codeChallenge: string } => {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
  return { codeVerifier, codeChallenge }
}

export interface OidcStatePayload {
  state: string
  nonce: string
  codeVerifier: string
  nextPath: string
  exp: number // unix seconds
}

export const signOidcState = (payload: OidcStatePayload, secret: string): string => {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(`oidc-state:${encoded}`, 'utf8').digest('base64url')
  return `${encoded}.${sig}`
}

export const verifyOidcState = (token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): OidcStatePayload | null => {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [encoded, sig] = parts
  if (!encoded || !sig) return null
  const expected = createHmac('sha256', secret).update(`oidc-state:${encoded}`, 'utf8').digest('base64url')
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OidcStatePayload
    if (!parsed || typeof parsed.state !== 'string' || typeof parsed.nonce !== 'string') return null
    if (!Number.isFinite(parsed.exp) || parsed.exp < nowSec) return null
    return parsed
  } catch {
    return null
  }
}

// state 用过即清的第二层：Cookie 在回调响应里被删掉之后，浏览器不会重发；
// 但拿抓到的 Cookie 手工重放的请求签名仍然有效，这里在进程内再记一层「已消费」——
// 消费过一次的 state 再次出现一律拒（多实例部署时这一层只在同一进程内有效，Cookie 清除是主防线）。
// 只在 HMAC 校验通过之后消费；容量有上限，超出时先清过期的再清最旧的
const CONSUMED_STATE_TTL_MS = 15 * 60_000
const CONSUMED_STATE_MAX = 5_000
const consumedStates = new Map<string, number>()

export const consumeOidcState = (token: string, nowMs = Date.now()): boolean => {
  if (consumedStates.size > 0) {
    for (const [key, expiresAtMs] of consumedStates) {
      if (expiresAtMs <= nowMs) consumedStates.delete(key)
    }
  }
  if (consumedStates.size >= CONSUMED_STATE_MAX) {
    const oldest = [...consumedStates.entries()].sort((a, b) => a[1] - b[1]).slice(0, consumedStates.size - CONSUMED_STATE_MAX + 1)
    for (const [key] of oldest) consumedStates.delete(key)
  }
  const key = createHash('sha256').update(token, 'utf8').digest('hex')
  if (consumedStates.has(key)) return false
  consumedStates.set(key, nowMs + CONSUMED_STATE_TTL_MS)
  return true
}

export const clearOidcConsumedStates = (): void => {
  consumedStates.clear()
}

// state Cookie 的属性与 payload-token 同一套：HttpOnly、SameSite=Lax、生产加 Secure、Path 限定到 OIDC 路由
export const oidcCookieSecure = (env: Record<string, string | undefined> = process.env): boolean => env.NODE_ENV === 'production'

export const oidcStateCookieHeader = (value: string, secure: boolean): string =>
  `${OIDC_STATE_COOKIE}=${value}; Path=${OIDC_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${OIDC_STATE_MAX_AGE_SEC}${secure ? '; Secure' : ''}`

export const clearOidcStateCookieHeader = (secure: boolean): string =>
  `${OIDC_STATE_COOKIE}=; Path=${OIDC_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`

export const buildOidcAuthorizeUrl = (config: OidcConfig, params: { state: string; nonce: string; codeChallenge: string }): string => {
  const url = new URL(config.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', config.redirectUri)
  url.searchParams.set('scope', config.scopes)
  url.searchParams.set('state', params.state)
  url.searchParams.set('nonce', params.nonce)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

// 运行时端点：显式配置 > 发现文档 > 旧版回退（${issuer}/authorize、${issuer}/oauth/token）。
// 验签必需的 jwksUri 拿不到时整个登录链路 fail closed（抛 OidcProtocolError）
export interface OidcRuntimeEndpoints {
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string
  userinfoEndpoint?: string
  discoveryUsed: boolean
}

export interface OidcRuntimeResolutionOptions {
  allowLoopbackHttp: boolean
  fetchImpl?: OidcFetch
  /** 用例用：跳过发现文档（默认按需取） */
  skipDiscovery?: boolean
}

export const resolveOidcRuntime = async (config: OidcConfig, options: OidcRuntimeResolutionOptions): Promise<OidcRuntimeEndpoints> => {
  // 发现文档按需取：端点与 JWKS 都显式配置了就绕过它（部署不依赖发现文档也能用）
  const needsDiscovery = !options.skipDiscovery && (!config.jwksUri || !config.authorizationEndpointFromEnv || !config.tokenEndpointFromEnv)
  let discovery: OidcDiscoveryDocument | null = null
  let discoveryUsed = false
  if (needsDiscovery && config.issuerUrl) {
    try {
      discovery = await fetchOidcDiscovery(config.issuerUrl, { allowLoopbackHttp: options.allowLoopbackHttp, fetchImpl: options.fetchImpl })
      discoveryUsed = true
    } catch (error) {
      // 发现文档取不到不是最终失败：显式的端点与 JWKS 仍然可用（用例的既定行为）。
      // 真正的 fail closed 在下面：验签必需的 JWKS 既没显式配、发现文档又没给时，抛协议错误拦住登录
      void error
      discovery = null
    }
  }

  const pickEndpoint = (fromEnv: string, fromDiscovery: unknown, legacy: string, what: string): string => {
    const fromDiscoveryString = typeof fromDiscovery === 'string' && fromDiscovery.trim() !== '' ? fromDiscovery.trim() : ''
    const candidate = fromEnv || fromDiscoveryString || legacy
    if (!candidate) throw new OidcProtocolError('endpoint_missing', `拿不到 ${what}`)
    // 每个要用的端点都过 https 策略：http 只在回环 + 显式放行时可用
    assertAllowedOidcUrl(candidate, options.allowLoopbackHttp, what)
    return candidate
  }

  const authorizationEndpoint = pickEndpoint(
    config.authorizationEndpointFromEnv ? config.authorizationEndpoint : '',
    discovery?.authorization_endpoint,
    config.authorizationEndpoint,
    'authorization_endpoint',
  )
  const tokenEndpoint = pickEndpoint(
    config.tokenEndpointFromEnv ? config.tokenEndpoint : '',
    discovery?.token_endpoint,
    config.tokenEndpoint,
    'token_endpoint',
  )
  const discoveryJwks = typeof discovery?.jwks_uri === 'string' && discovery.jwks_uri.trim() !== '' ? discovery.jwks_uri.trim() : ''
  const jwksUri = config.jwksUri || discoveryJwks
  if (!jwksUri) {
    // 验签必需：没有 JWKS 就不验签，不验签就一律不让登录（fail closed）
    throw new OidcProtocolError('jwks_unavailable', '发现文档与环境变量都没有给出 jwks_uri')
  }
  assertAllowedOidcUrl(jwksUri, options.allowLoopbackHttp, 'jwks_uri')
  const discoveryUserinfo =
    typeof discovery?.userinfo_endpoint === 'string' && discovery.userinfo_endpoint.trim() !== '' ? discovery.userinfo_endpoint.trim() : ''
  const userinfoEndpointRaw = config.userinfoEndpoint || discoveryUserinfo
  const userinfoEndpoint = userinfoEndpointRaw ? assertAllowedOidcUrl(userinfoEndpointRaw, options.allowLoopbackHttp, 'userinfo_endpoint').toString() : undefined

  return { authorizationEndpoint, tokenEndpoint, jwksUri, userinfoEndpoint, discoveryUsed }
}

// 对外身份：身份域的 completeOidcLogin 以它为入参。subject 是 users.oidc_subject 的存值（${iss}|${sub}）
export interface OidcLoginIdentity {
  provider: 'oidc'
  subject: string
  email: string | null
  emailVerified: boolean
  name?: string
}

// 验签 + 声明校验（带 JWKS 取数与未知 kid 重取）。验签不过、JWKS 拿不到一律抛 OidcProtocolError（fail closed）
export const verifyOidcIdTokenWithProvider = async (
  config: OidcConfig,
  runtime: Pick<OidcRuntimeEndpoints, 'jwksUri'>,
  idToken: string,
  input: { nonce: string; nowSec?: number; allowLoopbackHttp: boolean; fetchImpl?: OidcFetch },
) => {
  const loadKeys = (force: boolean) =>
    fetchOidcJwks(runtime.jwksUri, { allowLoopbackHttp: input.allowLoopbackHttp, fetchImpl: input.fetchImpl, force })
  return verifyOidcIdToken(idToken, {
    issuerUrl: config.issuerUrl,
    clientId: config.clientId,
    nonce: input.nonce,
    allowedAlgs: config.idTokenAlgs,
    nowSec: input.nowSec,
    resolveKey: async (kid, alg) => {
      const selected = selectOidcSigningKey(await loadKeys(false), { kid, alg })
      if (selected) return selected
      // 不认识的 kid：JWKS 可能刚轮换过，强制重取一次再挑
      const refreshed = selectOidcSigningKey(await loadKeys(true), { kid, alg })
      if (refreshed) return refreshed
      throw new OidcProtocolError('jwks_unknown_kid', `kid=${String(kid ?? '')} 重取 JWKS 后仍然找不到可用的公钥`)
    },
  })
}

export interface OidcTokenIdentityFields {
  sub: string
  email?: unknown
  email_verified?: unknown
  name?: unknown
}

// 从 ID Token（缺字段时辅以 userinfo）整理出交给身份域的身份。
// email 只有在确认已验证时才标 emailVerified——按邮箱关联已有账号永远要求已验证：
// 有的企业身份提供方允许用户自己填没验证过的邮箱，不看这个标记就能用别人的邮箱登进别人的账号。
// OIDC_TRUST_EMAIL=true 时整家提供方的邮箱都当作已验证；userinfo 在 email 或 email_verified 缺失时才取
// （返回的 sub 必须等于 ID Token 的 sub，不等按协议失败拒掉；userinfo 取不到不致命，只是拿不到邮箱）
export const collectOidcIdentity = async (
  input: {
    claims: OidcTokenIdentityFields
    subjectKey: string
    accessToken?: string
    userinfoEndpoint?: string
    trustEmail: boolean
    allowLoopbackHttp: boolean
    fetchImpl?: OidcFetch
  },
): Promise<OidcLoginIdentity> => {
  const claims = input.claims
  const emailOf = (value: unknown): string | null => {
    if (typeof value !== 'string' || value.trim() === '') return null
    return value.trim().toLowerCase()
  }
  const nameOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)

  let email = emailOf(claims.email)
  let emailVerifiedRaw = claims.email_verified === true
  let name = nameOf(claims.name)

  const needsUserinfo = (email === null || claims.email_verified === undefined) && Boolean(input.accessToken) && Boolean(input.userinfoEndpoint)
  if (needsUserinfo) {
    const doFetch = input.fetchImpl ?? defaultOidcFetch
    try {
      const response = await doFetch(input.userinfoEndpoint!, {
        method: 'GET',
        headers: { authorization: `Bearer ${String(input.accessToken)}`, accept: 'application/json' },
        signal: oidcTimeoutSignal(OIDC_USERINFO_TIMEOUT_MS),
      })
      if (!response.ok) throw new OidcProtocolError('userinfo_invalid', `userinfo 返回 HTTP ${response.status}`)
      const data = (await response.json()) as OidcTokenIdentityFields
      if (typeof data !== 'object' || data === null) throw new OidcProtocolError('userinfo_invalid', 'userinfo 不是 JSON 对象')
      if (typeof data.sub !== 'string' || data.sub !== claims.sub) {
        // userinfo 的 sub 与 ID Token 的 sub 对不上：令牌与 userinfo 不是同一个主体，一律拒
        throw new OidcProtocolError('userinfo_sub_mismatch')
      }
      email = email ?? emailOf(data.email)
      if (claims.email_verified === undefined && typeof data.email_verified === 'boolean') emailVerifiedRaw = data.email_verified === true
      name = name ?? nameOf(data.name)
    } catch (error) {
      // sub 不一致必须拦住；其余（网络失败、HTTP 错误、解析失败）只降级为「拿不到邮箱」，不放过断言
      if (error instanceof OidcProtocolError && error.reason === 'userinfo_sub_mismatch') throw error
      console.warn('[oidc] userinfo 取数失败，仅按 ID Token 的声明继续')
    }
  }

  return {
    provider: 'oidc',
    subject: input.subjectKey,
    email,
    // trustEmail 是运维显式确认的「这家提供方的邮箱一律已验证」；标记为 true（或打开 trustEmail）才允许按邮箱关联
    emailVerified: emailVerifiedRaw || input.trustEmail,
    name,
  }
}

// 令牌端点换令牌：客户端认证默认 client_secret_basic（HTTP Basic 头），OIDC_TOKEN_AUTH_METHOD=post 换成 client_secret_post。
// 请求带 redirect_uri 与 code_verifier（PKCE）；响应必须有 id_token。端点只允许 https（回环例外见上方说明）
export const exchangeOidcCode = async (
  config: OidcConfig,
  input: { code: string; codeVerifier: string },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch },
): Promise<{ idToken: string; accessToken?: string }> => {
  assertAllowedOidcUrl(config.tokenEndpoint, options.allowLoopbackHttp, 'token_endpoint')
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: config.redirectUri,
    code_verifier: input.codeVerifier,
  })
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (config.tokenAuthMethod === 'post') {
    // client_secret_post：凭据放表单
    form.set('client_id', config.clientId)
    form.set('client_secret', config.clientSecret)
  } else {
    // client_secret_basic：凭据放 Basic 头（RFC 6749 附录 B：先按 application/x-www-form-urlencoded 编码再 Base64）
    const credentials = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`
    headers.authorization = `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`
  }
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    // 令牌端点也要有超时：对端不回话时不让这一次登录一直挂着
    response = await doFetch(config.tokenEndpoint, { method: 'POST', headers, body: form.toString(), signal: oidcTimeoutSignal(OIDC_TOKEN_TIMEOUT_MS) })
  } catch {
    throw new OidcProtocolError('token_exchange_failed', '令牌端点请求失败')
  }
  if (!response.ok) throw new OidcProtocolError('token_exchange_failed', `令牌端点返回 HTTP ${response.status}`)
  let data: { id_token?: unknown; access_token?: unknown }
  try {
    data = (await response.json()) as { id_token?: unknown; access_token?: unknown }
  } catch {
    throw new OidcProtocolError('token_exchange_failed', '令牌端点的响应不是合法的 JSON')
  }
  if (typeof data.id_token !== 'string' || data.id_token === '') {
    // 没有令牌就没得验：fail closed
    throw new OidcProtocolError('token_exchange_failed', 'OIDC 提供方未返回 id_token')
  }
  return {
    idToken: data.id_token,
    accessToken: typeof data.access_token === 'string' && data.access_token !== '' ? data.access_token : undefined,
  }
}

export type OidcReadinessReason = 'not_configured' | 'config_invalid' | 'insecure_endpoint' | 'keys_unavailable'

export interface OidcReadiness {
  ready: boolean
  reason?: OidcReadinessReason
}

// 配置是否齐备（登录页凭它决定要不要显示企业登录按钮）：
// - not_configured：签发方 / 客户端凭据没配齐（enabled 为 false）
// - config_invalid：OIDC_ID_TOKEN_ALGS 把允许清单缩成了空（每个令牌都会被拒）
// - insecure_endpoint：显式配置的端点不合 https 策略（非回环的 http）
// - keys_unavailable：验签用的 JWKS 拿不到——环境变量没配 OIDC_JWKS_URI 且发现文档（probe 时实取）也没有或取不到
// 不回任何地址与密钥，只回原因类别。probe=false 时跳过发现文档探测（无法静态判断 JWKS 时按 ready 处理，
// 真正的拦截在登录运行时）；status 接口固定 probe=true
export const oidcReadiness = async (
  config: OidcConfig,
  options: { probe: boolean; allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; nowMs?: number },
): Promise<OidcReadiness> => {
  if (!config.enabled) return { ready: false, reason: 'not_configured' }
  if (config.idTokenAlgs.length === 0) return { ready: false, reason: 'config_invalid' }
  for (const url of [config.authorizationEndpoint, config.tokenEndpoint, config.jwksUri, config.userinfoEndpoint]) {
    if (url !== '' && !isAllowedOidcUrl(url, options.allowLoopbackHttp)) return { ready: false, reason: 'insecure_endpoint' }
  }
  if (config.jwksUri === '' && options.probe) {
    try {
      const discovery = await fetchOidcDiscovery(config.issuerUrl, { allowLoopbackHttp: options.allowLoopbackHttp, fetchImpl: options.fetchImpl, nowMs: options.nowMs })
      const jwks = typeof discovery.jwks_uri === 'string' ? discovery.jwks_uri.trim() : ''
      if (jwks === '' || !isAllowedOidcUrl(jwks, options.allowLoopbackHttp)) return { ready: false, reason: 'keys_unavailable' }
    } catch {
      return { ready: false, reason: 'keys_unavailable' }
    }
  }
  return { ready: true }
}

// 协议层的公共出口（路由从这里拿错误类型、通用文案与「已经算好的失败」）
export { OIDC_PROVIDER_UNAVAILABLE_MESSAGE, OidcProtocolError, oidcProtocolFailure, normalizeOidcIssuer, resolveAllowedIdTokenAlgs }
export type { OidcFetch }
