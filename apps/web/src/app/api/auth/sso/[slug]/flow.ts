import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import type { Payload } from 'payload'

import { safeNextPath } from '@/lib/auth/nextPath'
import type { Locale } from '@/i18n/config'
import {
  buildOAuth1AuthorizeUrl,
  exchangeOAuth1AccessToken,
  fetchOAuth1RequestToken,
  fetchOAuth1Userinfo,
  type OAuth1Credentials,
  type OAuth1EndpointSet,
} from '@/lib/security/oauth1'
import { buildOAuth2AuthorizeUrl, exchangeOAuth2Code, fetchOAuth2Userinfo, mapOAuth2Identity } from '@/lib/security/oauth2'
import {
  buildOidcAuthorizeUrl,
  collectOidcIdentity,
  createPkcePair,
  exchangeOidcCode,
  getOidcConfig,
  oidcAllowLoopbackHttp,
  OidcProtocolError,
  resolveAllowedIdTokenAlgs,
  resolveOidcRuntime,
  verifyOidcIdTokenWithProvider,
  type OidcConfig,
} from '@/lib/security/oidc'
import {
  clearSsoStateCookieHeader,
  consumeSsoState,
  readRequestCookie,
  ssoCookieSecure,
  ssoStateCookieHeader,
  signSsoState,
  verifySsoState,
  SSO_STATE_COOKIE,
  type SsoStatePayload,
} from '@/lib/security/ssoState'
import { jsonError } from '@/lib/utils/http'
import { completeSsoLogin, linkSsoIdentityToUser, resolveEnabledSsoProvider, roleIdByCode, type SsoProviderRecord } from '@/modules/identity'

// /api/auth/sso/[slug] 的发起与回调两个方向的公共流程。路由处理函数保持薄：
// 它们只取参数、做限流，把这两段交给这里。
//
// 发起（login 与 link 共用）：按 slug 解析启用的提供方 → 生成 state（link 模式记下发起的人）→
// OAuth 2 生成 PKCE 对、OAuth 1.0a 先取临时令牌、集合里的 OIDC 先解析端点与 JWKS →
// 状态装进签名 Cookie（HttpOnly；临时令牌的秘密只活在这枚 Cookie 里，绑回发起登录的那个浏览器）→ 302 到提供方。
// slug=oidc 是内置的那一家：两个方向都转到环境变量配置与 /api/auth/oidc/* 的既有路由（它们保持原样可用）。
// 回调：核签名 Cookie 与 state（用过即拒）→ 按类型换令牌、取身份 → 登录（completeSsoLogin）或关联
// （linkSsoIdentityToUser）→ 清 Cookie、种会话 Cookie、回到 nextPath。
// 协议层的失败（OidcProtocolError）由路由按 oidcProtocolFailure 渲染：503、通用文案、带追踪号的日志；
// 其余回给调用方的拒绝经 jsonError（按请求的语言取词，词典里收了译文）。

const DEFAULT_NEXT = '/dashboard'
const LINK_DONE_PATH = '/account/security'

// 回调地址：发起与回调必须一致（OAuth 2 的 redirect_uri 校验、OAuth 1.0a 的 oauth_callback）。
// 优先取 PAYLOAD_SERVER_URL（反向代理后面的部署里，应用看到的 origin 不是对外的地址），没配就用请求的 origin。
// 反代后面又没配这个变量时，回调地址会写成应用看到的内部 origin，提供方会拒 redirect_uri——失败是显式的
// （协议层拒绝，不会静默走错）：部署文档要把「后台配的每一家提供方都以 PAYLOAD_SERVER_URL 为回调地址的基准」写明
export const ssoCallbackUrl = (request: Request, slug: string): string => {
  const baseUrl = (process.env.PAYLOAD_SERVER_URL || new URL(request.url).origin).replace(/\/+$/, '')
  return `${baseUrl}/api/auth/sso/${slug}/callback`
}

export interface SsoFlowStartInput {
  slug: string
  mode: 'login' | 'link'
  userId?: string
  rawNext: string | null
}

