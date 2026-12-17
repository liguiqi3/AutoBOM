import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { pushBomToOdoo } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  connectionId: z.string().trim().min(1),
  bomFileId: z.string().trim().min(1),
})

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:write')
    const body = schema.parse(await request.json().catch(() => ({})))
    const result = await pushBomToOdoo(payload, {
      connectionId: body.connectionId,
      bomFileId: body.bomFileId,
      actor: auth.actor,
    })
    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
