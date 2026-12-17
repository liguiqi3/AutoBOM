import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { transitionRuleVersion } from '@/modules/rules'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  status: z.enum(['published', 'archived']),
  // 仿真门槛没过、确有把握要越过时写的原因；门槛没有拦的时候不起作用
  overrideReason: z.string().max(500).optional(),
})

// 规则版本的流转（发布、归档）：后台生命周期条与规则版本页都走这里。
// 权限、单向流转、发布门槛与仿真门槛在领域逻辑与集合钩子里，这里只做参数校验。
// 拒绝原因（例如缺哪一类规则）是钩子在本地调用里按默认语言抛出的，这里按请求的语言返回
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const locale = await getAdminAwareLocale()
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten(), locale)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const doc = await transitionRuleVersion(payload, { id, status: parsed.data.status, user: auth.user, overrideReason: parsed.data.overrideReason })

    return jsonOk({ id, status: doc.status })
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), request)
  }
}
