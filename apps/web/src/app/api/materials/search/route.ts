import { headers as getHeaders } from 'next/headers'
import type { Where } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import type { Material } from '@/payload-types'
import { can } from '@/lib/access/policy'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 关联字段展开后是文档，没展开时是 ID：统一回 ID
const relationId = (value: string | { id: string } | null | undefined): string =>
  typeof value === 'string' ? value : value && typeof value === 'object' ? String(value.id) : ''

// 物料轻量搜索（v0.5.2 规则中心）：真值表“期望物料”绑定等场景的候选项查询
// 返回精简字段（编码/名称/厂商PN/分类），上限 10 条，避免大 payload。
// 物料变更申请的表单选物料时也用它：另带回物料主档上的几个字段（分类、所属类目、制造商、封装、生命周期、是否有效），
// 选中之后「修改申请」的表单按当前值预填、只提交改动的字段，不用再取一次。
// 物料库换用 AB 编号后（清单第 194 节），手里拿着老图纸/旧工作簿的人按原编号也要能搜到物料：
// 有「数据：维护」权限（与 legacyCode 的字段级读取同一口径）的账号额外按原编号（legacyCode）匹配；
// 返回里只出新的 AB 编号，不出原编号
export const GET = async (request: Request) => {
  try {
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    // 与其它自定义路由口径一致：未登录明确返回 401，而不是静默返回空结果
    if (!auth.user) return jsonError('请先登录。', 401)
    if (q.length < 1) return jsonOk({ docs: [] })

    const clauses: Where[] = [
      { materialCode: { contains: q } },
      { normalizedName: { contains: q } },
      { manufacturerPN: { contains: q } },
    ]
    if (can(auth.user, 'data.maintain')) clauses.push({ legacyCode: { contains: q } })

    const result = await payload.find({
      collection: 'materials',
      user: auth.user,
      where: { or: clauses },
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
