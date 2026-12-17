import { headers as getHeaders } from 'next/headers'

import { loadReviewQueue } from '@/modules/review'
import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 复核队列的数据（平台蓝图 9.5）：筛选与分页参数与页面地址相同（status、customer、priority、assignee、due、project、q、sort、page、limit）。
// 工作台的复核队列页在服务端渲染，不调这里；这个接口给脚本与集成用。权限点是 bom.read，数据范围随之生效
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看复核队列。', 401)
    if (!can(auth.user, 'bom.read')) return jsonError(deniedMessage('bom.read'), 403)

    const params: Record<string, string | undefined> = {}
    for (const [key, value] of new URL(request.url).searchParams.entries()) params[key] = value
    return jsonOk({ queue: await loadReviewQueue(auth.user, params) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
