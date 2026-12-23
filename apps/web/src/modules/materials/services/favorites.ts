import type { Payload } from 'payload'

import type { Actor } from '@/lib/access/policy'
import type { Material, MaterialFavorite } from '@/payload-types'

import { findReadableMaterial } from './libraries'

// 物料收藏的服务（资料这一轮）：收藏、取消、列表。集合配置在 collections/MaterialFavorites.ts；
// 一人一料一条的唯一约束在库上，应用层在收藏前先查一次（幂等：重复收藏不报错、保留第一条的收藏时间）。
// 抛给路由的都是带状态码的 Error（4xx 的原因会按请求语言取词，见 i18n/apiMessages 的登记）
export const FAVORITE_SIGNIN_REQUIRED = '请先登录后再收藏物料。'
export const FAVORITE_MATERIAL_MISSING = '物料不存在或已下架，不能收藏。'

const denial = (message: string, status: number) => Object.assign(new Error(message), { status })

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 收藏状态：本人对某料的收藏记录（没有就是 null）
export const findFavorite = async (
  payload: Payload,
  input: { userId: string; materialId: string },
): Promise<MaterialFavorite | null> => {
  const found = await payload.find({
    collection: 'material-favorites',
    where: { and: [{ user: { equals: input.userId } }, { material: { equals: input.materialId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] ?? null
}

// 收藏 / 取消（资料这一轮的接口口径）：favorite 给 true 收藏、false 取消；不给就按现状切换。
// 幂等：已收藏再收藏、没收藏再取消都是成功，返回操作后的状态。删除按归属核对过才删（集合的 delete 访问是关着的）
export const setMaterialFavorite = async (
  payload: Payload,
  input: { user: NonNullable<Actor>; materialId: string; favorite?: boolean },
): Promise<{ favorited: boolean }> => {
  const userId = String(input.user.id)
  // 物料要存在、有效，并且在这个人读得到的库里（系统库与他自己的私有库，清单第 205 节）：按访问控制取，
  // 别人私有库里的料对他来说等于不存在。收藏一个已下架（isActive = false）的物料没有意义，回可读的原因
  const material = await findReadableMaterial(payload, input.materialId, input.user)
  if (!material || material.isActive === false) throw denial(FAVORITE_MATERIAL_MISSING, 422)

  const existing = await findFavorite(payload, { userId, materialId: input.materialId })
  const wantFavorited = input.favorite ?? !existing

  if (wantFavorited && !existing) {
    try {
      await payload.create({
        collection: 'material-favorites',
        data: { user: userId, material: input.materialId },
        overrideAccess: true,
        // 集合的 beforeChange 钩子要求在登录态下写（防 REST / 后台直接写）；应用服务带这个标记放行
        context: { favoriteInternalWrite: true },
      })
    } catch (error) {
      // 并发的同一次收藏（两个页签、两台设备同时点星标）：后到的撞 user_material_idx 唯一约束。
      // 重查一次确认记录在就按「已收藏」成功返回（幂等口径）；查不到的说明是别的错，照常抛给路由
      const concurrent = await findFavorite(payload, { userId, materialId: input.materialId })
      if (!concurrent) throw error
    }
    return { favorited: true }
  }
  if (!wantFavorited && existing) {
    await payload.delete({ collection: 'material-favorites', id: existing.id, overrideAccess: true })
  }
  return { favorited: wantFavorited }
}

// 我的收藏列表（分页）：按收藏时间倒序。只列出这个人现在还读得到的物料：物料按访问控制取（清单第 205 节——
// 物料库属于建立它的账号，收藏之后读不到的料不展示）。总数仍是他收藏的条数；列表页只展示，
// 点进详情时物料页自己的访问控制照常守着
export const listFavorites = async (
  payload: Payload,
  input: { user: NonNullable<Actor>; page?: number; limit?: number },
): Promise<{
  docs: Array<{ id: string; favoritedAt: string; material: Material }>
  totalDocs: number
  page: number
  totalPages: number
}> => {
  const page = Math.max(1, input.page ?? 1)
  const limit = Math.min(100, Math.max(1, input.limit ?? 20))
  const found = await payload.find({
    collection: 'material-favorites',
    where: { user: { equals: String(input.user.id) } },
    sort: '-createdAt',
    depth: 0,
    page,
    limit,
    overrideAccess: true,
  })
  const materialIds = found.docs.map((doc) => relationId(doc.material)).filter(Boolean)
  const materials = materialIds.length
    ? await payload.find({ collection: 'materials', where: { id: { in: materialIds } }, limit: materialIds.length, depth: 0, user: input.user as never, overrideAccess: false })
    : { docs: [] }
  const byId = new Map(materials.docs.map((doc) => [String(doc.id), doc as Material]))
  return {
    docs: found.docs.flatMap((doc) => {
      const material = byId.get(relationId(doc.material))
      return material ? [{ id: doc.id, favoritedAt: doc.createdAt, material }] : []
    }),
    totalDocs: found.totalDocs,
    page: found.page ?? page,
    totalPages: found.totalPages ?? 1,
  }
}
