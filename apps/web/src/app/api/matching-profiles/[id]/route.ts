import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { deleteMatchingProfile, duplicateMatchingProfile, getMatchingProfile, updateMatchingProfile } from '@/modules/matching'

export const runtime = 'nodejs'

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const profile = await getMatchingProfile(payload, id, auth.user)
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
    const profile = await updateMatchingProfile(payload, id, auth.user, body)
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
    const deleted = await deleteMatchingProfile(payload, id, auth.user)
    return jsonOk({ deleted })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

// 复制一份方案（新编码、非默认）
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const profile = await duplicateMatchingProfile(payload, id, auth.user)
    return jsonOk({ profile }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
