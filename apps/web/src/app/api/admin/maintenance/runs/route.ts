import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { requestMaintenanceRun } from '@/modules/platform'

export const runtime = 'nodejs'

const requestSchema = z.object({
  kind: z.enum(['storage_scan', 'storage_sweep', 'retention']),
  // 回收孤儿对象不可恢复：页面确认之后才带着 confirm 提交
  confirm: z.boolean().optional(),
})

// 发起一轮人工维护（存储对账 / 回收孤儿对象 / 保留期清理）：建一条「排队中」的维护记录并与写外箱同一事务提交，
// 由 Worker 执行。要「数据维护」权限点。登录状态从请求头里取（Next 把请求本身交给处理函数）
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后再发起数据维护。', 401)
    if (!can(auth.user, 'data.maintain')) return jsonError(deniedMessage('data.maintain'), 403)
    const body = requestSchema.parse(await request.json().catch(() => ({})))
    if (body.kind === 'storage_sweep' && body.confirm !== true) {
      return jsonError('回收孤儿对象不可恢复，请确认后再提交。', 422, { code: 'confirm_required' })
    }
    const { runId } = await requestMaintenanceRun(payload, { kind: body.kind, requestedBy: String(auth.user.id) })
    return jsonOk({ runId, status: 'queued' }, { status: 202 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
