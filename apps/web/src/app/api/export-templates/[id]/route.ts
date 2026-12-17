import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { deleteExportTemplate, duplicateExportTemplate, getExportTemplate, updateExportTemplate } from '@/modules/bom'

export const runtime = 'nodejs'

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const template = await getExportTemplate(payload, id, auth.user)
    return jsonOk({ template })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = await request.json().catch(() => null)
    const template = await updateExportTemplate(payload, id, auth.user, body)
    return jsonOk({ template })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const deleted = await deleteExportTemplate(payload, id, auth.user)
    return jsonOk({ deleted })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

// POST /api/export-templates/[id]：复制一份模板（新编码、默认非默认）
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const template = await duplicateExportTemplate(payload, id, auth.user)
    return jsonOk({ template }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
