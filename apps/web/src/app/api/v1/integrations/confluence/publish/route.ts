import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { publishBomReportToConfluence } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  connectionId: z.string().trim().min(1),
  bomFileId: z.string().trim().min(1),
  compareBaseBomId: z.string().trim().optional(),
  title: z.string().trim().max(255).optional(),
})

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:write')
    const body = schema.parse(await request.json().catch(() => ({})))
    const result = await publishBomReportToConfluence(payload, {
      connectionId: body.connectionId,
      bomFileId: body.bomFileId,
      compareBaseBomId: body.compareBaseBomId,
      title: body.title,
      actor: auth.actor,
    })
    // 首次发布是新建页面（201），之后再发是原地更新（200），与 Jira 建单同一口径
    return NextResponse.json(
      { success: true, data: result },
      { status: result.action === 'updated' ? 200 : 201, headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
