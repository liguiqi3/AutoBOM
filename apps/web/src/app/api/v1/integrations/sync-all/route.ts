import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { syncBomToAllConnections } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  bomFileId: z.string().trim().min(1),
})

// 一键全链路外部联动（POST /api/v1/integrations/sync-all）：
// 把一份 BOM 依次同步到该客户全部启用的 Odoo / Jira / Confluence 连接，逐项返回结果，单个失败不中断其余连接
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:write')
    const body = schema.parse(await request.json().catch(() => ({})))
    const summary = await syncBomToAllConnections(payload, {
      bomFileId: body.bomFileId,
      actor: auth.actor,
    })
    return NextResponse.json({ success: true, data: summary }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
