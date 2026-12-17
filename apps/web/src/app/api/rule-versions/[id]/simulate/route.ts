import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { RULE_SIMULATION_MAX_BOMS, createRuleSimulation } from '@/modules/rules'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  baselineVersionId: z.string().max(64).optional(),
  bomFileIds: z.array(z.string().max(64)).max(RULE_SIMULATION_MAX_BOMS).optional(),
})

// 发布前仿真（清单第 139 节）：建一条仿真记录并交给 Worker 去跑（整份 BOM、两边各一遍，要几十秒到几分钟），
// 这里立刻回记录的 ID、样本与基线；结果等 Worker 跑完回填，调用方按 ID 轮询仿真记录（GET /api/rule-simulations/{id}）。
// 权限、样本范围与基线的取法在领域逻辑里；这里只做参数校验
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const locale = await getAdminAwareLocale()
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten(), locale)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const created = await createRuleSimulation(payload, { draftVersionId: id, user: auth.user, ...parsed.data })

    return jsonOk({ ...created }, { status: 202 })
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), request)
  }
}
