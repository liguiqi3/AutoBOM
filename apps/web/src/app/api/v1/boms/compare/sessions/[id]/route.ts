import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { getCompareSession } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 一份对比记录（清单第 192 节）：GET /api/v1/boms/compare/sessions/{id}
// 按现在的数据重算、套上保存的取舍（行或匹配运行变过时 stale 为 true）；不存在或无权访问一律 404
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const session = await getCompareSession(payload, { sessionId: id, user: auth.actor })
    return NextResponse.json({ success: true, data: session }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
