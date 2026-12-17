import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { decideRow, REVIEW_ACTIONS } from '@/modules/review'
import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const reviewSchema = z.object({
  action: z.enum(REVIEW_ACTIONS),
  candidateId: z.string().min(1).optional(),
  materialId: z.string().min(1).optional(),
  materialCode: z.string().min(1).optional(),
  comment: z.string().max(2000).optional(),
})

// 单行的人工确认（PRD §12.3）：五种结论加「重新打开」（阶段 3-3）。
// 权限点、数据范围、参数校验与写入都在 review 模块的 decideRow 里（平台蓝图 9.4），这里只解析请求与拼响应
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再执行人工确认。', 401)
    // 权限矩阵（PRD §5.2）：审计员只读，不参与人工确认。先判权限，再看入参
    if (!can(auth.user, 'bom.review')) return jsonError('当前账号不能执行人工确认。', 403)

    const parsed = reviewSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const result = await decideRow(payload, { rowId: id, user: auth.user, decision: parsed.data })
    return jsonOk({ reviewId: result.reviewId, rowStatus: result.rowStatus, batchId: result.batchId, openRows: result.openRows })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
