import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { findReadableMaterial, listMaterialUsageEvents, loadMaterialUsageSummary } from '@/modules/materials'

export const runtime = 'nodejs'

// 一只物料的使用记录（清单第 196 节，需求 R3）：汇总（份数、项目数、第一次 / 最后一次使用）
// 与分页的使用日志（每次复用带项目名、客户名、BOM 名、时间、数量）。业务逻辑在物料模块的服务里，路由只做校验与拼响应；
// 使用数据按调用人的数据范围收窄（与集合 read 策略同一个判定）。登录状态从请求头里取（Next 把请求本身交给处理函数）
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后查看物料使用记录。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)

    const url = new URL(request.url)
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20))

    // 这只物料要在这个人读得到的库里（系统库与他自己的私有库，清单第 205 节）：按访问控制取，别人私有库里的料回「不存在」
    const material = await findReadableMaterial(payload, id, auth.user)
    if (!material) return jsonError('物料不存在。', 404)

    const [summary, events] = await Promise.all([
      loadMaterialUsageSummary(payload, id, auth.user),
      listMaterialUsageEvents(payload, id, { page, limit }, auth.user),
    ])
    return jsonOk({
      summary,
      items: events.items,
      pagination: { page, limit, totalDocs: events.totalDocs },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
