import type { CollectionAfterReadHook, Payload, PayloadRequest, RequiredDataFromCollectionSlug } from 'payload'

import type { DataScope, Permission } from '@/lib/access/permissions'
import type { User } from '@/payload-types'

import { BUILT_IN_ROLES, type BuiltinRoleDefinition } from './builtInRoles'

// 解析后的角色：判断权限、显示角色名只要这几项
export type ResolvedRole = {
  id: string
  code: string
  status?: string | null
  name: string
  nameEn?: string | null
  permissions: Permission[]
  dataScope: DataScope
}

export const asId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  return String(typeof value === 'object' ? (value as { id: unknown }).id : value)
}

// 关系字段展开后（登录用户默认就是展开的）直接用，不用再查一次
const fromDoc = (value: unknown): ResolvedRole | null => {
  if (!value || typeof value !== 'object') return null
  const role = value as Record<string, unknown>
  if (typeof role.code !== 'string' || !Array.isArray(role.permissions) || typeof role.dataScope !== 'string') return null
  return {
    id: asId(role.id),
    code: role.code,
    status: typeof role.status === 'string' ? role.status : null,
    name: typeof role.name === 'string' && role.name ? role.name : role.code,
    nameEn: typeof role.nameEn === 'string' ? role.nameEn : null,
    permissions: role.permissions.filter((item): item is Permission => typeof item === 'string'),
    dataScope: role.dataScope as DataScope,
  }
}

// 同一个请求里反复判断权限时共用一次查询（挂在请求上下文里）
const cacheOn = (req: PayloadRequest) => {
  const context = req.context as { resolvedRoles?: Map<string, Promise<ResolvedRole | null>> }
  return (context.resolvedRoles ??= new Map())
}

// 角色引用可能是 ID，也可能是展开后的对象。查不到、或已删除的角色返回 null——账号因此没有任何权限，而不是悄悄放行。
//
// 查角色并进调用方的事务、共用它的连接。读用户的钩子在新建 / 修改 / 删除操作的事务里也会执行（读回文档时展开关联的用户），
// 那时外层正握着一个连接；再开一个新连接去查角色，并发一多连接池就满了——每个操作都握着一个连接等第二个，
// 等到 5 秒的取连接超时。2026-11-30 导入 300 多行的 BOM 时抓到：并发到 19 个以后全部卡满 5 秒，排队中的写入直接失败
// （tests/int/importScale.int.spec.ts、tests/int/roleResolution.int.spec.ts）。
//
// 不把 req 原样传下去：本地调用会在传入的请求上改写 query.depth、换掉 context，影响外层那次读取。
// 传一份拷贝，这些只改在拷贝上；事务标识照带，请求上下文里挂的角色缓存也还和外层共用
//
// 角色不存在走 disableErrors 返回 null：抛出「找不到」会让这次读取把共用的事务回滚掉。
// 其它故障（连接、数据库出错）照常抛出：把它吞掉等于把一次故障变成「这个账号没有权限」，调用方分不清是没授权还是数据库没响应
export const resolveRole = async (req: PayloadRequest, ref: unknown): Promise<ResolvedRole | null> => {
  if (ref === null || ref === undefined || ref === '') return null
  if (typeof ref === 'object') {
    const populated = fromDoc(ref)
    if (populated) return populated
    ref = (ref as { id?: unknown }).id
  }
  const id = String(ref)
  if (!id) return null
  const cache = cacheOn(req)
  let pending = cache.get(id)
  if (!pending) {
    pending = req.payload
      .findByID({ collection: 'roles', id, depth: 0, overrideAccess: true, disableErrors: true, req: { ...req, query: { ...req.query } } })
      .then((doc) => fromDoc(doc))
    cache.set(id, pending)
  }
  return pending
}

// 读用户时补出判断权限要用的几个字段（不落库，见用户集合里的 virtual 字段）：
// roleCode、permissions、dataScope 给访问策略用（lib/access/policy.ts），roleName / roleNameEn 给界面显示。
// 角色停用了就当作没有任何权限
export const withRolePermissions: CollectionAfterReadHook<User> = async ({ doc, req }) => {
  if (!doc) return doc
  const role = await resolveRole(req, (doc as { role?: unknown }).role)
  const active = Boolean(role) && role?.status !== 'inactive'
  doc.roleCode = active && role ? role.code : ''
  doc.permissions = active && role ? role.permissions : []
  doc.dataScope = active && role ? role.dataScope : 'own'
  doc.roleName = role?.name ?? ''
  doc.roleNameEn = role?.nameEn ?? ''
  return doc
}

export const roleIdByCode = async (payload: Payload, code: string): Promise<string> => {
  const {
    docs: [role],
  } = await payload.find({ collection: 'roles', where: { code: { equals: code } }, limit: 1, depth: 0, overrideAccess: true })
  if (!role) throw new Error(`角色不存在：${code}`)
  return String(role.id)
}

// 账号进审计快照之前的整理：把角色记录的 ID 换成角色编码（审计员看变更对比时要能直接看懂「从普通用户改成了物料工程师」）。
// 读取钩子补出来的 roleCode 能用就直接用；变更前的文档没有经过读取钩子，按 ID 查一次（同一个请求里共用结果）
export const accountSnapshot = async (doc: Record<string, unknown>, req: PayloadRequest): Promise<Record<string, unknown>> => {
  if (typeof doc.roleCode === 'string' && doc.roleCode) return doc
  if (typeof doc.role !== 'string' || !doc.role) return doc
  const role = await resolveRole(req, doc.role).catch(() => null)
  return role ? { ...doc, roleCode: role.code } : doc
}

// 写入内置角色（预置数据）。只补缺失的，不覆盖已有的：管理员在后台调整过的角色不会被改回去。
// 全新数据库由迁移写入这四个角色；这里供种子脚本与用例使用
export const ensureBuiltInRoles = async (payload: Payload): Promise<number> => {
  let created = 0
  for (const definition of BUILT_IN_ROLES) {
    const existing = await payload.find({ collection: 'roles', where: { code: { equals: definition.code } }, limit: 1, depth: 0, overrideAccess: true })
    if (existing.docs[0]) continue
    await payload.create({ collection: 'roles', data: roleData(definition), overrideAccess: true })
    created += 1
  }
  return created
}

export const roleData = (definition: BuiltinRoleDefinition): RequiredDataFromCollectionSlug<'roles'> => ({
  name: definition.name,
  nameEn: definition.nameEn,
  code: definition.code,
  description: definition.description,
  descriptionEn: definition.descriptionEn,
  permissions: definition.permissions,
  dataScope: definition.dataScope,
  isSystem: true,
  status: 'active',
})
