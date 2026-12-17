import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { PROJECT_MESSAGES, createProject, listProjects } from '@/modules/customers'

export const runtime = 'nodejs'

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(60).optional(),
  customerId: z.string().min(1),
  status: z.enum(['active', 'on_hold', 'archived']).optional(),
  notes: z.string().max(2000).optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const projects = await listProjects(payload, auth.user, {
      customerId: url.searchParams.get('customerId') || undefined,
      status: url.searchParams.get('status') || undefined,
      q: url.searchParams.get('q') || undefined,
    })
    return jsonOk({ projects })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    // 权限优先于参数校验
    if (!auth.user) return jsonError(PROJECT_MESSAGES.SIGN_IN_REQUIRED, 401)
    if (!can(auth.user, 'customers.write')) return jsonError(PROJECT_MESSAGES.WRITE_DENIED, 403)
    const raw = await parseRequestJSON(request)
    const parsed = createSchema.safeParse(raw)
    if (!parsed.success) return jsonError('项目参数不合法。', 422, parsed.error.flatten())
    const project = await createProject(payload, auth.user, parsed.data)
    return jsonOk({ project }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
