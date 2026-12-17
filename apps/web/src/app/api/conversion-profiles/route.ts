import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { createConversionProfile, listConversionProfiles } from '@/modules/conversion'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const customerId = new URL(request.url).searchParams.get('customerId')?.trim() || undefined
    const profiles = await listConversionProfiles(payload, auth.user, { customerId })
    return jsonOk({ profiles })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = await request.json().catch(() => null)
    const profile = await createConversionProfile(payload, auth.user, body)
    return jsonOk({ profile }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
