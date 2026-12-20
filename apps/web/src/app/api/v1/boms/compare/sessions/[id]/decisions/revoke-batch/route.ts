import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { revokeCompareBatchForApi } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 批次号：取舍上带的那一个复核结论批次号（reviewBatchId）。整批沿用（carry）与批量处理（batch）写出的取舍
// 一批共用一个批次号；逐行的取舍一处一个批次号，撤单处用 DELETE …/decisions/{decisionId}
const schema = z.object({ reviewBatchId: z.string().trim().min(1).max(100) })

// 按批次整批撤销（清单第 194 节）：POST /api/v1/boms/compare/sessions/{id}/decisions/revoke-batch { reviewBatchId }。
// 与应用里「撤销这一批」同一个语义：给记录里挂在这个复核批次上、仍是各自一行最新的取舍各追加一条「撤销」
// （只追加、不改历史），不动结论——那批的结论由调用方先经复核模块重新打开。已定稿的记录、不可撤销的记录照旧 422；
// 一批里没有可撤销的取舍时也回 422（不让调用方拿到一个什么都没发生的 200）。响应带撤销之后的记录与撤销了几处
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const body = await readJsonBody(request, { maxBytes: 64 * 1024, headers })
    if (!body.ok) return body.response
    const parsed = schema.parse(body.body)
    const { session, revokedCount } = await revokeCompareBatchForApi(payload, { sessionId: id, reviewBatchId: parsed.reviewBatchId, user: auth.actor })
    return NextResponse.json({ success: true, data: { session, revokedCount } }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
