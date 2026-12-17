import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { forceLogoutAllSessions, listActiveSessions } from '@/modules/identity'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    const sessions = await listActiveSessions(payload, { targetUserId: String(auth.user.id), actor: auth.user })
    return jsonOk({ sessions })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export const DELETE = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    const result = await forceLogoutAllSessions(payload, { targetUserId: String(auth.user.id), actor: auth.user })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
