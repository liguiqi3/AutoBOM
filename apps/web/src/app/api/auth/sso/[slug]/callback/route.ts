import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { oidcProtocolFailure } from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { builtinOidcCallbackRedirect, finishSsoFlow, isSsoProtocolError } from '../flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 企业登录回调（GET /api/auth/sso/[slug]/callback）：提供方授权完把用户送回这里。
//   slug=oidc  内置的那一家：原样转到 /api/auth/oidc/callback（code / state / error 原样带过去）
//   其余       见同目录 flow.ts：核 state → 换令牌 → 取身份 → 登录或关联
// OAuth 1.0a 的回调也在这里（带 oauth_token / oauth_verifier）。
// 限流与密码登录同一套口径（AUTH_RATE_LIMITS.oidc-callback，按来源 IP）
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-callback')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const { slug } = await context.params
    if (slug === 'oidc') {
      return builtinOidcCallbackRedirect(request)
    }
    const payload = await getPayloadClient()
    return await finishSsoFlow(payload, request, { slug, locale })
  } catch (error) {
    // 协议层失败（验签不过、令牌交换失败、userinfo 的身份标识取不到……）：
    // 503、通用文案、服务端记一条只带原因类别与追踪号的日志
    if (isSsoProtocolError(error)) return jsonError(oidcProtocolFailure(error), undefined, undefined, locale)
    // 其余的失败（账号被停用、关联被拒……）照常渲染
    return handleRouteError(error, undefined, request)
  }
}
