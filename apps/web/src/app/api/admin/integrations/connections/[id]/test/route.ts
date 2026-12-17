import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { testIntegrationConnection } from '@/modules/integrations'

export const runtime = 'nodejs'

export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const res = await testIntegrationConnection(payload, { connectionId: id, actor: auth.user })
    return jsonOk(res)
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}
