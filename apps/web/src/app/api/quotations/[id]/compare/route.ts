import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { localeOfRequest } from '@/i18n/server'
import { loadQuotationCompare } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// from 与 to 是第几次计价；都不给时是「最近的一次」对「它上一次」
const schema = z.object({
  from: z.coerce.number().int().positive().optional(),
  to: z.coerce.number().int().positive().optional(),
})

// 两次计价之间的逐行差异（清单第 163 节）：单价、成本、金额、数量、物料、价格来源与计价结果的变化，新增与移除的行，
// 合计的差与逐行之和的核对。能看这份报价单的人才能看。不足两次计价时 diff 是空值。
// 失败的原因按请求的语言取词（没有这一次、两次是同一次这类原因带着第几次）
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const compare = await loadQuotationCompare(payload, { id, user: auth.user, from: parsed.data.from, to: parsed.data.to })
    return jsonOk({ quotationId: id, revisions: compare.revisions, from: compare.from, to: compare.to, diff: compare.diff })
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(request), request)
  }
}
