import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { loadMaterialUsageStats } from '@/modules/materials'

export const runtime = 'nodejs'

// 复用统计（清单第 196 节，需求 R3）：复用最多的一批（默认前 20）、只用过一次的只数、按客户的复用率。
// customerId 限定企业 / 团队（按客户筛），sort = code 时按物料编码排。统计口径见物料模块 services/usage.ts 的文件头；
// 统计按调用人的数据范围收窄（与集合 read 策略同一个判定）。登录状态从请求头里取（Next 把请求本身交给处理函数）
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后查看物料复用统计。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)

    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const sortParam = url.searchParams.get('sort')?.trim()
    const sort = sortParam === 'code' ? ('code' as const) : ('reuse' as const)
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20))

    const stats = await loadMaterialUsageStats(payload, { customerId, sort, limit }, auth.user)
    return jsonOk({ stats })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
