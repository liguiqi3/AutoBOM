import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { issueQuotation } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  // 有缺价的行时，显式确认才带着发
  allowUnpriced: z.boolean().optional(),
})

// 发布报价单（草稿 → 已发布）。还有没匹配的行时不让发；缺价的行要带 allowUnpriced 才带着发
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const result = await issueQuotation(payload, { id, user: auth.user, allowUnpriced: parsed.data.allowUnpriced })
    return jsonOk({ quotationId: result.id, status: 'issued', validUntil: result.validUntil })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
