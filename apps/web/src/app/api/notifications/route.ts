import { headers as getHeaders } from 'next/headers'

import { isNotificationCategory, isNotificationKind, listNotifications } from '@/modules/notify'
import { getLocale } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 当前登录人的站内通知（平台蓝图 9.5 / 9.6），按时间倒序。只有本人能读——服务里按登录人过滤。
// 查询参数：unread=1 只看未读；page、limit 分页（每页最多 50 条）。
// 返回的每一条带着按请求语言渲染好的标题与正文（title、body），也带着原始的类型与参数（kind、data）
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看通知。', 401)

    const query = new URL(request.url).searchParams
    const page = Number(query.get('page')) || 1
    const limit = Number(query.get('limit')) || undefined
    const unreadOnly = ['1', 'true'].includes(query.get('unread') || '')
    const rawCategory = query.get('category') || ''
    const rawKind = query.get('kind') || ''
    const category = isNotificationCategory(rawCategory) ? rawCategory : undefined
    const kind = isNotificationKind(rawKind) ? rawKind : undefined

    const result = await listNotifications(payload, { id: String(auth.user.id) }, { page, limit, unreadOnly, category, kind }, await getLocale())
    return jsonOk({ ...result })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
