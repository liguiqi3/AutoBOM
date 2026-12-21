import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { oidcProtocolFailure } from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { builtinOidcLoginRedirect, isSsoProtocolError, startSsoFlow } from '../flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 发起企业登录（GET /api/auth/sso/[slug]/login?next=）：
//   slug=oidc  内置的那一家：转到 /api/auth/oidc/login（环境变量配置，既有路由不动）
//   其余       后台配置的提供方（OAuth 2 / OAuth 1.0a / 集合里的 OIDC），见同目录 flow.ts
// 未登录也可以调（这是登录的入口）；限流与密码登录同一套口径（AUTH_RATE_LIMITS.oidc-login，按来源 IP）
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const { slug } = await context.params
    const url = new URL(request.url)
    const rawNext = url.searchParams.get('next')
    if (slug === 'oidc') {
      return await builtinOidcLoginRedirect(request, rawNext, locale)
    }
    const payload = await getPayloadClient()
    const started = await startSsoFlow(payload, request, { slug, mode: 'login', rawNext })
    if (!started) return jsonError('未启用这家企业登录提供方，或提供方不存在。', 404, undefined, locale)
    return started
  } catch (error) {
    // 协议层失败（端点不合 https 策略、临时令牌取不到、发现文档与 JWKS 拿不到）：
    // 503、通用文案、服务端记一条只带原因类别与追踪号的日志
    if (isSsoProtocolError(error)) return jsonError(oidcProtocolFailure(error), undefined, undefined, locale)
    return handleRouteError(error, undefined, request)
  }
}
