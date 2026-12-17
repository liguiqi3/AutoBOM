import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import type { Material } from '@/payload-types'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 关联字段展开后是文档，没展开时是 ID：统一回 ID
const relationId = (value: string | { id: string } | null | undefined): string =>
  typeof value === 'string' ? value : value && typeof value === 'object' ? String(value.id) : ''

// 物料轻量搜索（v0.5.2 规则中心）：真值表“期望物料”绑定等场景的候选项查询
// 返回精简字段（编码/名称/厂商PN/分类），上限 10 条，避免大 payload。
// 物料变更申请的表单选物料时也用它：另带回物料主档上的几个字段（分类、所属类目、制造商、封装、生命周期、是否有效），
// 选中之后「修改申请」的表单按当前值预填、只提交改动的字段，不用再取一次
export const GET = async (request: Request) => {
  try {
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    // 与其它自定义路由口径一致：未登录明确返回 401，而不是静默返回空结果
    if (!auth.user) return jsonError('请先登录。', 401)
    if (q.length < 1) return jsonOk({ docs: [] })

    const result = await payload.find({
      collection: 'materials',
      user: auth.user,
      where: {
        or: [
          { materialCode: { contains: q } },
          { normalizedName: { contains: q } },
          { manufacturerPN: { contains: q } },
        ],
      },
      limit: 10,
      sort: 'materialCode',
    })

    return jsonOk({
      docs: result.docs.map((doc: Material) => ({
        id: doc.id,
        materialCode: doc.materialCode,
        normalizedName: doc.normalizedName || '',
        manufacturerPN: doc.manufacturerPN || '',
        category: doc.category || '',
        categoryNode: relationId(doc.categoryNode),
        manufacturer: doc.manufacturer || '',
        manufacturerRef: relationId(doc.manufacturerRef),
        defaultPackage: doc.defaultPackage || '',
        lifecycleStatus: doc.lifecycleStatus || 'unknown',
        isActive: doc.isActive === true,
      })),
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
