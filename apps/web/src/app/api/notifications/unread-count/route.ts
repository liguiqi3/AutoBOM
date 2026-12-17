import { headers as getHeaders } from 'next/headers'

import { countUnreadNotifications } from '@/modules/notify'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 当前登录人的未读通知数。页头的铃铛每分钟轮询一次，所以只查一个数字（走未读的部分索引）
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看通知。', 401)
    return jsonOk({ unread: await countUnreadNotifications(payload, { id: String(auth.user.id) }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
