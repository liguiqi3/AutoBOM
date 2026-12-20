import { can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { loadBomReuseSummary } from '@/modules/materials'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 一份 BOM 的复用率（清单第 196 节，需求 R3）：用到「在这份 BOM 首次导入之前、别的项目已经用过」的物料的行数
// ÷ 已确认物料的行数。没有已确认物料的行时 reuseRate 为 null（调用方不显示）。口径见物料模块 services/usage.ts
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: request.headers })
    if (!auth.user) return jsonError('请先登录后查看 BOM 复用率。', 401)

    const bomFile = await payload.findByID({ collection: 'bom-files', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)
    if (!can(auth.user, 'bom.read') || !canAccessCustomer(auth.user, relationId(bomFile.customer))) {
      return jsonError('当前账号无权查看该客户的 BOM。', 403)
    }

    const summary = await loadBomReuseSummary(payload, id)
    return jsonOk({ reuse: summary })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
