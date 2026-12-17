import { NextResponse } from 'next/server'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { exchangeOidcCode, getOidcConfig, OIDC_STATE_COOKIE, parseAndValidateIdTokenClaims, verifyOidcState } from '@/lib/security/oidc'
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
  try {
    const cfg = getOidcConfig()
    if (!cfg.enabled) {
      return jsonError('未启用 OIDC 单点登录。', 404, undefined, await localeOfRequest(request))
    }
    const url = new URL(request.url)
    const code = url.searchParams.get('code')?.trim() || ''
    const state = url.searchParams.get('state')?.trim() || ''
    if (!code || !state) {
      return jsonError('OIDC 回调缺少 code 或 state 参数。', 400, undefined, await localeOfRequest(request))
    }

    const payload = await getPayloadClient()
    const rawCookie = readCookie(request.headers.get('cookie'), OIDC_STATE_COOKIE)
    const verified = rawCookie ? verifyOidcState(rawCookie, payload.secret) : null
    if (!verified || verified.state !== state) {
      return jsonError('OIDC state 校验失败或已过期，请重新发起登录。', 400, undefined, await localeOfRequest(request))
    }

    const exchanged = await exchangeOidcCode(cfg, { code, codeVerifier: verified.codeVerifier })
    const claims = parseAndValidateIdTokenClaims(exchanged.idToken, {
      issuerUrl: cfg.issuerUrl,
      clientId: cfg.clientId,
      nonce: verified.nonce,
    })

    const session = await completeOidcLogin(payload, claims)
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
    const targetUrl = new URL(verified.nextPath || '/dashboard', request.url)
    const res = NextResponse.redirect(targetUrl)
    res.headers.append('Set-Cookie', `payload-token=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${session.maxAge}${secure}`)
    res.headers.append('Set-Cookie', `${OIDC_STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`)
    return res
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
