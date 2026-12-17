import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { findRequestError, requestErrorAccountLabels } from '@/modules/platform'

// 运维台按追踪号查接口错误记录（清单第 141 节）：GET /api/admin/request-errors?requestId=<追踪号>。
// 要「后台：进入」权限点，与 request-errors 集合的读取权限一致；查不到回 record: null（追踪号格式不对也按查不到）。
// 记录里的原因与调用栈是脱敏之后的原文（服务端日志里有整份），只给管理员看；账号另给邮箱做叫法
export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    const requestId = new URL(request.url).searchParams.get('requestId') ?? ''
    const record = await findRequestError(payload, requestId, auth.user)
    const accountLabel = record ? ((await requestErrorAccountLabels(payload, [record]))[record.userId ?? ''] ?? null) : null
    return jsonOk({ record, accountLabel })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
