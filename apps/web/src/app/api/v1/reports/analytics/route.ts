import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { loadAnalyticsReport } from '@/modules/conversion'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reports:read')
    const url = new URL(request.url)
    const days = Number(url.searchParams.get('days') || 30)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const report = await loadAnalyticsReport(payload, {
      user: auth.actor,
      windowDays: Number.isFinite(days) ? days : 30,
      customerId,
    })
    return NextResponse.json({ success: true, data: report }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
