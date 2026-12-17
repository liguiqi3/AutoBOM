import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { generateDeliveryPackage, listDeliveryLedger } from '@/modules/conversion'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const createDeliverySchema = z.object({
  bomFileId: z.string().trim().min(1),
  templateId: z.string().trim().optional().nullable(),
  recipient: z.string().trim().max(200).optional(),
  notes: z.string().max(1000).optional(),
  markDelivered: z.boolean().optional(),
})

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:read')
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const bomFileId = url.searchParams.get('bomFileId')?.trim() || undefined
    const limit = Number(url.searchParams.get('limit') || 50)
    const result = await listDeliveryLedger(payload, {
      user: auth.actor,
      customerId,
      bomFileId,
      limit: Number.isFinite(limit) ? limit : 50,
    })
    return NextResponse.json(
      { success: true, data: result.docs, total: result.totalDocs },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:write')
    const body = createDeliverySchema.parse(await request.json().catch(() => ({})))
    const created = await generateDeliveryPackage(payload, {
      bomFileId: body.bomFileId,
      templateId: body.templateId,
      recipient: body.recipient,
      notes: body.notes,
      markDelivered: body.markDelivered,
      user: auth.actor,
    })
    return NextResponse.json({ success: true, data: created }, { status: 201, headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
