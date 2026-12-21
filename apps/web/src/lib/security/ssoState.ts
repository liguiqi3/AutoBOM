import { createHmac, timingSafeEqual } from 'node:crypto'

import { consumeOidcState, oidcCookieSecure } from './oidc'

// 企业登录（可配置的那几家，/api/auth/sso/*）的发起 → 回调之间的状态 Cookie。
// 签名与校验跟 OIDC 那一套同一个办法（HMAC-SHA256，密钥是 payload.secret），但 HMAC 的上下文串不同（sso-state:）：
// OIDC 的 state Cookie 拿到 sso 回调上验不过，反过来也一样——两条路的状态不会互相顶替。
// 「已消费」名单直接复用 consumeOidcState（按整串令牌的哈希记，两套状态共用一个黑名单，谁都不能用第二次）。
//
// Cookie 的属性与 OIDC 同一套：HttpOnly、SameSite=Lax、生产加 Secure、Path 限定在 /api/auth/sso、10 分钟有效、
// 回调处理完（成功、失败、协议层拒绝）就在响应里删掉。

export const SSO_STATE_COOKIE = 'autobom-sso-state'
export const SSO_STATE_COOKIE_PATH = '/api/auth/sso'
export const SSO_STATE_MAX_AGE_SEC = 600

// 发起 → 回调之间要记住的东西。全部装在签名的 Cookie 里（HttpOnly + HMAC），浏览器与服务端之外没有人能改：
//   providerSlug        这一次流程属于哪家提供方（回调时必须与地址上的一致，跨提供方重放一律拒）
//   mode                login = 登录；link = 已登录的人关联外部身份（userId 是发起关联的人）
//   state               传给提供方、回调时原样带回来的随机值
//   nonce               OIDC 的 ID Token 要回验的随机值（oauth2 / oauth1 不用）
//   codeVerifier        OAuth 2 PKCE 的验证串
//   requestToken / requestTokenSecret  OAuth 1.0a 的临时令牌对（临时令牌的秘密绑回发起登录的这个浏览器）
//   nextPath            登录成功后要回去的站内地址（发起前已按 safeNextPath 过滤）
export interface SsoStatePayload {
  providerSlug: string
  mode: 'login' | 'link'
  userId?: string
  state: string
  nonce?: string
  codeVerifier?: string
  requestToken?: string
  requestTokenSecret?: string
  nextPath: string
  exp: number // unix seconds
}

const sign = (encoded: string, secret: string): string => createHmac('sha256', secret).update(`sso-state:${encoded}`, 'utf8').digest('base64url')

export const signSsoState = (payload: SsoStatePayload, secret: string): string => {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${encoded}.${sign(encoded, secret)}`
}

export const verifySsoState = (token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): SsoStatePayload | null => {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [encoded, sig] = parts
  if (!encoded || !sig) return null
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(sign(encoded, secret), 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SsoStatePayload
    if (!parsed || typeof parsed.providerSlug !== 'string' || typeof parsed.state !== 'string') return null
    if (parsed.mode !== 'login' && parsed.mode !== 'link') return null
    if (parsed.mode === 'link' && typeof parsed.userId !== 'string') return null
    if (!Number.isFinite(parsed.exp) || parsed.exp < nowSec) return null
    return parsed
  } catch {
    return null
  }
}

// state 用过即拒的第二层：与 OIDC 共用同一个「已消费」名单（签名校验通过之后才消费——
// 伪造的 Cookie 不占名额；细节见 oidc.ts 的 consumeOidcState）
export const consumeSsoState = (token: string): boolean => consumeOidcState(token)

// Cookie 的属性与 OIDC 的 state Cookie 同一套；secure 的取法也一致（生产 true）
export const ssoStateCookieHeader = (value: string, secure: boolean): string =>
  `${SSO_STATE_COOKIE}=${value}; Path=${SSO_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${SSO_STATE_MAX_AGE_SEC}${secure ? '; Secure' : ''}`

export const clearSsoStateCookieHeader = (secure: boolean): string =>
  `${SSO_STATE_COOKIE}=; Path=${SSO_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`

export const ssoCookieSecure = oidcCookieSecure

// 从 Cookie 头里取一个值（回调时用；OIDC 的回调路由里有同款，这里复制一份小的以保持协议文件互不依赖）
export const readRequestCookie = (cookieHeader: string | null, name: string): string | null => {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim()
  }
  return null
}
