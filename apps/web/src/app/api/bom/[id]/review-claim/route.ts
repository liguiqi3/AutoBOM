import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { assignReview, claimReview, releaseReview } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  assigneeId: z.string().min(1).optional(),
  release: z.boolean().optional(),
})

// 复核队列里的一份 BOM（平台蓝图 9.5）：
//   { }                  领取：领给自己（review.claim）
//   { release: true }    释放回队列：自己领取的自己能释放，有 review.assign 的人能释放别人的
//   { assigneeId }       分派给指定的人（review.assign）
// 权限点、数据范围、状态判断与审计都在 review 模块的服务里；这里只解析请求
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { assigneeId, release } = parsed.data
    if (release && assigneeId) return jsonError('释放与分派不能同时指定。', 422)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = release
      ? await releaseReview(payload, { id, user: auth.user })
      : assigneeId
        ? await assignReview(payload, { id, user: auth.user, assigneeId })
        : await claimReview(payload, { id, user: auth.user })
    return jsonOk({ ...result.state, changed: result.changed })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
