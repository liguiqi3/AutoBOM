import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { addRowComment, COMMENT_BODY_MAX, COMMENT_KINDS, COMMENT_MENTIONS_MAX } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  body: z.string().min(1).max(COMMENT_BODY_MAX),
  kind: z.enum(COMMENT_KINDS).optional(),
  replyToId: z.string().min(1).optional(),
  mentionedUserIds: z.array(z.string().min(1)).max(COMMENT_MENTIONS_MAX).optional(),
})

// 给 BOM 的一行添加评论（平台蓝图 9.5、阶段 3-4）：内部备注（另需「复核：内部备注」权限点）或对客户的提问；
// 可以回复某一条、可以提及别人（被提及的人收站内通知与邮件）。
// 权限点、数据范围、回复与提及的核对、通知都在 review 模块的 addRowComment 里，这里只解析请求
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const comment = await addRowComment(payload, { rowId: id, user: auth.user, comment: parsed.data })
    return jsonOk({ comment })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
