import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { forceLogoutAllSessions, listActiveSessions } from '@/modules/identity'

export const runtime = 'nodejs'

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const sessions = await listActiveSessions(payload, { targetUserId: id, actor: auth.user })
    return jsonOk({ userId: id, sessions })
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}

export const DELETE = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const result = await forceLogoutAllSessions(payload, { targetUserId: id, actor: auth.user })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}
