import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { COMPARE_DECISION_CHOICES, COMPARE_SESSION_MESSAGES, recordCompareDecisions } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一批只记录、不写结论的取舍（清单第 191 节）：POST /api/bom/compare/sessions/<id>/decisions/batch
// { rowKeys, choice, origin: 'carry' 整批沿用之后补记 | 'batch' 转换页的批量处理、两个文件里「其余全部按一侧处理」, reviewBatchId?, reviewAction?, comment? }。
// 结论由调用方经复核接口（或沿用服务）先写好，这里只补记录；每一条最多 5000 行
const schema = z.object({
  rowKeys: z.array(z.string().min(1).max(200)).min(1).max(5000),
  choice: z.enum(COMPARE_DECISION_CHOICES),
  origin: z.enum(['carry', 'batch']),
  reviewBatchId: z.string().max(100).optional(),
  reviewAction: z.string().max(50).optional(),
  comment: z.string().max(1000).optional(),
})

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    return jsonOk({
      session: await recordCompareDecisions(payload, { sessionId: id, ...parsed.data, user: auth.user }),
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
