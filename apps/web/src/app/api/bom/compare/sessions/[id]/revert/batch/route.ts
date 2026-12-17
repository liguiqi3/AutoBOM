import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { COMPARE_SESSION_MESSAGES, revertCompareBatch } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 撤销一批只记录的取舍（清单第 191 节）：POST /api/bom/compare/sessions/<id>/revert/batch { reviewBatchId }。
// 转换页「撤销这一批」把那一批结论重新打开之后调用：记录里挂在这一个复核批次上的取舍各追加一条「撤销」，不动结论
const schema = z.object({ reviewBatchId: z.string().min(1).max(100) })

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    return jsonOk({ session: await revertCompareBatch(payload, { sessionId: id, reviewBatchId: parsed.data.reviewBatchId, user: auth.user }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
