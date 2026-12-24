import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { deleteLibrary, libraryApiView, renameLibrary } from '@/modules/materials'
import type { MaterialLibrary } from '@/payload-types'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 一个物料库（清单第 206 节）：GET 读（读不到的库按不存在回 404，不告诉别人这个库在不在）、
// PATCH 改名或改说明（没带的字段不动）、DELETE 删除（系统库不能删；库里的物料被引用时不能删）。
// 归属、权限与引用核对都在物料模块的服务里
const patchSchema = z.object({
  name: z.string().trim().min(1).max(61).optional(),
  description: z.string().trim().max(501).optional(),
})

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:read')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const library = (await payload
      .findByID({ collection: 'material-libraries', id, depth: 0, user: auth.actor, overrideAccess: false, disableErrors: true })
      .catch(() => null)) as MaterialLibrary | null
    if (!library) return jsonError('物料库不存在。', 404, undefined, undefined, { headers })
    return NextResponse.json({ success: true, data: libraryApiView(library) }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const { id } = await context.params
    const body = patchSchema.parse(await request.json().catch(() => ({})))
    const library = await renameLibrary(payload, { user: auth.actor, id, name: body.name, description: body.description })
    return NextResponse.json({ success: true, data: libraryApiView(library) }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const { id } = await context.params
    const result = await deleteLibrary(payload, { user: auth.actor, id })
    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
