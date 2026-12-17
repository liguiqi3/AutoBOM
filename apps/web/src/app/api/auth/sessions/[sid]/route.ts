import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { revokeSingleSession } from '@/modules/identity'

export const runtime = 'nodejs'

export const DELETE = async (_request: Request, context: { params: Promise<{ sid: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    const { sid } = await context.params
    const result = await revokeSingleSession(payload, {
      targetUserId: String(auth.user.id),
      sessionId: sid,
      actor: auth.user,
    })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}
