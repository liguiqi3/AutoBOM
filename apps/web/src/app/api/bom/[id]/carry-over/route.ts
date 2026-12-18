import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { carryOverVersionReviews } from '@/modules/bom'
import { CARRY_OVER_MESSAGES } from '@/modules/review'

export const runtime = 'nodejs'

const schema = z.object({
  baseBomId: z.string().min(1),
  rowIds: z.array(z.string().min(1)).max(2000).optional(),
  includeRefdesMoved: z.boolean().optional(),
})

// 跨版沿用人工复核结论（蓝图 4.4、阶段 5 N5-02）：POST /api/bom/[id]/carry-over。
// 清单第 192 节起：被沿用那一行在旧版上引用的子 BOM 一起带到新版（结果里的 subBomReferences），带不过去的逐行列出原因
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    // 权限判断先于参数校验
    if (!auth.user) return jsonError(CARRY_OVER_MESSAGES.SIGN_IN_REQUIRED, 401)
    if (!can(auth.user, 'bom.review')) return jsonError(CARRY_OVER_MESSAGES.REVIEW_DENIED, 403)

    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('沿用结论的请求参数不合法。', 422, parsed.error.flatten())

    const result = await carryOverVersionReviews(payload, {
      baseBomId: parsed.data.baseBomId,
      targetBomId: id,
      user: auth.user,
      rowIds: parsed.data.rowIds,
      includeRefdesMoved: parsed.data.includeRefdesMoved,
    })
    return jsonOk({ carryOver: result })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
