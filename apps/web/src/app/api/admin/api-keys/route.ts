import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { createApiKey, type ApiKeyScope } from '@/modules/platform'
import { APIError } from 'payload'

export const runtime = 'nodejs'

const createKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z
    .array(
      z.enum([
        'boms:read',
        'boms:write',
        'materials:read',
        'materials:write',
        'deliveries:read',
        'deliveries:write',
        'reports:read',
        'webhooks:manage',
        'reviews:write',
      ]),
    )
    .min(1),
  ownerId: z.string().trim().optional(),
  allowedCustomers: z.array(z.string().trim()).optional(),
  rateLimitPerMinute: z.number().int().min(10).max(10000).optional(),
  // 每日转化额度：留空或 null 表示不限
  dailyConversionQuota: z.number().int().min(1).max(1000000).nullable().optional(),
  expiresAt: z.string().datetime().optional().nullable(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    if (!can(auth.user, 'admin.access')) throw new APIError(deniedMessage('admin.access'), 403)
    const list = await payload.find({
      collection: 'api-keys',
      sort: '-createdAt',
      limit: 100,
      depth: 1,
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ keys: list.docs, total: list.totalDocs })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = createKeySchema.parse(await request.json().catch(() => ({})))
    const created = await createApiKey(payload, {
      name: body.name,
      scopes: body.scopes as ApiKeyScope[],
      ownerId: body.ownerId,
      allowedCustomers: body.allowedCustomers,
      rateLimitPerMinute: body.rateLimitPerMinute,
      dailyConversionQuota: body.dailyConversionQuota,
      expiresAt: body.expiresAt,
      actor: auth.user,
    })
    return jsonOk(created, { status: 201 })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
