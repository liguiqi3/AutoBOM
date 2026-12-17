import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { listCategoryTree } from '@/modules/materials'

export const runtime = 'nodejs'

const createCategorySchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  parent: z.string().trim().optional().nullable(),
  description: z.string().max(1000).optional(),
  parameterTemplate: z.array(z.record(z.string(), z.unknown())).optional(),
  sortOrder: z.number().int().optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看物料类目。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)
    const categories = await listCategoryTree(payload)
    return jsonOk({ categories })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再维护物料类目。', 401)
    if (!can(auth.user, 'materials.write')) return jsonError(deniedMessage('materials.write'), 403)
    const body = createCategorySchema.parse(await request.json().catch(() => ({})))
    const created = await payload.create({
      collection: 'material-categories',
      data: {
        code: body.code,
        name: body.name,
        parent: body.parent || undefined,
        description: body.description,
        parameterTemplate: body.parameterTemplate ?? [],
        sortOrder: body.sortOrder ?? 0,
        isActive: true,
      },
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ category: created }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
