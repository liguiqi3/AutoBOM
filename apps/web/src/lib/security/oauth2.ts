import {
  assertAllowedOidcUrl,
  defaultOidcFetch,
  OidcProtocolError,
  oidcTimeoutSignal,
  type OidcFetch,
} from './oidcProtocol'
import { createPkcePair, OIDC_TOKEN_TIMEOUT_MS, OIDC_USERINFO_TIMEOUT_MS } from './oidc'

// OAuth 2 协议层（授权码 + PKCE，RFC 6749 / 7636）：给后台配置的那几家通用提供方用。
// 零外部依赖：取数用全局 fetch（可注入替身），超时用 AbortController，https 策略与 OIDC 同一套公共件
// （lib/security/oidcProtocol.ts：只允许 https，本机回环的 http 只在显式放行时可用，失败一律 OidcProtocolError）。
//
// 与 OIDC 的差别：通用的 OAuth 2 没有 ID Token，也没有「邮箱已验证」的规范声明——
// 拿不拿邮箱去关联已有账号，由提供方配置的 linkByEmail / trustEmail 与用户信息里映射出的已验证标记共同决定
// （判定在身份域的 completeSsoLogin；这里只如实整理出 email 与 emailVerified）。

export type { OidcFetch }
export { createPkcePair }

// 授权地址：response_type=code、client_id、redirect_uri、scope、state；usePkce 时再带 code_challenge（S256）。
// 授权地址同样过 https 策略：浏览器要被送去 https 的地址，http 的在发起前就拒掉
export const buildOAuth2AuthorizeUrl = (
  input: { authorizationEndpoint: string; clientId: string; redirectUri: string; scopes: string; usePkce: boolean },
  params: { state: string; codeChallenge?: string },
  options: { allowLoopbackHttp: boolean },
): string => {
  const endpoint = assertAllowedOidcUrl(input.authorizationEndpoint, options.allowLoopbackHttp, 'authorization endpoint')
  endpoint.searchParams.set('response_type', 'code')
  endpoint.searchParams.set('client_id', input.clientId)
  endpoint.searchParams.set('redirect_uri', input.redirectUri)
  if (input.scopes !== '') endpoint.searchParams.set('scope', input.scopes)
  endpoint.searchParams.set('state', params.state)
  if (input.usePkce && params.codeChallenge) {
    endpoint.searchParams.set('code_challenge', params.codeChallenge)
    endpoint.searchParams.set('code_challenge_method', 'S256')
  }
  return endpoint.toString()
}

export interface OAuth2TokenResult {
  accessToken: string
  /** 有些提供方在令牌响应里带 id_token（OIDC 兼容）；不带时按 userinfo 的路子取身份 */
  idToken?: string
}

// 令牌端点换令牌：grant_type=authorization_code，客户端认证 client_secret_basic（默认，HTTP Basic 头，
// 凭据按 RFC 6749 附录 B 先做表单编码再 Base64）或 client_secret_post（凭据放表单）。
// 带 PKCE 时附 code_verifier；redirect_uri 必须与授权时一致。响应必须有 access_token，没有就 fail closed
export const exchangeOAuth2Code = async (
  input: {
    tokenEndpoint: string
    clientId: string
    clientSecret: string
    tokenAuthMethod: 'basic' | 'post'
    redirectUri: string
    code: string
    codeVerifier?: string
  },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number },
): Promise<OAuth2TokenResult> => {
  assertAllowedOidcUrl(input.tokenEndpoint, options.allowLoopbackHttp, 'token endpoint')
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
  })
  if (input.codeVerifier) form.set('code_verifier', input.codeVerifier)
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (input.tokenAuthMethod === 'post') {
    form.set('client_id', input.clientId)
    form.set('client_secret', input.clientSecret)
  } else {
    const credentials = `${encodeURIComponent(input.clientId)}:${encodeURIComponent(input.clientSecret)}`
    headers.authorization = `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`
  }
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    response = await doFetch(input.tokenEndpoint, {
      method: 'POST',
      headers,
      body: form.toString(),
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_TOKEN_TIMEOUT_MS),
    })
  } catch {
    throw new OidcProtocolError('token_exchange_failed', '令牌端点请求失败')
  }
  if (!response.ok) throw new OidcProtocolError('token_exchange_failed', `令牌端点返回 HTTP ${response.status}`)
  let data: { access_token?: unknown; id_token?: unknown }
  try {
    data = (await response.json()) as { access_token?: unknown; id_token?: unknown }
  } catch {
    throw new OidcProtocolError('token_exchange_failed', '令牌端点的响应不是合法的 JSON')
  }
  if (typeof data.access_token !== 'string' || data.access_token === '') {
    throw new OidcProtocolError('token_exchange_failed', '提供方未返回 access_token')
  }
  return {
    accessToken: data.access_token,
    idToken: typeof data.id_token === 'string' && data.id_token !== '' ? data.id_token : undefined,
  }
}

