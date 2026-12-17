import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { createMatchingProfile, listMatchingProfiles } from '@/modules/matching'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const statusParam = url.searchParams.get('status')
    const status = statusParam === 'active' || statusParam === 'archived' || statusParam === 'all' ? statusParam : 'all'
    const profiles = await listMatchingProfiles(payload, auth.user, { customerId, status })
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
    const profile = await createMatchingProfile(payload, auth.user, body)
    return jsonOk({ profile }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
