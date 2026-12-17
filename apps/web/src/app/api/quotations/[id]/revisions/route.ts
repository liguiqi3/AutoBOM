import { headers as getHeaders } from 'next/headers'

import { localeOfRequest } from '@/i18n/server'
import { listQuotationRevisions } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一份报价单的历次计价（清单第 163 节）：每算一次一条——第几次、怎么来的、时间、操作人、报价日与合计。
// 能看这份报价单的人才能看（没有权限点 403，范围外与不存在 404）；明细快照不在这里回，要对比走 compare。
// 失败的原因按请求的语言取词
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const revisions = await listQuotationRevisions(payload, { id, user: auth.user })
    return jsonOk({ quotationId: id, revisions })
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(request), request)
  }
}
