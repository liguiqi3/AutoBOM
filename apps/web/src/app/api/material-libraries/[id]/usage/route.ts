import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { loadLibraryUsageReport } from '@/modules/materials'

export const runtime = 'nodejs'

// 物料库复用报告（清单第 209 节）：GET 返回这个库的使用汇总、最常被复用的物料与还没用上的物料。
// 读得到这个库的账号都能看；使用数据按账号的客户范围收窄（范围是「全部」的账号看全量）
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    return jsonOk({ report: await loadLibraryUsageReport(payload, { user: auth.user, libraryId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