// 取用户信息：Bearer 访问令牌；响应必须是 JSON 对象。sub 的核对在这里做不了（没有 ID Token 可对），
// 由字段映射与身份域把关
export const fetchOAuth2Userinfo = async (
  input: { userinfoEndpoint: string; accessToken: string },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number },
): Promise<Record<string, unknown>> => {
  assertAllowedOidcUrl(input.userinfoEndpoint, options.allowLoopbackHttp, 'user info endpoint')
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    response = await doFetch(input.userinfoEndpoint, {
      method: 'GET',
      headers: { authorization: `Bearer ${input.accessToken}`, accept: 'application/json' },
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_USERINFO_TIMEOUT_MS),
    })
  } catch {
    throw new OidcProtocolError('userinfo_invalid', '用户信息端点请求失败')
  }
  if (!response.ok) throw new OidcProtocolError('userinfo_invalid', `用户信息端点返回 HTTP ${response.status}`)
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new OidcProtocolError('userinfo_invalid', '用户信息端点的响应不是合法的 JSON')
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new OidcProtocolError('userinfo_invalid', '用户信息不是 JSON 对象')
  }
  return data as Record<string, unknown>
}

// 整理好的对外身份：身份域的 completeSsoLogin 以它为入参
export interface OAuth2Identity {
  providerSlug: string
  subject: string
  email: string | null
  emailVerified: boolean
  name?: string
}

export interface OAuth2FieldMapping {
  subject: string
  email: string
  emailVerified: string
  name: string
  username: string
}

const stringField = (raw: Record<string, unknown>, field: string): string | null => {
  const value = raw[field]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

// 字段映射：把用户信息整理成身份。subject（唯一标识）取不到 → 协议失败，不让登录：
// 没有它既关联不了账号也建不了号，放行等于给一个空身份发会话。
// email 归一小写；emailVerified 只有映射的已验证字段取到 true（或运维以 trustEmail 显式确认）才算——
// 与 OIDC 同一条规矩：未验证的邮箱不能拿去关联别人的账号
export const mapOAuth2Identity = (
  raw: Record<string, unknown>,
  input: { providerSlug: string; mapping: OAuth2FieldMapping; trustEmail: boolean },
): OAuth2Identity => {
  const subject = stringField(raw, input.mapping.subject)
  if (!subject) {
    throw new OidcProtocolError(
      'identity_subject_missing',
      `用户信息里映射为身份标识的字段（${input.mapping.subject}）取不到值`,
    )
  }
  const email = stringField(raw, input.mapping.email)
  const emailVerifiedClaim = raw[input.mapping.emailVerified] === true
  const name = stringField(raw, input.mapping.name) ?? stringField(raw, input.mapping.username) ?? undefined
  return {
    providerSlug: input.providerSlug,
    subject,
    email: email === null ? null : email.toLowerCase(),
    // trustEmail 是运维显式确认的「这家提供方的邮箱一律已验证」
    emailVerified: emailVerifiedClaim || input.trustEmail,
    name: name === undefined || name === '' ? undefined : name,
  }
}
