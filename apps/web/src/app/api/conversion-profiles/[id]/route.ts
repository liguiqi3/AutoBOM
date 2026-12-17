import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { deleteConversionProfile, getConversionProfile, updateConversionProfile } from '@/modules/conversion'

export const runtime = 'nodejs'

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const profile = await getConversionProfile(payload, id, auth.user)
    return jsonOk({ profile })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = await request.json().catch(() => null)
    const profile = await updateConversionProfile(payload, id, auth.user, body)
    return jsonOk({ profile })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const deleted = await deleteConversionProfile(payload, id, auth.user)
    return jsonOk({ deleted })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
