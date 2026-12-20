import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { syncMaterialUsages } from '@/modules/materials'

export const runtime = 'nodejs'

// 管理员手动触发一轮物料使用的同步（清单第 196 节，需求 R3）：与 Worker 的每分钟定时轮是同一个服务，
// 服务里有数据库级的锁，两轮并发时后到的直接跳过（这里回 409，等下一轮即可）。首轮等于全量回填，可能要跑一阵
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后再触发物料使用同步。', 401)
    if (!can(auth.user, 'data.maintain')) return jsonError(deniedMessage('data.maintain'), 403)

    const summary = await syncMaterialUsages(payload)
    if (summary.mode === 'skipped') {
      return jsonError('物料复用统计已有一轮同步在跑，请稍后再试。', 409)
    }
    return jsonOk({ summary })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
