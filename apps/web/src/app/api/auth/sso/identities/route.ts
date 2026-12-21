import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { listSsoIdentitiesForUser } from '@/modules/identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 账号安全页用的：本人已关联的外部身份（GET /api/auth/sso/identities）。
// 只回登录着的人自己的关联（提供方名、关联时间、最近登录时间），别人的看不到；
// 每条不带 subject 之外的敏感信息（subject 本身是外部身份的标识，本人看自己的没有问题）。
// 限流与企业登录同一套口径（AUTH_RATE_LIMITS.oidc-login）
export async function GET(request: Request) {
  const locale = await localeOfRequest(request)
  try {
    const limited = await authRateLimitRejection(request, 'oidc-login')
    if (limited) return jsonError(limited, undefined, undefined, locale)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    const identities = await listSsoIdentitiesForUser(payload, String(auth.user.id))
    return jsonOk({ identities })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
