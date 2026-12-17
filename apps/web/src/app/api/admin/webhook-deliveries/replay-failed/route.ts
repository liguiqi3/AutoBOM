import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { replayFailedWebhookDeliveries } from '@/modules/platform'

export const runtime = 'nodejs'

const schema = z.object({
  webhookId: z.string().trim().optional().nullable(),
  sinceHours: z.coerce.number().int().min(1).max(720).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  includeStalePending: z.boolean().optional(),
})

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const raw = await request.json().catch(() => ({}))
    const body = schema.parse(raw && typeof raw === 'object' ? raw : {})
    const result = await replayFailedWebhookDeliveries(payload, {
      actor: auth.user,
      webhookId: body.webhookId,
      sinceHours: body.sinceHours,
      limit: body.limit,
      includeStalePending: body.includeStalePending,
    })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
