import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { repriceQuotation } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({ rateDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })

// 重新计价（只有草稿）：按现在的价格与汇率（或指定的汇率日期）把明细整份重算。页面刷新后读到新的合计
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    await repriceQuotation(payload, { id, user: auth.user, rateDate: parsed.data.rateDate })
    return jsonOk({ quotationId: id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
