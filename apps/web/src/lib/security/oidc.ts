import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// OIDC / SSO 单点登录工具（平台蓝图 4.1 / N8-03）：
// 全部凭据仅从环境变量读取（绝不入库或进 JSON 配置文件），使用 PKCE (S256) + HMAC-SHA256 签名 state Cookie 防 CSRF 与重放。

export const OIDC_STATE_COOKIE = 'autobom-oidc-state'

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
}

export const getOidcConfig = (env: Record<string, string | undefined> = process.env): OidcConfig => {
  const issuerUrl = (env.OIDC_ISSUER_URL || '').trim().replace(/\/+$/, '')
  const clientId = (env.OIDC_CLIENT_ID || '').trim()
  const clientSecret = (env.OIDC_CLIENT_SECRET || '').trim()
  const baseUrl = (env.PAYLOAD_SERVER_URL || 'http://localhost:3000').trim().replace(/\/+$/, '')
  const redirectUri = (env.OIDC_REDIRECT_URI || `${baseUrl}/api/auth/oidc/callback`).trim()
  const authorizationEndpoint = (env.OIDC_AUTHORIZATION_ENDPOINT || (issuerUrl ? `${issuerUrl}/authorize` : '')).trim()
  const tokenEndpoint = (env.OIDC_TOKEN_ENDPOINT || (issuerUrl ? `${issuerUrl}/oauth/token` : '')).trim()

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

export interface ValidatedOidcClaims {
  iss: string
  sub: string
  email: string
  name?: string
  subjectKey: string
}

export const parseAndValidateIdTokenClaims = (
  idToken: string,
  expected: { issuerUrl: string; clientId: string; nonce: string; nowSec?: number },
): ValidatedOidcClaims => {
  const segments = idToken.split('.')
  if (segments.length < 2) throw new Error('ID Token 格式无效。')
  let claims: Record<string, unknown>
  try {
    claims = JSON.parse(Buffer.from(segments[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    throw new Error('ID Token 载荷解析失败。')
  }

  const iss = String(claims.iss || '').replace(/\/+$/, '')
  const expectedIss = expected.issuerUrl.replace(/\/+$/, '')
  if (!iss || iss !== expectedIss) throw new Error('OIDC 签发方 (iss) 不匹配。')

  const aud = claims.aud
  const audMatch = Array.isArray(aud) ? aud.includes(expected.clientId) : aud === expected.clientId
  if (!audMatch) throw new Error('OIDC 受众 (aud) 不匹配。')

  const nowSec = expected.nowSec ?? Math.floor(Date.now() / 1000)
  const exp = Number(claims.exp || 0)
  if (!Number.isFinite(exp) || exp <= nowSec) throw new Error('OIDC ID Token 已过期。')

  if (String(claims.nonce || '') !== expected.nonce) throw new Error('OIDC nonce 校验失败。')

  const sub = String(claims.sub || '').trim()
  const email = String(claims.email || '').trim().toLowerCase()
  if (!sub || !email) throw new Error('OIDC 身份断言缺少 sub 或 email 字段。')

  return {
    iss,
    sub,
    email,
    name: typeof claims.name === 'string' ? claims.name : undefined,
    subjectKey: `${iss}|${sub}`,
  }
}

export type OidcFetch = (input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export const exchangeOidcCode = async (
  config: OidcConfig,
  input: { code: string; codeVerifier: string; fetchImpl?: OidcFetch },
): Promise<{ idToken: string; accessToken?: string }> => {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code_verifier: input.codeVerifier,
  })
  const fn: OidcFetch =
    input.fetchImpl ||
    (async (u, init) => {
      const res = await fetch(u, init)
      return { ok: res.ok, status: res.status, json: () => res.json() }
    })
  const res = await fn(config.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  if (!res.ok) throw new Error(`OIDC 令牌交换失败（HTTP ${res.status}）。`)
  const data = (await res.json()) as { id_token?: string; access_token?: string }
  if (!data.id_token) throw new Error('OIDC 提供方未返回 id_token。')
  return { idToken: data.id_token, accessToken: data.access_token }
}