// 发起：返回 302 响应（带着 Set-Cookie）或 null（调用方按「未启用这家提供方」回 404）。
// 协议层的失败（https 策略、临时令牌取不到、发现文档与 JWKS 拿不到）抛 OidcProtocolError，由路由渲染
export const startSsoFlow = async (payload: Payload, request: Request, input: SsoFlowStartInput): Promise<Response | null> => {
  const provider = await resolveEnabledSsoProvider(payload, input.slug)
  if (!provider) return null
  const nextPath = safeNextPath(input.rawNext) || DEFAULT_NEXT
  const state = randomBytes(16).toString('hex')
  const allowLoopbackHttp = oidcAllowLoopbackHttp()
  const secure = ssoCookieSecure()

  const cookiePayload: SsoStatePayload = {
    providerSlug: input.slug,
    mode: input.mode,
    state,
    nextPath,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...(input.mode === 'link' && input.userId ? { userId: input.userId } : {}),
  }

  let authorizeUrl: string
  if (provider.kind === 'oauth2') {
    const { codeVerifier, codeChallenge } = createPkcePair()
    authorizeUrl = buildOAuth2AuthorizeUrl(
      {
        authorizationEndpoint: provider.authorizationEndpoint,
        clientId: provider.clientId,
        redirectUri: ssoCallbackUrl(request, input.slug),
        scopes: provider.scopes,
        usePkce: provider.usePkce,
      },
      { state, codeChallenge: provider.usePkce ? codeChallenge : undefined },
      { allowLoopbackHttp },
    )
    cookiePayload.codeVerifier = codeVerifier
  } else if (provider.kind === 'oauth1') {
    // 临时令牌先取（oauth_callback 签名在内）：秘密放签名 Cookie，绑定回发起登录的这个浏览器
    const tokens = await fetchOAuth1RequestToken(
      { requestTokenEndpoint: oauth1Endpoints(provider).requestTokenEndpoint },
      oauth1Credentials(provider),
      { callbackUrl: ssoCallbackUrl(request, input.slug) },
      { allowLoopbackHttp },
    )
    authorizeUrl = buildOAuth1AuthorizeUrl(provider.authorizationEndpoint, { requestToken: tokens.token }, { allowLoopbackHttp })
    cookiePayload.requestToken = tokens.token
    cookiePayload.requestTokenSecret = tokens.tokenSecret
  } else {
    // 集合里配置的 OIDC：与内置那一家同一套协议层（发现文档、强制验签）。发起前就解析端点与 JWKS，
    // 配置不齐在这里按协议失败拦下，免得走完企业登录、回到回调时才被打回
    const oidcConfig = oidcConfigFromProvider(provider, input.slug, ssoCallbackUrl(request, input.slug))
    const runtime = await resolveOidcRuntime(oidcConfig, { allowLoopbackHttp })
    const nonce = randomBytes(16).toString('hex')
    const { codeVerifier, codeChallenge } = createPkcePair()
    authorizeUrl = buildOidcAuthorizeUrl({ ...oidcConfig, authorizationEndpoint: runtime.authorizationEndpoint }, { state, nonce, codeChallenge })
    cookiePayload.nonce = nonce
    cookiePayload.codeVerifier = codeVerifier
  }

  const signed = signSsoState(cookiePayload, payload.secret)
  return NextResponse.redirect(authorizeUrl, {
    headers: { 'Set-Cookie': ssoStateCookieHeader(signed, secure) },
  })
}

// OAuth 1.0a 的端点与凭据：从归一化的提供方记录里拼出来
const oauth1Endpoints = (provider: SsoProviderRecord): OAuth1EndpointSet => ({
  requestTokenEndpoint: provider.requestTokenEndpoint,
  accessTokenEndpoint: provider.accessTokenEndpoint,
  userinfoEndpoint: provider.userinfoEndpoint,
})

