import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { runScheduledReport } from '@/modules/conversion'

export const runtime = 'nodejs'

export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = await runScheduledReport(payload, { reportId: id, user: auth.user })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
