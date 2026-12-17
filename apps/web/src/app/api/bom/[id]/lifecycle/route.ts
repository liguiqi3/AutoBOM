import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { loadBomLifecycle, transitionBomLifecycle } from '@/modules/bom'

export const runtime = 'nodejs'

const transitionBodySchema = z.object({
  action: z.string().min(1),
  note: z.string().max(2000).optional(),
})

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看 BOM 状态。', 401, undefined, await localeOfRequest(_request))
    const view = await loadBomLifecycle(payload, { bomFileId: id, user: auth.user })
    return jsonOk(view)
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(_request), _request)
  }
}

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再操作 BOM 状态。', 401, undefined, await localeOfRequest(request))
    const body = transitionBodySchema.parse(await request.json().catch(() => ({})))
    const view = await transitionBomLifecycle(payload, {
      bomFileId: id,
      user: auth.user,
      action: body.action,
      note: body.note,
    })
    return jsonOk(view)
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(request), request)
  }
}
