import { headers as getHeaders } from 'next/headers'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { oidcProtocolFailure } from '@/lib/security/oidc'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { BUILTIN_OIDC_LINK_MESSAGE, isSsoProtocolError, startSsoFlow } from '../flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 已登录的人发起「关联这家企业账号」（GET /api/auth/sso/[slug]/link）：
// 走与登录同一个授权流程，发起时的状态里记下「谁在关联」（签名 Cookie，伪造不了）；
// 回调时登录着就绑到当前账号，不新登录（flow.ts 的 link 模式）。
// 必须先登录（401）；限流与登录发起同一套口径（AUTH_RATE_LIMITS.oidc-login）。
// slug=oidc 是内置的那一家：它的绑定只发生在用它登录的时候，不支持在这里发起关联
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const { slug } = await context.params
    if (slug === 'oidc') {
      return jsonError(BUILTIN_OIDC_LINK_MESSAGE, 400, undefined, locale)
    }
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)
    const started = await startSsoFlow(payload, request, {
      slug,
      mode: 'link',
      userId: String(auth.user.id),
      // 关联完成后固定回账号安全页（flow.ts 的 LINK_DONE_PATH）；不收调用方给的地址——这条路的终点只有一个用处
      rawNext: null,
    })
    if (!started) return jsonError('未启用这家企业登录提供方，或提供方不存在。', 404, undefined, locale)
    return started
  } catch (error) {
    if (isSsoProtocolError(error)) return jsonError(oidcProtocolFailure(error), undefined, undefined, locale)
    return handleRouteError(error, undefined, request)
  }
}
