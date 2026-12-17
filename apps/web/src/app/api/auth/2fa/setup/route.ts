import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { setupTotpForUser } from '@/modules/identity'

export const runtime = 'nodejs'

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const setup = await setupTotpForUser(payload, auth.user)
    return jsonOk(setup)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
