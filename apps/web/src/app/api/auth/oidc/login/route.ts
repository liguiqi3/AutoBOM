import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'

import { safeNextPath } from '@/lib/auth/nextPath'
import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import {
  buildOidcAuthorizeUrl,
  createPkcePair,
  getOidcConfig,
  oidcAllowLoopbackHttp,
  oidcCookieSecure,
  oidcProtocolFailure,
  oidcStateCookieHeader,
  OidcProtocolError,
  resolveOidcRuntime,
  signOidcState,
} from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const locale = await localeOfRequest(request)
  try {
    const cfg = getOidcConfig()
    if (!cfg.enabled) {
      return jsonError('未配置企业单点登录（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。', 404, undefined, locale)
    }
    // 与密码登录同一套限流口径：按来源 IP 计数（AUTH_RATE_LIMITS.oidc-login）
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const payload = await getPayloadClient()
    // 发起登录前就解析端点与 JWKS：配置不齐（拿不到 JWKS）在这里拦下并回可读原因，
    // 免得使用者走完企业登录、回到回调时才被打回
    const runtime = await resolveOidcRuntime(cfg, { allowLoopbackHttp: oidcAllowLoopbackHttp() })
    const url = new URL(request.url)
    const nextPath = safeNextPath(url.searchParams.get('next')) || '/dashboard'
    const state = randomBytes(16).toString('hex')
    const nonce = randomBytes(16).toString('hex')
    const { codeVerifier, codeChallenge } = createPkcePair()
    const signedState = signOidcState(
      { state, nonce, codeVerifier, nextPath, exp: Math.floor(Date.now() / 1000) + 600 },
      payload.secret,
    )
    const authorizeUrl = buildOidcAuthorizeUrl({ ...cfg, authorizationEndpoint: runtime.authorizationEndpoint }, { state, nonce, codeChallenge })
    return NextResponse.redirect(authorizeUrl, {
      headers: {
        // state Cookie 用过即清：Path 限定在 OIDC 路由，属性与 payload-token 同一套（HttpOnly、SameSite=Lax、生产加 Secure）
        'Set-Cookie': oidcStateCookieHeader(signedState, oidcCookieSecure()),
      },
    })
  } catch (error) {
    // 协议层失败（拿不到发现文档 / JWKS、端点不合 https 策略）：503、通用文案、带追踪号的日志
    if (error instanceof OidcProtocolError) return jsonError(oidcProtocolFailure(error), undefined, undefined, locale)
    return handleRouteError(error, undefined, request)
  }
}
