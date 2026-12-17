import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { PROJECT_MESSAGES, deleteProject, getProject, updateProject } from '@/modules/customers'

export const runtime = 'nodejs'

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  code: z.string().trim().max(60).optional(),
  customerId: z.string().min(1).optional(),
  status: z.enum(['active', 'on_hold', 'archived']).optional(),
  notes: z.string().max(2000).optional(),
})

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const project = await getProject(payload, id, auth.user)
    return jsonOk({ project })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(PROJECT_MESSAGES.SIGN_IN_REQUIRED, 401)
    if (!can(auth.user, 'customers.write')) return jsonError(PROJECT_MESSAGES.WRITE_DENIED, 403)
    const parsed = updateSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('项目参数不合法。', 422, parsed.error.flatten())
    const project = await updateProject(payload, id, auth.user, parsed.data)
    return jsonOk({ project })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = await deleteProject(payload, id, auth.user)
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
