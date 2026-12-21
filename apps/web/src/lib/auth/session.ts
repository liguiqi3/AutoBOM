import type { Locale } from '@/i18n/config'
import type { User } from '@/payload-types'

// 传给页头与侧栏的登录人信息：只传可序列化的展示字段与权限点（侧栏据此决定显示哪些入口，见 SidebarNav）。
// 本文件只放类型与一个纯函数，客户端组件可以引用
export type SessionUser = {
  email: string
  roleLabel: string
  permissions: string[]
  // 用户 ID（publicId）：页头菜单与个人资料页上显示、可复制；建号时生成
  publicId: string
  // 显示名：页头菜单上显示它，没有就退回邮箱
  displayName: string
  // 头像地址（/api/account/avatar/…，带版本号）：没有头像时是 null，页头显示首字母圆标
  avatarUrl: string | null
}

// 头像读取地址（资料这一轮）：/api/account/avatar/<id>?size=96&v=<版本>。
// 版本取用户行的 avatarUpdatedAt（base36 的毫秒数）：换头像之后地址就变，短缓存的浏览器与共享缓存立即重新拉。
// 纯函数放在这里（客户端组件可以引用本文件）；对象里的正本与尺寸裁剪在 identity 模块的服务与读取接口里
export const avatarUrlOf = (user: Pick<User, 'id' | 'avatarUpdatedAt'>, size: 96 | 192 | 384 = 96): string | null => {
  if (!user.avatarUpdatedAt) return null
  const version = new Date(user.avatarUpdatedAt).getTime().toString(36)
  return `/api/account/avatar/${user.id}?size=${size}&v=${version}`
}

// 角色显示名：内置角色优先用界面词典（随界面语言，六种语言都有）；自定义角色用角色记录上的名称
// （记录上只有中文与英文两种：中文界面显示中文名，其余语言显示英文名）
export const sessionUserOf = (user: User, locale: Locale, t: (key: string) => string): SessionUser => {
  const key = `role.${user.roleCode ?? ''}`
  const label = t(key)
  const fromRole = locale === 'zh' ? user.roleName || user.roleNameEn || '' : user.roleNameEn || user.roleName || ''
  return {
    email: user.email || String(user.id),
    roleLabel: label !== key ? label : fromRole,
    permissions: user.permissions ?? [],
    publicId: user.publicId ?? '',
    displayName: user.displayName || '',
    avatarUrl: avatarUrlOf({ id: user.id, avatarUpdatedAt: user.avatarUpdatedAt ?? null }),
  }
}
