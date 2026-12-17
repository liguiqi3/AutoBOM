import { headers as getHeaders } from 'next/headers'
import { localeOfRequest } from '@/i18n/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { splitBomFile } from '@/modules/bom'

export const runtime = 'nodejs'

const splitBodySchema = z.object({
  rowIds: z.array(z.string().min(1)),
  versionLabel: z.string(),
  projectId: z.string().nullable().optional(),
  notes: z.string().max(2000).optional(),
  runMatching: z.boolean().optional(),
})

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再拆分 BOM。', 401)
    const body = splitBodySchema.parse(await request.json().catch(() => ({})))
    const result = await splitBomFile(payload, {
      sourceBomId: id,
      rowIds: body.rowIds,
      versionLabel: body.versionLabel,
      projectId: body.projectId,
      notes: body.notes,
      runMatching: body.runMatching,
      locale: await localeOfRequest(request),
      user: auth.user,
    })
    return jsonOk(result, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
