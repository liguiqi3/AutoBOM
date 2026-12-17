import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'

import { safeNextPath } from '@/lib/auth/nextPath'
import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { buildOidcAuthorizeUrl, createPkcePair, getOidcConfig, OIDC_STATE_COOKIE, signOidcState } from '@/lib/security/oidc'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const cfg = getOidcConfig()
    if (!cfg.enabled) {
      return jsonError('未配置企业单点登录（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。', 404, undefined, await localeOfRequest(request))
    }
    const url = new URL(request.url)
    const nextPath = safeNextPath(url.searchParams.get('next')) || '/dashboard'
    const payload = await getPayloadClient()
    const state = randomBytes(16).toString('hex')
    const nonce = randomBytes(16).toString('hex')
    const { codeVerifier, codeChallenge } = createPkcePair()
    const signedState = signOidcState(
      { state, nonce, codeVerifier, nextPath, exp: Math.floor(Date.now() / 1000) + 600 },
      payload.secret,
    )
    const authorizeUrl = buildOidcAuthorizeUrl(cfg, { state, nonce, codeChallenge })
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
    return NextResponse.redirect(authorizeUrl, {
      headers: {
        'Set-Cookie': `${OIDC_STATE_COOKIE}=${signedState}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`,
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
