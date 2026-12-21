import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getOidcConfig } from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { listPublicSsoProviders } from '@/modules/identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 登录页用的公开清单：启用的企业登录提供方，只回 slug、两种语言的名称与类型。
// 不回端点、密钥或任何配置；内置的那一家（oidc，环境变量配置）在配置了的时候排在最前面（loginOrder 0），
// 登录页另外按 /api/auth/oidc/status 的 ready 决定显隐（配置了但没就绪的不显示）。
// 限流与登录发起同一个口径（AUTH_RATE_LIMITS.oidc-login）：清单只服务登录页这一个用途
export async function GET(request: Request) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const payload = await getPayloadClient()
    const providers = await listPublicSsoProviders(payload)
    const oidc = getOidcConfig()
    const all = oidc.enabled ? [{ slug: 'oidc', name: oidc.providerName, nameEn: '', kind: 'oidc' as const }, ...providers] : providers
    return jsonOk({ providers: all })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
