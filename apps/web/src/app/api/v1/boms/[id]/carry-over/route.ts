import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { carryOverWithRecord } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  baseBomId: z.string().trim().min(1),
  // 位号移动的行（旧版有结论、新版还没有）要不要一并沿用；默认只沿用未变化的行
  includeRefdesMoved: z.boolean().optional(),
})

// 整批沿用旧版的人工结论（清单第 192 节）：POST /api/v1/boms/{id}/carry-over { baseBomId, includeRefdesMoved? }
// {id} 是新版。未变化的行（旧版有结论、新版这一行还没有）逐行沿用；被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行，
// 带不过去的逐行列出原因、不算沿用失败。沿用的行同时记进这一对版本的对比记录（没有就建；记不上不影响已经沿用好的结论，这时 session 是 null）
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const body = await readJsonBody(request, { maxBytes: 64 * 1024, headers })
    if (!body.ok) return body.response
    const parsed = schema.parse(body.body)
    const data = await carryOverWithRecord(payload, { baseBomId: parsed.baseBomId, targetBomId: id, includeRefdesMoved: parsed.includeRefdesMoved, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
