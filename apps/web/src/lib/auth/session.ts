import type { Locale } from '@/i18n/config'
import type { User } from '@/payload-types'

// 传给页头与侧栏的登录人信息：只传可序列化的展示字段与权限点（侧栏据此决定显示哪些入口，见 SidebarNav）。
// 本文件只放类型与一个纯函数，客户端组件可以引用
export type SessionUser = { email: string; roleLabel: string; permissions: string[] }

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
  }
}
