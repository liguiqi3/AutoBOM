import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { triageReview } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 四项都可以省略；dueAt、projectId、projectName 传 null 表示清掉。长度与格式在服务里校验，报错才是说得清的中文原因
const schema = z.object({
  priority: z.enum(['normal', 'high', 'urgent']).optional(),
  dueAt: z.string().min(1).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  projectName: z.string().min(1).nullable().optional(),
})

// 分诊（平台蓝图 9.5）：设置一份 BOM 的复核优先级、截止时间与项目。权限点是 review.triage
export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = await triageReview(payload, { id, user: auth.user, input: parsed.data })
    return jsonOk({ ...result.state, changed: result.changed })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
