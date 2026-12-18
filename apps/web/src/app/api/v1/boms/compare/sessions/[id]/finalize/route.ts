import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { finalizeCompareSession } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 定稿（清单第 192 节）：POST /api/v1/boms/compare/sessions/{id}/finalize
// 应定的都定了才成（没定完回 422，文案里带着还差几处）；定稿之后这份记录不再改动
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const { id } = await context.params
    const data = await finalizeCompareSession(payload, { sessionId: id, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
