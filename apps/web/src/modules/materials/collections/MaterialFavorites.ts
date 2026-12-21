import type { CollectionBeforeChangeHook, CollectionConfig } from 'payload'
import { APIError } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

import { FAVORITE_SIGNIN_REQUIRED } from '../services/favorites'

// 收藏要登录：集合的访问控制里拿不到「有没有走应用路由」，这里按 req.user 判。
// 应用的服务（setMaterialFavorite）经 Local API 写、不带 req.user，用 req.context 的 favoriteInternalWrite 标记放行，
// 归属人取它传进来的 user；标记由本进程的代码设置，外部 HTTP 请求伪造不出来。
// 原因用中文原文抛（经应用路由时钩子拿到的是默认语言），路由层按请求语言取词（i18n/apiMessages 登记了这一句）
const requireUser: CollectionBeforeChangeHook = ({ data, req }) => {
  const next = data as Record<string, unknown>
  if (req.context?.favoriteInternalWrite === true) {
    if (typeof next.user !== 'string' || next.user.trim() === '') throw new APIError(FAVORITE_SIGNIN_REQUIRED, 401)
    return data
  }
  if (!req.user) throw new APIError(FAVORITE_SIGNIN_REQUIRED, 401)
  // 归属人永远是自己：接口与后台表单都改不了别人的收藏。更新时按 originalDoc 的归属算
  next.user = String(req.user.id)
  return data
}

// 物料收藏（资料这一轮）：一个人对一个物料至多一条。读只有本人（管理员也不看别人的收藏清单：
// 这是个人偏好，不是需要托管的历史记录）；收藏与取消走 api/materials/[id]/favorite，列表走 /account/favorites。
// 放在 materials 模块（不进 identity）：这张表的业务对象是物料，用户只是归属人——个人正则规则放 rules 模块、
// 归属人是 owner，是同一种归属关系；identity 只管账号本身。跨模块一律经 materials 的 index.ts。
// 级联：删账号时在 users 的删除钩子里按归属人清掉；删物料时在 materials 的删除钩子里按物料清掉——
// 外键照「按配置推送」生成的是 set null（迁移里同名同行为），真正的连带删除都发生在行删除之前
export const MaterialFavorites: CollectionConfig = {
  slug: 'material-favorites',
  labels: N('物料收藏', 'Material favorite', 'Material Favorites'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['user', 'material', 'createdAt'],
    listSearchableFields: ['material'],
    useAsTitle: 'material',
    group: L('主数据', 'Master data'),
  },
  access: {
    // 只要有账号就能收藏自己看得到的物料；物料页与检索本身要 materials.read，收藏入口也在那里
    create: allow('materials.read'),
    // 只读自己的：别人的收藏清单看不到（接口与后台列表都是这个范围）
    read: ({ req }) => (req.user ? { user: { equals: req.user.id } } : false),
    update: () => false,
    // 删除走应用层：收藏 / 取消的接口先查归属再用 overrideAccess 删（这里不给任何直接删除的口子，
    // REST 与后台都删不了别人的收藏）；删账号 / 删物料的级联也在集合钩子里带 overrideAccess
    delete: () => false,
  },
  fields: [
    {
      name: 'user',
      // 不复用别的表的 'Owner'：那张查表里 Owner 的日文是「绑定账号」（ApiKeys 的旧译文），收藏列表的归属人
      // 在日语界面会显示错的叫法。独立英文标签 + 自己的四种翻译（lib/payload/labelTranslations）
      label: L('归属人', 'Favorited by'),
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'material',
      label: L('物料', 'Material'),
      type: 'relationship',
      relationTo: 'materials',
      required: true,
      index: true,
    },
  ],
  indexes: [
    // 一人一料一条：数据库层的唯一约束兜底，应用层在收藏前先查一次（接口幂等，重复收藏不报错）。
    // 索引名照「按配置推送」生成的样子写进迁移（列名连起来 + _idx，见 api-usage-daily 的 key_day_idx）
    { fields: ['user', 'material'], unique: true },
  ],
  hooks: {
    beforeChange: [requireUser],
  },
}
