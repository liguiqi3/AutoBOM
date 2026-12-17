import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { APPROVAL_NOTE_MAX, decideApproval, requestApproval } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  action: z.enum(['request', 'approve', 'reject']),
  // 驳回时必填（服务里核对），通过时可选
  note: z.string().max(APPROVAL_NOTE_MAX).optional(),
})

// 四眼审批（平台蓝图 9.5、阶段 3-5）：
//   { action: 'request' }               申请审批：复核完成之后，有「人工确认」权限点的人
//   { action: 'approve' | 'reject' }   审批：要有「复核：四眼审批」，且不是申请人、没参与过这份 BOM 的复核
// 权限点、数据范围、状态判断、审计与通知都在 review 模块的 approval.ts 里，这里只解析请求
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { action, note } = parsed.data
    const approval =
      action === 'request'
        ? await requestApproval(payload, { bomFileId: id, user: auth.user })
        : await decideApproval(payload, { bomFileId: id, user: auth.user, decision: action, note })
    return jsonOk({ approval })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
