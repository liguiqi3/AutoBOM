import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { listLibraryMembers, removeLibraryMember, setLibraryMember } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 物料库成员（清单第 207 节）：GET 列出成员；POST 添加成员或改角色（按 email 或 userId 认人，role 是 viewer / importer / manager）；
// DELETE 移除成员（请求体 { userId }）。作用域：读 libraries:read、写 libraries:write；系统库不共享（422）
const setSchema = z.object({
  email: z.string().trim().max(254).optional(),
  userId: z.string().trim().max(100).optional(),
  role: z.enum(['viewer', 'importer', 'manager']),
})
const removeSchema = z.object({ userId: z.string().trim().min(1).max(100) })

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:read')
    const { id } = await context.params
    const members = await listLibraryMembers(payload, { user: auth.actor, libraryId: id })
    return NextResponse.json({ success: true, data: members }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const body = setSchema.parse(await request.json().catch(() => ({})))
    if (!body.email && !body.userId) return jsonError('请提供成员的 email 或 userId。', 422, undefined, undefined, { headers })
    const { id } = await context.params
    const member = await setLibraryMember(payload, { user: auth.actor, libraryId: id, email: body.email, userId: body.userId, role: body.role })
    return NextResponse.json({ success: true, data: member }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const body = removeSchema.parse(await request.json().catch(() => ({})))
    const { id } = await context.params
    const result = await removeLibraryMember(payload, { user: auth.actor, libraryId: id, userId: body.userId })
    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
