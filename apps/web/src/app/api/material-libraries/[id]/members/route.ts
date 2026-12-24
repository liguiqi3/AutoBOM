import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { listLibraryMembers, removeLibraryMember, setLibraryMember } from '@/modules/materials'

export const runtime = 'nodejs'

// 一个物料库的成员（清单第 207 节）：GET 列出成员；POST 添加成员或改角色（按邮箱或账号 ID 认人）；DELETE 移除成员。
// 谁能看、谁能改、角色取值、"系统库不共享"、"建立人不用加"、"上限 50 人"都在物料模块的服务里，这里只解析请求
const setSchema = z.object({
  email: z.string().trim().max(254).optional(),
  userId: z.string().trim().max(100).optional(),
  role: z.enum(['viewer', 'importer', 'manager']),
})
const removeSchema = z.object({ userId: z.string().trim().min(1).max(100) })

export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    return jsonOk({ members: await listLibraryMembers(payload, { user: auth.user, libraryId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const parsed = setSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    if (!parsed.data.email && !parsed.data.userId) return jsonError('请填写成员的邮箱。', 422)
    const { id } = await context.params
    const member = await setLibraryMember(payload, { user: auth.user, libraryId: id, email: parsed.data.email, userId: parsed.data.userId, role: parsed.data.role })
    return jsonOk({ member })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const parsed = removeSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { id } = await context.params
    return jsonOk(await removeLibraryMember(payload, { user: auth.user, libraryId: id, userId: parsed.data.userId }))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
