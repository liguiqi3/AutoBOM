import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { createLibrary, listLibraryViews } from '@/modules/materials'

export const runtime = 'nodejs'

// 我的物料库（清单第 205 节）：GET 列出这个人用得了的物料库（系统库 + 自己的私有库），POST 新建自己的私有库。
// 权限、同名核对、数量上限都在物料模块的服务里（services/libraries.ts），这里只解析请求。
// 原因文案由服务抛出（4xx 的原文登记在 i18n/apiMessages）
const createInputSchema = z.object({
  name: z.string().trim().min(1).max(61),
  description: z.string().trim().max(501).optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'materials.read') && !can(auth.user, 'libraries.own')) return jsonError('当前账号没有查看物料库的权限。', 403)
    return jsonOk({ docs: await listLibraryViews(payload, auth.user) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const parsed = createInputSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const library = await createLibrary(payload, { user: auth.user, name: parsed.data.name, description: parsed.data.description })
    return jsonOk({ doc: { id: String(library.id), name: library.name || '' } })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
