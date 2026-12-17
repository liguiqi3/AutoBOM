import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { disableTotpForUser } from '@/modules/identity'

export const runtime = 'nodejs'

const schema = z.object({
  userId: z.string().trim().optional(),
  code: z.string().trim().max(32).optional(),
})

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = schema.parse(await request.json().catch(() => ({})))
    const targetUserId = body.userId || String(auth.user?.id || '')
    const res = await disableTotpForUser(payload, { targetUserId, actor: auth.user, code: body.code })
    return jsonOk(res)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
