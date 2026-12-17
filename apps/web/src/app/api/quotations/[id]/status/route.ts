import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { decideQuotation } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({ status: z.enum(['accepted', 'rejected', 'voided']) })

// 报价单的结果：接受、拒绝（已发布的才能），或作废（草稿与已发布的都能）。能不能改由服务按状态流转判断
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const result = await decideQuotation(payload, { id, user: auth.user, status: parsed.data.status })
    return jsonOk({ quotationId: result.id, status: result.status })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
