import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { enableTotpForUser } from '@/modules/identity'

export const runtime = 'nodejs'

const schema = z.object({ code: z.string().trim().min(6).max(16) })

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = schema.parse(await request.json().catch(() => ({})))
    const res = await enableTotpForUser(payload, { actor: auth.user, code: body.code })
    return jsonOk(res)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
