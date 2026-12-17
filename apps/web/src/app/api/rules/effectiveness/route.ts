import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { loadRuleEffectiveness } from '@/modules/rules'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 规则有效性统计（蓝图阶段 4 N4-04）：每条分类规则的命中次数、首选命中、人工确认与人工推翻次数。
// 只读；权限在领域逻辑里（rules.read）。可按 ruleVersionId 过滤
export const GET = async (request: Request) => {
  try {
    const locale = await getAdminAwareLocale()
    const url = new URL(request.url)
    const ruleVersionId = url.searchParams.get('ruleVersionId')?.trim() || null
    const limitParam = Number(url.searchParams.get('limit') || 100)
    const limit = Number.isFinite(limitParam) ? limitParam : 100

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)

    const report = await loadRuleEffectiveness(payload, { ruleVersionId, limit, user: auth.user })
    return jsonOk(report)
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), request)
  }
}