export const oauth1Credentials = (provider: SsoProviderRecord): OAuth1Credentials => ({
  clientId: provider.clientId,
  signatureMethod: provider.signatureMethod,
  clientSecret: provider.clientSecret,
  rsaPrivateKeyPem: provider.rsaPrivateKeyPem,
})

// 集合里的 OIDC 提供方 → OIDC 协议层认的配置形状（resolveOidcRuntime / 验签 / 令牌交换共用）。
// redirectUri 用发起时传进来的同一个地址（发起与回调必须一致）
export const oidcConfigFromProvider = (provider: SsoProviderRecord, slug: string, redirectUri: string): OidcConfig => ({
  enabled: true,
  providerName: provider.name,
  issuerUrl: provider.issuerUrl,
  authorizationEndpoint: provider.authorizationEndpoint || (provider.issuerUrl ? `${provider.issuerUrl}/authorize` : ''),
  tokenEndpoint: provider.tokenEndpoint || (provider.issuerUrl ? `${provider.issuerUrl}/oauth/token` : ''),
  clientId: provider.clientId,
  clientSecret: provider.clientSecret ?? '',
  redirectUri,
  scopes: provider.scopes,
  autoProvision: provider.autoProvision,
  defaultRoleCode: 'user',
  authorizationEndpointFromEnv: provider.authorizationEndpoint !== '',
  tokenEndpointFromEnv: provider.tokenEndpoint !== '',
  jwksUri: provider.jwksUri,
  userinfoEndpoint: provider.userinfoEndpoint,
  tokenAuthMethod: provider.tokenAuthMethod,
  // ID Token 的允许算法用默认清单（RS256 / PS256 / ES256；none 与 HS* 永远不在）——集合里不开放这个配置
  idTokenAlgs: resolveAllowedIdTokenAlgs(undefined),
  trustEmail: provider.trustEmail,
  // 集合提供方的 autoProvision 本身就是显式选择，未验证邮箱建出来的账号不标已验证
  allowUnverifiedEmailProvision: true,
})

export interface SsoFlowCallbackInput {
  slug: string
  locale?: Locale
}

