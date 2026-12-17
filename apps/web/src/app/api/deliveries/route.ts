import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { LOCALES } from '@/i18n/config'
import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { generateDeliveryPackage, listDeliveryLedger } from '@/modules/conversion'

export const runtime = 'nodejs'

const createDeliverySchema = z.object({
  bomFileId: z.string().trim().min(1),
  templateId: z.string().trim().optional().nullable(),
  recipient: z.string().trim().max(200).optional(),
  notes: z.string().max(1000).optional(),
  markDelivered: z.boolean().optional(),
  // 导出语言：不传时取界面语言
  locale: z.enum(LOCALES).optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const bomFileId = url.searchParams.get('bomFileId')?.trim() || undefined
    const limit = Number(url.searchParams.get('limit') || 50)
    const result = await listDeliveryLedger(payload, {
      user: auth.user,
      customerId,
      bomFileId,
      limit: Number.isFinite(limit) ? limit : 50,
    })
    return jsonOk({ records: result.docs, total: result.totalDocs })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = createDeliverySchema.parse(await request.json().catch(() => ({})))
    const created = await generateDeliveryPackage(payload, {
      bomFileId: body.bomFileId,
      templateId: body.templateId,
      recipient: body.recipient,
      notes: body.notes,
      markDelivered: body.markDelivered,
      locale: body.locale ?? (await localeOfRequest(request)),
      user: auth.user,
    })
    return jsonOk(created, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
