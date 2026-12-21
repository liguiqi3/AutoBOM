import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { listFavorites } from '@/modules/materials'

export const runtime = 'nodejs'

// 我的收藏列表（资料这一轮）：GET /api/account/favorites?page=1&limit=20。
// 只有本人的收藏（别人的看不见，也没有 list 权限给管理员——收藏是个人偏好）；
// 每条带物料快照（AB 编号、名称、制造商、料号）与收藏时间，行链到物料详情（工作台页面 /account/favorites 用同一服务）
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    const params = new URL(request.url).searchParams
    const page = Number(params.get('page')) || 1
    const limit = Number(params.get('limit')) || 20

    const result = await listFavorites(payload, { userId: String(auth.user.id), page, limit })
    return jsonOk({
      favorites: result.docs.map((row) => ({
        id: row.id,
        favoritedAt: row.favoritedAt,
        material: {
          id: row.material.id,
          materialCode: row.material.materialCode,
          normalizedName: row.material.normalizedName,
          manufacturer: row.material.manufacturer ?? '',
          manufacturerPN: row.material.manufacturerPN ?? '',
        },
      })),
      totalDocs: result.totalDocs,
      page: result.page,
      totalPages: result.totalPages,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