// 回调：返回给路由的响应（成功 302、失败是 jsonError 渲染过的 Response）
export const finishSsoFlow = async (payload: Payload, request: Request, input: SsoFlowCallbackInput): Promise<Response> => {
  const secure = ssoCookieSecure()
  // 状态 Cookie 用过即清：每一条响应（成功、失败、协议层拒绝）都带上删除的头
  const clearStateCookie = { 'Set-Cookie': clearSsoStateCookieHeader(secure) }
  const fail = async (message: string, status: number): Promise<Response> => jsonError(message, status, undefined, input.locale, { headers: clearStateCookie })
  const url = new URL(request.url)

  const rawCookie = readRequestCookie(request.headers.get('cookie'), SSO_STATE_COOKIE)
  const verified = rawCookie ? verifySsoState(rawCookie, payload.secret) : null
  const stateParam = url.searchParams.get('state')?.trim() || ''
  const oauthTokenParam = url.searchParams.get('oauth_token')?.trim() || ''
  const verifierParam = url.searchParams.get('oauth_verifier')?.trim() || ''

  // 签名、提供方、state（OAuth 2 与 OIDC 才有回调的 state 参数；OAuth 1.0a 靠 Cookie 里的临时令牌绑定）
  // 都要对上，然后才把这份状态记成「已消费」：伪造的 Cookie 不占已消费的名额，重放一律拒
  const stateMatches = verified && (verified.requestToken ? true : stateParam !== '' && verified.state === stateParam)
  const usable = verified !== null && stateMatches === true && verified.providerSlug === input.slug && consumeSsoState(rawCookie as string)
  if (!usable) {
    return fail('企业登录 state 校验失败或已过期，请重新发起登录。', 400)
  }
  if (oauthTokenParam && verified.requestToken && oauthTokenParam !== verified.requestToken) {
    // OAuth 1.0a：回调地址上的临时令牌与发起时签在 Cookie 里的不一致 → 拒（不是当初发起的那次流程）
    return fail('企业登录回调与发起时的会话对不上，请重新发起登录。', 400)
  }
  if (!oauthTokenParam && stateParam === '') {
    return fail('企业登录回调缺少参数，请重新发起登录。', 400)
  }

  const provider = await resolveEnabledSsoProvider(payload, input.slug)
  if (!provider) {
    return fail('未启用这家企业登录提供方，或提供方不存在。', 404)
  }
  const allowLoopbackHttp = oidcAllowLoopbackHttp()

  let identity: { providerSlug: string; subject: string; email: string | null; emailVerified: boolean; name?: string }
  if (provider.kind === 'oauth2') {
    const code = url.searchParams.get('code')?.trim() || ''
    if (!code) return fail('企业登录回调缺少参数，请重新发起登录。', 400)
    const exchanged = await exchangeOAuth2Code(
      {
        tokenEndpoint: provider.tokenEndpoint,
        clientId: provider.clientId,
        clientSecret: provider.clientSecret ?? '',
        tokenAuthMethod: provider.tokenAuthMethod,
        redirectUri: ssoCallbackUrl(request, input.slug),
        code,
        codeVerifier: provider.usePkce ? verified.codeVerifier : undefined,
      },
      { allowLoopbackHttp },
    )
    const raw = await fetchOAuth2Userinfo({ userinfoEndpoint: provider.userinfoEndpoint, accessToken: exchanged.accessToken }, { allowLoopbackHttp })
    identity = mapOAuth2Identity(raw, { providerSlug: input.slug, mapping: provider.mapping, trustEmail: provider.trustEmail })
  } else if (provider.kind === 'oauth1') {
    if (!oauthTokenParam || !verifierParam || !verified.requestToken || !verified.requestTokenSecret) {
      return fail('企业登录回调缺少参数，请重新发起登录。', 400)
    }
    const credentials = oauth1Credentials(provider)
    const tokens = await exchangeOAuth1AccessToken(
      { accessTokenEndpoint: provider.accessTokenEndpoint },
      credentials,
      { requestToken: oauthTokenParam, requestTokenSecret: verified.requestTokenSecret, verifier: verifierParam },
      { allowLoopbackHttp },
    )
    identity = await fetchOAuth1Userinfo(
      { userinfoEndpoint: provider.userinfoEndpoint },
      credentials,
      { token: tokens.token, tokenSecret: tokens.tokenSecret, providerSlug: input.slug, mapping: provider.mapping, trustEmail: provider.trustEmail },
      { allowLoopbackHttp },
    )
  } else {
    // 集合里的 OIDC：与内置那一家同一套（令牌交换 → 强制验签 → 邮箱归属）
    const code = url.searchParams.get('code')?.trim() || ''
    if (!code) return fail('企业登录回调缺少参数，请重新发起登录。', 400)
    const oidcConfig = oidcConfigFromProvider(provider, input.slug, ssoCallbackUrl(request, input.slug))
    const runtime = await resolveOidcRuntime(oidcConfig, { allowLoopbackHttp })
    const exchanged = await exchangeOidcCode(oidcConfig, { code, codeVerifier: verified.codeVerifier ?? '' }, { allowLoopbackHttp })
    const verifiedToken = await verifyOidcIdTokenWithProvider(oidcConfig, runtime, exchanged.idToken, {
      nonce: verified.nonce ?? '',
      allowLoopbackHttp,
    })
    const collected = await collectOidcIdentity({
      claims: verifiedToken.claims as { sub: string; email?: unknown; email_verified?: unknown; name?: unknown },
      subjectKey: verifiedToken.subjectKey,
      accessToken: exchanged.accessToken,
      userinfoEndpoint: runtime.userinfoEndpoint,
      trustEmail: provider.trustEmail,
      allowLoopbackHttp,
    })
    identity = { providerSlug: input.slug, subject: collected.subject, email: collected.email, emailVerified: collected.emailVerified, name: collected.name }
  }

  // link 模式：登录着的人把自己的账号绑上这个外部身份，不新登录
  if (verified.mode === 'link') {
    const auth = await payload.auth({ headers: request.headers })
    await linkSsoIdentityToUser(payload, {
      userId: verified.userId ?? '',
      actorId: auth.user ? String(auth.user.id) : '',
      providerSlug: input.slug,
      subject: identity.subject,
    })
    const res = NextResponse.redirect(new URL(LINK_DONE_PATH, request.url))
    res.headers.append('Set-Cookie', clearSsoStateCookieHeader(secure))
    return res
  }

  // login 模式：账号关联与建号（会话签发在 completeSsoLogin 内部）。
  // OIDC 类的提供方有规范化的 email_verified 声明，按邮箱关联视为允许（还要邮箱验证过）；通用的看 linkByEmail 配置
  const session = await completeSsoLogin(
    payload,
    { providerSlug: input.slug, subject: identity.subject, email: identity.email, emailVerified: identity.emailVerified, name: identity.name },
    {
      provider: {
        linkByEmail: provider.kind === 'oidc' ? true : provider.linkByEmail,
        autoProvision: provider.autoProvision,
        allowUnverifiedEmailProvision: true,
        defaultRoleId: await resolveProviderDefaultRoleId(payload, provider),
      },
    },
  )
  const targetUrl = new URL(verified.nextPath || DEFAULT_NEXT, request.url)
  const res = NextResponse.redirect(targetUrl)
  res.headers.append('Set-Cookie', `payload-token=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${session.maxAge}${secure ? '; Secure' : ''}`)
  res.headers.append('Set-Cookie', clearSsoStateCookieHeader(secure))
  return res
}

