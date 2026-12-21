import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { setMaterialFavorite } from '@/modules/materials'

export const runtime = 'nodejs'

// 收藏 / 取消（资料这一轮）：POST /api/materials/[id]/favorite。
// 请求体可选：{ favorite: true | false }——给了就按它来，不给就按现状切换（详情页与检索行的星标都发切换）。
// 幂等：已收藏再收藏、没收藏再取消都按成功回；重复收藏保留第一次的收藏时间（一人一料一条，库里还有唯一索引兜底）。
// 归属人永远是请求者本人：别人的收藏改不了、也看不见。物料不存在或已下架的原因由服务抛出（422，原文登记在 i18n/apiMessages）
const favoriteInputSchema = z.object({ favorite: z.boolean().optional() })

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    const { id } = await context.params
    const parsed = favoriteInputSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const result = await setMaterialFavorite(payload, {
      userId: String(auth.user.id),
      materialId: id,
      favorite: parsed.data.favorite,
    })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
