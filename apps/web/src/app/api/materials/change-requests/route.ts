import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { createMaterialChangeRequest } from '@/modules/materials'

export const runtime = 'nodejs'

const createRequestSchema = z.object({
  requestType: z.enum(['create', 'update', 'deprecate', 'merge']),
  targetMaterialId: z.string().trim().optional().nullable(),
  duplicateMaterialId: z.string().trim().optional().nullable(),
  proposedChanges: z.record(z.string(), z.unknown()).default({}),
  reason: z.string().trim().min(1).max(2000),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看物料变更申请。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)
    const url = new URL(request.url)
    const status = url.searchParams.get('status')?.trim() || ''
    // 分页：默认仍是最新的一页 100 条；page 从 1 起，limit 最大 100
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 100))
    const res = await payload.find({
      collection: 'material-change-requests',
      where: status && ['pending', 'approved', 'rejected'].includes(status) ? { status: { equals: status } } : undefined,
      sort: '-createdAt',
      limit,
      page,
      depth: 1,
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ requests: res.docs, total: res.totalDocs, page, limit })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = createRequestSchema.parse(await request.json().catch(() => ({})))
    const created = await createMaterialChangeRequest(payload, {
      requestType: body.requestType,
      targetMaterialId: body.targetMaterialId,
      duplicateMaterialId: body.duplicateMaterialId,
      proposedChanges: body.proposedChanges,
      reason: body.reason,
      user: auth.user,
    })
    return jsonOk({ request: created }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
