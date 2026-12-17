import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { countUnreadNotifications, markNotificationsRead } from '@/modules/notify'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// { ids: […] } 把指定的几条标为已读；{ all: true } 把自己的全部未读标为已读
const schema = z.union([
  z.object({ ids: z.array(z.string().min(1)).min(1).max(200) }),
  z.object({ all: z.literal(true) }),
])

// 标已读（平台蓝图 9.5）。只能改到自己名下的通知：条件里带着接收人，给了别人的通知 ID 也改不动、不计入返回的条数。
// 集合自己的 REST 更新是关闭的，标已读只走这里
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再处理通知。', 401)

    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const me = { id: String(auth.user.id) }
    const updated = await markNotificationsRead(payload, me, parsed.data)
    return jsonOk({ updated, unread: await countUnreadNotifications(payload, me) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
