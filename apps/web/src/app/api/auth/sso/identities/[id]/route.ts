import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { unlinkSsoIdentity } from '@/modules/identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 解除外部身份关联（DELETE /api/auth/sso/identities/[id]）：本人解自己的（账号安全页的「解除关联」按钮）。
// 这个账号没有别的登录办法（没设过口令、没绑内置的企业登录、没有验证码登录、也没有其余的外部身份）时拒，
// 原因读得懂；解绑记审计（services/sso.ts 的 unlinkSsoIdentity）。
// 别人的关联与不存在的 ID 回同一句 404，不给探测的机会。
// 限流与企业登录同一套口径（AUTH_RATE_LIMITS.oidc-login）
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    const { id } = await context.params
    const result = await unlinkSsoIdentity(payload, { actor: auth.user, identityId: id })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
