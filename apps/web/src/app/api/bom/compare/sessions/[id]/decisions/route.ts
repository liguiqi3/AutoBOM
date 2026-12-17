import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { COMPARE_DECISION_CHOICES, COMPARE_SESSION_MESSAGES, decideCompareRow } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一处取舍（清单第 191 节）：POST /api/bom/compare/sessions/<id>/decisions
// { rowKey, choice: 'keep' 保留原始 | 'accept' 确认更改, candidateId?, comment? }。
// 换版与转换的取舍经复核模块现有的入口写结论，取舍记录上带着结论的批次号；两个上传的文件只记录。只追加，回这份记录此刻的样子
const schema = z.object({
  rowKey: z.string().min(1).max(200),
  choice: z.enum(COMPARE_DECISION_CHOICES),
  candidateId: z.string().min(1).optional(),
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
      session: await decideCompareRow(payload, { sessionId: id, ...parsed.data, user: auth.user }),
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
