import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { createExportTemplate, listExportTemplates } from '@/modules/bom'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const statusParam = url.searchParams.get('status')
    const status = statusParam === 'active' || statusParam === 'archived' || statusParam === 'all' ? statusParam : 'all'
    const templates = await listExportTemplates(payload, auth.user, { customerId, status })
    return jsonOk({ templates })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = await request.json().catch(() => null)
    const template = await createExportTemplate(payload, auth.user, body)
    return jsonOk({ template }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
