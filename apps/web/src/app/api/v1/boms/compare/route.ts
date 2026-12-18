import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { compareBomVersions, withRowKeys } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 换版对比（清单第 192 节，蓝图阶段 10 第二轮）：GET /api/v1/boms/compare?baseBomId=<旧版>&targetBomId=<新版>
// 两份 BOM 要属于同一个客户，范围外与不存在一律 404。报告与页面上看的是同一份，每一行另带 rowKey：之后取舍时用它指定是哪一行
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const params = new URL(request.url).searchParams
    const report = await compareBomVersions(payload, { baseBomId: params.get('baseBomId') || '', targetBomId: params.get('targetBomId') || '', user: auth.actor })
    return NextResponse.json({ success: true, data: withRowKeys(report) }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
