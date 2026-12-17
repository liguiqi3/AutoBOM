import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError } from '@/lib/utils/http'
import { handleJiraInboundWebhook } from '@/modules/integrations'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const rawBody = await request.text()
    const result = await handleJiraInboundWebhook(payload, {
      rawBody,
      signatureHeader: request.headers.get('x-hub-signature'),
      tokenHeader: request.headers.get('x-jira-webhook-token'),
    })
    return NextResponse.json({ success: true, data: result })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
