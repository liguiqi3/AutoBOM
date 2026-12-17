import { headers as getHeaders } from 'next/headers'
import { localeOfRequest } from '@/i18n/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { mergeBomFiles } from '@/modules/bom'

export const runtime = 'nodejs'

const mergeBodySchema = z.object({
  sourceBomIds: z.array(z.string().min(1)),
  versionLabel: z.string(),
  projectId: z.string().nullable().optional(),
  notes: z.string().max(2000).optional(),
  runMatching: z.boolean().optional(),
})

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再合并 BOM。', 401)
    const body = mergeBodySchema.parse(await request.json().catch(() => ({})))
    const result = await mergeBomFiles(payload, {
      sourceBomIds: body.sourceBomIds,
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
