import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { buildOdooEcoDiffForBoms } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  baseBomId: z.string().trim().min(1),
  targetBomId: z.string().trim().min(1),
})

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const body = schema.parse(await request.json().catch(() => ({})))
    const result = await buildOdooEcoDiffForBoms(payload, {
      baseBomId: body.baseBomId,
      targetBomId: body.targetBomId,
      actor: auth.actor,
    })
    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
