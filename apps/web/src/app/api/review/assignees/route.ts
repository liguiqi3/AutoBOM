import { headers as getHeaders } from 'next/headers'

import { listReviewAssignees } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 分派时的候选人名单（平台蓝图 9.5）：某个客户名下可以被分派的人——账号启用、有「人工确认」权限点、能访问这个客户。
// 只给有 review.assign 的人用；返回的只有 ID 与显示名，不暴露账号的其它信息
export const GET = async (request: Request) => {
  try {
    const customerId = new URL(request.url).searchParams.get('customerId')?.trim() || ''
    if (!customerId) return jsonError('请选择客户。', 422)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const assignees = await listReviewAssignees(payload, { user: auth.user, customerId })
    return jsonOk({ assignees })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
