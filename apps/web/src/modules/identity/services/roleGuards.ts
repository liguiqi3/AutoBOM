import { APIError } from 'payload'
import type { CollectionBeforeChangeHook, CollectionBeforeDeleteHook } from 'payload'

import { can, isSuperAdmin, SUPER_ADMIN_CODE } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { translatorOf } from '@/i18n/language'
import type { Role, User } from '@/payload-types'

import { asId, resolveRole } from './roleResolution'

// 角色的保护规则（后台表单与接口共用）：
// 1. 编码与「内置」标记创建后不能改；
// 2. 系统管理员角色不能被削弱或停用——它始终拥有全部权限，是「不会有人被锁在门外」的保证；
// 3. 内置角色不能删除，还有账号在用的角色不能删除；
// 4. 非系统管理员调整角色时，不能给出比自己更多的权限或更大的数据范围（否则等于借别的账号提权）
export const protectRole: CollectionBeforeChangeHook<Role> = async ({ data, operation, originalDoc, req }) => {
  const next = data as Record<string, unknown>
  const previous = operation === 'update' ? originalDoc : undefined
  const t = translatorOf(req)

  if (previous) {
    if (next.code !== undefined && String(next.code) !== previous.code) throw new APIError(t('adm.roles.reason.codeLocked'), 422)
    if (next.isSystem !== undefined && Boolean(next.isSystem) !== Boolean(previous.isSystem)) {
      throw new APIError(t('adm.roles.reason.builtInLocked'), 422)
    }
    if (previous.code === SUPER_ADMIN_CODE) {
      // 系统管理员角色始终是全部权限、全部数据、启用：提交了别的值也按原样写回
      next.permissions = previous.permissions
      next.dataScope = previous.dataScope
      next.status = previous.status
    }
  }

  const actor = req.user
  if (actor && !isSuperAdmin(actor)) {
    const permissions = Array.isArray(next.permissions) ? next.permissions : (previous?.permissions ?? [])
    if (permissions.some((permission) => !can(actor, permission as Permission))) throw new APIError(t('adm.roles.reason.beyondOwn'), 422)
    const scope = next.dataScope ?? previous?.dataScope
    if (scope === 'all' && actor.dataScope !== 'all') throw new APIError(t('adm.roles.reason.scopeBeyondOwn'), 422)
  }
  return data
}

export const protectRoleFromDelete: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const role = await req.payload.findByID({ collection: 'roles', id, depth: 0, overrideAccess: true })
  const t = translatorOf(req)
  if (role.isSystem) throw new APIError(t('adm.roles.reason.builtInNoDelete'), 422)
  const inUse = await req.payload.count({ collection: 'users', where: { role: { equals: id } }, overrideAccess: true })
  if (inUse.totalDocs > 0) throw new APIError(t('adm.roles.reason.inUse', { n: inUse.totalDocs }), 422)
}

// 给账号分派角色时的保护（后台表单与管理接口共用；导入、种子、迁移这类系统调用没有操作人，不受限）：
// 1. 只有系统管理员能分派系统管理员角色，也只有系统管理员能改动系统管理员的账号——
//    否则一个「用户管理员」重设管理员密码就能接管它；
// 2. 不能分派权限或数据范围超过自己的角色（否则可以借那个账号提权）。
// 「不能改自己的角色与账号状态」另见用户集合的 preventSelfLockout
export const guardRoleAssignment: CollectionBeforeChangeHook<User> = async ({ data, operation, originalDoc, req }) => {
  const next = data as Record<string, unknown>
  const actor = req.user
  // 没有登录用户的是系统调用
  if (!actor || isSuperAdmin(actor)) return data
  const t = translatorOf(req)

  const current = operation === 'update' ? await resolveRole(req, (originalDoc as { role?: unknown } | undefined)?.role) : null
  if (current?.code === SUPER_ADMIN_CODE) throw new APIError(t('adm.users.reason.superAdminAccount'), 403)
  if (next.role === undefined || asId(next.role) === current?.id) return data

  const target = await resolveRole(req, next.role)
  if (!target || target.status === 'inactive') throw new APIError(t('adm.users.reason.roleUnavailable'), 422)
  if (target.code === SUPER_ADMIN_CODE) throw new APIError(t('adm.users.reason.superAdminRole'), 403)
  if (target.permissions.some((permission) => !can(actor, permission))) throw new APIError(t('adm.users.reason.roleBeyondOwn'), 422)
  if (target.dataScope === 'all' && actor.dataScope !== 'all') throw new APIError(t('adm.users.reason.roleScopeBeyondOwn'), 422)
  return data
}

// 删除系统管理员的账号同样只限系统管理员
export const guardSuperAdminDelete = async ({ id, req }: { id: number | string; req: Parameters<CollectionBeforeDeleteHook>[0]['req'] }) => {
  if (!req.user || isSuperAdmin(req.user)) return
  const target = await req.payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })
  const role = await resolveRole(req, target?.role)
  if (role?.code === SUPER_ADMIN_CODE) throw new APIError(translatorOf(req)('adm.users.reason.superAdminAccount'), 403)
}
