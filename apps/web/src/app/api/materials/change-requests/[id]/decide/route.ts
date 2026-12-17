import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { decideMaterialChangeRequest } from '@/modules/materials'

export const runtime = 'nodejs'

const decideSchema = z.object({
  action: z.enum(['approve', 'reject']),
  note: z.string().max(1000).optional(),
})

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = decideSchema.parse(await request.json().catch(() => ({})))
    const result = await decideMaterialChangeRequest(payload, {
      id,
      action: body.action,
      note: body.note,
      user: auth.user,
    })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
