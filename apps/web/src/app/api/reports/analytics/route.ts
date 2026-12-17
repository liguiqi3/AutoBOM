import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { loadAnalyticsReport } from '@/modules/conversion'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const windowDays = Number(url.searchParams.get('windowDays') || 30)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const report = await loadAnalyticsReport(payload, {
      user: auth.user,
      windowDays: Number.isFinite(windowDays) ? windowDays : 30,
      customerId,
    })
    return jsonOk({ report })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
