import { NextResponse } from 'next/server'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import {
  clearOidcStateCookieHeader,
  collectOidcIdentity,
  consumeOidcState,
  exchangeOidcCode,
  getOidcConfig,
  oidcAllowLoopbackHttp,
  oidcCookieSecure,
  oidcProtocolFailure,
  OidcProtocolError,
  OIDC_STATE_COOKIE,
  resolveOidcRuntime,
  verifyOidcIdTokenWithProvider,
  verifyOidcState,
} from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { completeOidcLogin } from '@/modules/identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const readCookie = (cookieHeader: string | null, name: string): string | null => {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim()
  }
  return null
}

export async function GET(request: Request) {
  // state Cookie 用过即清：回调的每一条响应（成功、失败、协议层拒绝）都把它删掉
  // （Path 要与设置时一致，浏览器才会覆盖删除）
  const clearStateCookie = { 'Set-Cookie': clearOidcStateCookieHeader(oidcCookieSecure()) }
  const locale = await localeOfRequest(request)
  try {
    const cfg = getOidcConfig()
    if (!cfg.enabled) {
      return jsonError('未启用 OIDC 单点登录。', 404, undefined, locale)
    }
    // 与密码登录同一套限流口径：按来源 IP 计数（AUTH_RATE_LIMITS.oidc-callback）
    const limited = await authRateLimitRejection(request, 'oidc-callback')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const url = new URL(request.url)
    const code = url.searchParams.get('code')?.trim() || ''
    const state = url.searchParams.get('state')?.trim() || ''
    if (!code || !state) {
      return jsonError('OIDC 回调缺少 code 或 state 参数。', 400, undefined, locale, { headers: clearStateCookie })
    }

    const payload = await getPayloadClient()
    const rawCookie = readCookie(request.headers.get('cookie'), OIDC_STATE_COOKIE)
    const verifiedState = rawCookie ? verifyOidcState(rawCookie, payload.secret) : null
    // 先核签名与 state 参数，都对了才把这份 state 记成「已消费」（重放就拒）——伪造的 Cookie 不占已消费的名额，
    // 否则别人拿一堆假 Cookie 刷回调，就能把刚用过的真 state 从名单里挤出去、给它重放的机会
    const usable = verifiedState !== null && verifiedState.state === state && consumeOidcState(rawCookie as string)
    if (!usable) {
      return jsonError('OIDC state 校验失败或已过期，请重新发起登录。', 400, undefined, locale, {
        headers: clearStateCookie,
      })
    }

    const allowLoopbackHttp = oidcAllowLoopbackHttp()
    const runtime = await resolveOidcRuntime(cfg, { allowLoopbackHttp })
    const exchanged = await exchangeOidcCode(cfg, { code, codeVerifier: verifiedState.codeVerifier }, { allowLoopbackHttp })
    // ID Token 强制验签（JWKS）与声明校验：验签不过、声明不对一律进协议失败，不让登录
    const verifiedToken = await verifyOidcIdTokenWithProvider(cfg, runtime, exchanged.idToken, {
      nonce: verifiedState.nonce,
      allowLoopbackHttp,
    })
    // 邮箱归属：ID Token 缺 email / email_verified 时用访问令牌问 userinfo；只有确认已验证的邮箱才标 emailVerified
    const identity = await collectOidcIdentity({
      claims: verifiedToken.claims as { sub: string; email?: unknown; email_verified?: unknown; name?: unknown },
      subjectKey: verifiedToken.subjectKey,
      accessToken: exchanged.accessToken,
      userinfoEndpoint: runtime.userinfoEndpoint,
      trustEmail: cfg.trustEmail,
      allowLoopbackHttp,
    })

    const session = await completeOidcLogin(payload, identity)
    const secure = oidcCookieSecure()
    const targetUrl = new URL(verifiedState.nextPath || '/dashboard', request.url)
    const res = NextResponse.redirect(targetUrl)
    res.headers.append('Set-Cookie', `payload-token=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${session.maxAge}${secure ? '; Secure' : ''}`)
    // 登录成功同样删掉 state Cookie
    res.headers.append('Set-Cookie', clearOidcStateCookieHeader(secure))
    return res
  } catch (error) {
    // 协议层失败（JWKS 拿不到、验签不过、令牌交换失败、userinfo 的 sub 对不上……）：
    // 503、通用文案、服务端记一条只带原因类别与追踪号的日志；响应同样带上清 Cookie 的头
    if (error instanceof OidcProtocolError) return jsonError({ ...oidcProtocolFailure(error), headers: clearStateCookie }, undefined, undefined, locale)
    // 其余的失败（账号被停用、邮箱没有通过验证……）照常渲染，同样带上清 Cookie 的头
    const response = await handleRouteError(error, undefined, request)
    response.headers.append('Set-Cookie', clearOidcStateCookieHeader(oidcCookieSecure()))
    return response
  }
}