// 集合提供方的默认角色：关系字段存的 ID；留空回内置的 user 角色。
// 角色不存在不该拦住登录：宁可落到内置 user，也不让配置把人挡在门外
const resolveProviderDefaultRoleId = async (payload: Payload, provider: SsoProviderRecord): Promise<string | undefined> => {
  const fallback = await roleIdByCode(payload, 'user')
  return provider.defaultRoleId ?? fallback ?? undefined
}

// 供 login 路由共用：内置那一家在发起时只需要环境变量（不连数据库），转到 /api/auth/oidc/login（它自己做限流与状态）。
// 未配置时的拒绝经 jsonError（文案的译文在 apiMessages 里收录）
export const builtinOidcLoginRedirect = async (request: Request, rawNext: string | null, locale?: Locale): Promise<Response> => {
  const cfg = getOidcConfig()
  if (!cfg.enabled) {
    return jsonError('未配置企业单点登录（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。', 404, undefined, locale)
  }
  const next = safeNextPath(rawNext)
  const target = new URL('/api/auth/oidc/login', request.url)
  if (next) target.searchParams.set('next', next)
  return NextResponse.redirect(target, 307)
}

// 回调同样转到 /api/auth/oidc/callback（code / state / error 原样带过去），保证内置那一家只有一个实现
export const builtinOidcCallbackRedirect = (request: Request): Response => {
  const incoming = new URL(request.url)
  const target = new URL('/api/auth/oidc/callback', request.url)
  incoming.searchParams.forEach((value, key) => target.searchParams.set(key, value))
  return NextResponse.redirect(target, 307)
}

// 「内置那一家不支持在账号安全页关联」的可读原因，由路由经 jsonError 渲染（词典里收了六种语言）：
// 它的绑定只发生在用它登录的时候（补绑 users.oidcSubject），走一遍授权流程可能把人登进另一个账号
export const BUILTIN_OIDC_LINK_MESSAGE = '内置的企业登录不支持在这里关联：请直接用它登录，登录时会自动关联。'

// OidcProtocolError 在路由的 catch 里按 oidcProtocolFailure 渲染；这里给路由一个类型收窄的口子
export const isSsoProtocolError = (error: unknown): error is OidcProtocolError => error instanceof OidcProtocolError

export const SSO_LINK_DONE_PATH = LINK_DONE_PATH
