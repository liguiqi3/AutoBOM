import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { loadMaintenanceDesk } from '@/modules/platform'

export const runtime = 'nodejs'

// 后台「数据维护」页的数据：最近一次存储对账的结果与样例、保留期设置与可清理条数、最近的维护记录。
// 要「数据维护」权限点：样例里带着存储键。登录状态从请求头里取（Next 把请求本身交给处理函数）
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后再查看数据维护。', 401)
    if (!can(auth.user, 'data.maintain')) return jsonError(deniedMessage('data.maintain'), 403)
    return jsonOk({ desk: await loadMaintenanceDesk(payload) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
