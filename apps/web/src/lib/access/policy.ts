import type { Where } from 'payload'

import { permissionCatalog, type DataScope, type Permission } from './permissions'

// 访问策略的唯一入口（平台蓝图 3.8）：集合的访问控制、自定义路由、页面与后台组件都调这里，不再各写一套角色判断。
// 判断只看用户文档上由用户集合读取钩子补出来的三个不落库字段（roleCode、permissions、dataScope，
// 见 modules/identity/services/roleResolution.ts）——所以判断是同步的纯函数，服务端与客户端组件都能用。
// 角色缺失或已停用的账号没有权限：一律拒绝
export type Actor = {
  id?: number | string
  roleCode?: string | null
  permissions?: readonly string[] | null
  dataScope?: string | null
  accessibleCustomers?: unknown
} | null | undefined

// 系统管理员角色始终拥有全部权限：不能被改成把所有人锁在门外，这里不依赖角色上保存的权限集
export const SUPER_ADMIN_CODE = 'admin'
export const isSuperAdmin = (user: Actor): boolean => user?.roleCode === SUPER_ADMIN_CODE

// 传多个权限点时「有其中任何一个」即算有
export const can = (user: Actor, ...permissions: Permission[]): boolean =>
  isSuperAdmin(user) || Boolean(user?.permissions?.some((held) => permissions.includes(held as Permission)))

// 普通用户可访问的客户 ID 列表（关系字段可能是对象或 ID）
export const accessibleCustomerIds = (user: Actor): string[] =>
  Array.isArray(user?.accessibleCustomers)
    ? user.accessibleCustomers.map((item: unknown) => (typeof item === 'object' && item !== null ? String((item as { id: unknown }).id) : String(item)))
    : []

// 集合的范围字段：customer 是指向客户的关系字段名（客户集合自身传 id），owner 是记录归属人的字段名
export type ScopeFields = { customer?: string; owner?: string }

// 把角色上的数据范围转成查询条件；集合没有可用的范围字段时，受限的范围一律不给看
export const scopeConstraint = (user: Actor, fields: ScopeFields = {}): Where | boolean => {
  if (!user) return false
  if (user.dataScope === 'all') return true
  const ownOnly: Where | false = fields.owner && user.id !== undefined ? { [fields.owner]: { equals: user.id } } : false
  if (user.dataScope === 'customers') {
    if (fields.customer) {
      const customers = accessibleCustomerIds(user)
      return customers.length > 0 ? { [fields.customer]: { in: customers } } : false
    }
    return ownOnly
  }
  if (user.dataScope === 'own') return ownOnly
  return false
}

// 能否读写某个客户名下的数据（路由里按客户逐条判断时用）
export const canAccessCustomer = (user: Actor, customerId: unknown): boolean => {
  if (!user) return false
  if (user.dataScope === 'all') return true
  const id = customerId === null || customerId === undefined ? '' : String(typeof customerId === 'object' ? (customerId as { id: unknown }).id : customerId)
  return id !== '' && accessibleCustomerIds(user).includes(id)
}

// 角色的数据范围是不是「全部」（不受客户清单限制）
export const seesEverything = (user: Actor): boolean => user?.dataScope === 'all'

type AccessArgs = { req: { user?: Actor } }

// 集合访问控制的写法：allow('权限点') 是整份允许或拒绝；scoped('权限点', 范围字段) 先判权限点、再按数据范围收窄
export const allow =
  (...permissions: Permission[]) =>
  ({ req }: AccessArgs): boolean =>
    Boolean(req.user) && can(req.user, ...permissions)

export const scoped =
  (permission: Permission, fields?: ScopeFields) =>
  ({ req }: AccessArgs): Where | boolean =>
    Boolean(req.user) && can(req.user, permission) ? scopeConstraint(req.user, fields) : false

// 路由因为权限点不足而拒绝时的说明：点名缺的是哪一个权限点（与角色表单里的叫法一致），用户才知道该请人开哪一项。
// 返回中文原文，接口层按请求语言取词（i18n/apiMessages 为每个权限点登记了英文）
export const deniedMessage = (permission: Permission): string => `当前账号没有「${permissionCatalog[permission].label.zh}」权限。`
