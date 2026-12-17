import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { retryWebhookDelivery } from '@/modules/platform'

export const runtime = 'nodejs'

export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const result = await retryWebhookDelivery(payload, { deliveryId: id, actor: auth.user })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}
