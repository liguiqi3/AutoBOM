import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { loadTruthCheckReport } from '@/modules/matching'

export const runtime = 'nodejs'

// 拿真值表核对匹配结果（清单第 140 节）：一次核对一个客户，每份 BOM 取最近一次已完成的匹配。
// 筛选：customerId（默认取当前账号够得着的第一个客户）、bomFileId（只核对这一份）、kind（只看某一种对不上）、page / limit
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const report = await loadTruthCheckReport(payload, {
      user: auth.user,
      customerId: url.searchParams.get('customerId')?.trim() || undefined,
      bomFileId: url.searchParams.get('bomFileId')?.trim() || undefined,
      kind: url.searchParams.get('kind')?.trim() || undefined,
      page: Number(url.searchParams.get('page') || 1),
      limit: Number(url.searchParams.get('limit') || 50),
    })
    return jsonOk({ report })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
