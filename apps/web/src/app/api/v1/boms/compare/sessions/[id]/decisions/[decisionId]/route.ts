import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { revertCompareDecision } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 撤销一处取舍（清单第 192 节）：DELETE /api/v1/boms/compare/sessions/{id}/decisions/{decisionId}
// 不是删记录：追加一条「撤销」指向被撤销的那一条，只有这一行最新的一条取舍能撤销（别的回 422）。
// 逐行取舍写出的结论只属于这一行时，把这一行的结论一起重新打开；整批沿用补记的取舍只撤记录、不动结论（那批里还有别的行）
export async function DELETE(request: Request, context: { params: Promise<{ id: string; decisionId: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const { id, decisionId } = await context.params
    const data = await revertCompareDecision(payload, { sessionId: id, decisionId, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
