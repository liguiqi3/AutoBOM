import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { deleteLibrary, renameLibrary } from '@/modules/materials'

export const runtime = 'nodejs'

// 我的物料库（清单第 205 节）：PATCH 改名与说明，DELETE 删除。归属核对、被引用时拒绝删除都在服务里；
// 系统库不能删、不能在这里改名（它是平台维护的）
const renameInputSchema = z.object({
  name: z.string().trim().min(1).max(61).optional(),
  description: z.string().trim().max(501).optional(),
})

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    const parsed = renameInputSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    if (parsed.data.name === undefined && parsed.data.description === undefined) return jsonError('请求参数不合法。', 422)
    const library = await renameLibrary(payload, { user: auth.user, id, name: parsed.data.name, description: parsed.data.description })
    return jsonOk({ doc: { id: String(library.id), name: library.name || '', description: library.description || '' } })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    const result = await deleteLibrary(payload, { user: auth.user, id })
    return jsonOk({ id: result.id, name: result.name, materials: result.materials })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
