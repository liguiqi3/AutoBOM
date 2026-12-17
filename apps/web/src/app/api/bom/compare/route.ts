import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { compareBomVersions } from '@/modules/bom'

export const runtime = 'nodejs'

// BOM 换版对比（蓝图 4.4、阶段 5 N5-02）：GET /api/bom/compare?base=<id>&target=<id>
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const baseBomId = url.searchParams.get('base') || ''
    const targetBomId = url.searchParams.get('target') || ''
    if (!baseBomId || !targetBomId) {
      if (!auth.user) return jsonError('请先登录后再进行 BOM 换版对比。', 401)
      return jsonError('请通过 query 参数 base 与 target 指定两份 BOM。', 422)
    }
    const report = await compareBomVersions(payload, { baseBomId, targetBomId, user: auth.user })
    return jsonOk({ report })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
