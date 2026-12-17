import { headers as getHeaders } from 'next/headers'

import { loadQuotationFor } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一份报价单的完整数据（按当前账号的访问控制读：没有「报价单：查看」权限点的 403，范围外的 404）
export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const quotation = await loadQuotationFor(payload, id, auth.user)
    return jsonOk({ quotation })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
