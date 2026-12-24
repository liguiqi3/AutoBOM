import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { listLibraryRevisions, restoreLibraryRevision } from '@/modules/materials'

export const runtime = 'nodejs'

// 物料库的修订历史（清单第 207 节）：GET 列出修订（从新到旧，不带快照正文，只有差异摘要）；
// POST { revision } 把库回滚到这一版，写成新的一个修订（不删历史）。权限与能否回滚在服务里判
const restoreSchema = z.object({ revision: z.coerce.number().int().min(1).max(1_000_000) })

export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    return jsonOk({ revisions: await listLibraryRevisions(payload, { user: auth.user, libraryId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const parsed = restoreSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { id } = await context.params
    const result = await restoreLibraryRevision(payload, { user: auth.user, libraryId: id, revision: parsed.data.revision })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
