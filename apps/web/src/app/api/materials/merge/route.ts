import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { mergeDuplicateMaterials } from '@/modules/materials'

export const runtime = 'nodejs'

const mergeSchema = z.object({
  primaryId: z.string().trim().min(1),
  duplicateId: z.string().trim().min(1),
  reason: z.string().max(1000).optional(),
})

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = mergeSchema.parse(await request.json().catch(() => ({})))
    const result = await mergeDuplicateMaterials(payload, {
      primaryId: body.primaryId,
      duplicateId: body.duplicateId,
      reason: body.reason,
      user: auth.user,
    })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
