import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, scopeConstraint, seesEverything, type Actor } from '@/lib/access/policy'
import { recordAudit } from '@/modules/platform'

import { DEFAULT_MATCHING_POLICY, matchingPolicySchema, resolveMatchingPolicy, type MatchingPolicy } from './matchingPolicy'

// 匹配方案的领域服务（v0.19.0）：工作台 /matching-profiles 的可视化设计器经这里写入，
// 带权限点、数据范围、Zod 校验、同范围唯一默认与审计。读与选用需要 bom.read；写需要 rules.write
// （全局方案仅全库范围账号可改，与导出模板同一规则）

const SIGN_IN_REQUIRED = '请先登录后再操作匹配方案。'
const READ_DENIED = '当前账号没有「BOM：查看」权限。'
const WRITE_DENIED = '当前账号没有「规则：编辑」权限，不能维护匹配方案。'
const SCOPE_DENIED = '当前账号无权维护该客户的匹配方案。'
const GLOBAL_WRITE_DENIED = '只有具备全部数据范围的账号才能维护全局匹配方案。'
const NOT_FOUND = '匹配方案不存在。'
const CODE_DUPLICATE = '方案编码已存在，请换一个编码。'
const POLICY_INVALID = '匹配策略不合法。'
const CUSTOMER_MISMATCH = '所选匹配方案不属于这份 BOM 的客户。'
const ARCHIVED_PROFILE = '所选匹配方案已归档，不能用于匹配。'

type SignedInAccount = Exclude<Actor, null | undefined>
const requireSignedIn = (user: Actor): SignedInAccount => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  return user
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const slugifyCode = (name: string): string => {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  const suffix = Date.now().toString(36).slice(-5)
  return ascii ? `${ascii}-${suffix}` : `mp-${suffix}`
}

export type MatchingProfileView = {
  id: string
  name: string
  code: string
  customerId: string
  customerName: string
  description: string
  isDefault: boolean
  status: 'active' | 'archived'
  policy: MatchingPolicy
  createdAt: string
  updatedAt: string
}

export type MatchingProfileSummary = Pick<MatchingProfileView, 'id' | 'name' | 'code' | 'customerId' | 'customerName' | 'description' | 'isDefault' | 'status' | 'updatedAt'> & {
  // 与默认策略不同的项数（列表里一眼看出这套方案调了什么）
  tunedCount: number
}

export type MatchingProfileInput = {
  name?: string
  code?: string | null
  customerId?: string | null
  description?: string
  isDefault?: boolean
  status?: 'active' | 'archived'
  policy?: unknown
}

type RawProfileDoc = Record<string, unknown>

const toView = (doc: RawProfileDoc, customerNames: Map<string, string>): MatchingProfileView => {
  const customerId = relationId(doc.customer)
  const customerObj = doc.customer && typeof doc.customer === 'object' ? (doc.customer as { name?: string }) : null
  const parsed = matchingPolicySchema.safeParse(doc.policy ?? {})
  return {
    id: String(doc.id),
    name: String(doc.name || ''),
    code: String(doc.code || ''),
    customerId,
    customerName: customerObj?.name || customerNames.get(customerId) || '',
    description: String(doc.description || ''),
    isDefault: Boolean(doc.isDefault),
    status: doc.status === 'archived' ? 'archived' : 'active',
    policy: parsed.success ? parsed.data : { version: 1 },
    createdAt: doc.createdAt ? String(doc.createdAt) : '',
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : '',
  }
}

// 调过多少项：把方案补齐成完整策略后与系统默认逐项比（数组按 JSON 比）。
// 不能拿 Schema 解析结果直接比——解析只补 version，没写的项都是 undefined，与默认的 [] / 数值比不出差异
export const countTuned = (policy: MatchingPolicy, defaults: MatchingPolicy = DEFAULT_MATCHING_POLICY): number => {
  const resolved = resolveMatchingPolicy(policy)
  return (Object.keys(DEFAULT_MATCHING_POLICY) as Array<keyof MatchingPolicy>).filter(
    (key) => key !== 'version' && JSON.stringify(resolved[key]) !== JSON.stringify(defaults[key]),
  ).length
}

const loadCustomerNames = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { docs } = await payload.find({ collection: 'customers', where: { id: { in: unique } }, limit: unique.length, depth: 0, overrideAccess: true })
  return new Map(docs.map((c) => [String(c.id), String(c.name)]))
}

const assertCanWriteTarget = (user: SignedInAccount, customerId: string) => {
  if (!customerId) {
    if (!seesEverything(user)) throw new APIError(GLOBAL_WRITE_DENIED, 403)
    return
  }
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
}

const validatePolicy = (value: unknown): MatchingPolicy => {
  const parsed = matchingPolicySchema.safeParse(value ?? {})
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const path = first?.path?.length ? `${first.path.join('.')}: ` : ''
    throw new APIError(`${POLICY_INVALID}${path}${first?.message ?? ''}`, 422)
  }
  return parsed.data
}

const clearOtherDefaults = async (payload: Payload, customerId: string, exceptId?: string) => {
  const scopeWhere: Where = customerId ? { customer: { equals: customerId } } : { customer: { exists: false } }
  const where: Where = exceptId
    ? { and: [scopeWhere, { isDefault: { equals: true } }, { id: { not_equals: exceptId } }] }
    : { and: [scopeWhere, { isDefault: { equals: true } }] }
  const { docs } = await payload.find({ collection: 'matching-profiles', where, limit: 100, depth: 0, overrideAccess: true })
  for (const doc of docs) {
    await payload.update({ collection: 'matching-profiles', id: doc.id, data: { isDefault: false }, overrideAccess: true })
  }
}

export const listMatchingProfiles = async (
  payload: Payload,
  user: Actor,
  options: { customerId?: string; status?: 'active' | 'archived' | 'all' } = {},
): Promise<MatchingProfileSummary[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const parts: Where[] = []
  if (options.status && options.status !== 'all') parts.push({ status: { equals: options.status } })
  if (options.customerId) {
    if (!canAccessCustomer(signedIn, options.customerId)) throw new APIError(SCOPE_DENIED, 403)
    parts.push({ or: [{ customer: { equals: options.customerId } }, { customer: { exists: false } }] })
  } else {
    const scope = scopeConstraint(signedIn, { customer: 'customer' })
    if (scope === false) parts.push({ customer: { exists: false } })
    else if (scope !== true) parts.push({ or: [{ customer: { exists: false } }, scope] })
  }
  const where: Where | undefined = parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : { and: parts }
  const { docs } = await payload.find({ collection: 'matching-profiles', where, sort: ['-isDefault', '-updatedAt'], limit: 200, depth: 0, overrideAccess: true })
  const rawDocs = docs as unknown as RawProfileDoc[]
  const names = await loadCustomerNames(payload, rawDocs.map((d) => relationId(d.customer)))
  const views = rawDocs.map((d) => toView(d, names))
  if (options.customerId) {
    views.sort((a, b) => {
      const aOwn = a.customerId === options.customerId ? 1 : 0
      const bOwn = b.customerId === options.customerId ? 1 : 0
      if (aOwn !== bOwn) return bOwn - aOwn
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }
  return views.map((view) => {
    const { policy, ...rest } = view
    return { ...rest, tunedCount: countTuned(policy) }
  })
}

export const getMatchingProfile = async (payload: Payload, id: string, user: Actor): Promise<MatchingProfileView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const doc = (await payload.findByID({ collection: 'matching-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawProfileDoc | null
  if (!doc) throw new APIError(NOT_FOUND, 404)
  const customerId = relationId(doc.customer)
  if (customerId && !canAccessCustomer(signedIn, customerId)) throw new APIError(NOT_FOUND, 404)
  const names = await loadCustomerNames(payload, customerId ? [customerId] : [])
  return toView(doc, names)
}

export const createMatchingProfile = async (payload: Payload, user: Actor, raw: MatchingProfileInput): Promise<MatchingProfileView> => {
  const signedIn = requireSignedIn(user)
  // 权限先于参数校验：无权限的账号拿不到校验细节
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const name = String(raw.name || '').trim()
  if (!name) throw new APIError('请填写方案名称。', 422)
  const customerId = raw.customerId?.trim() || ''
  assertCanWriteTarget(signedIn, customerId)
  if (customerId) {
    const exists = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!exists) throw new APIError('所选客户不存在。', 422)
  }
  const policy = validatePolicy(raw.policy)

  const code = raw.code?.trim() || slugifyCode(name)
  const existingCode = await payload.find({ collection: 'matching-profiles', where: { code: { equals: code } }, limit: 1, depth: 0, overrideAccess: true })
  if (existingCode.docs.length > 0) throw new APIError(CODE_DUPLICATE, 409)

  const status = raw.status ?? 'active'
  const isDefault = status === 'active' && Boolean(raw.isDefault)
  if (isDefault) await clearOtherDefaults(payload, customerId)

  const created = (await payload.create({
    collection: 'matching-profiles',
    data: { name, code, customer: customerId || null, description: raw.description || '', isDefault, status, policy, createdBy: signedIn.id, updatedBy: signedIn.id } as never,
    overrideAccess: true,
  })) as unknown as RawProfileDoc

  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'matching',
    action: 'matching_profile_create',
    targetType: 'matching-profiles',
    targetId: String(created.id),
    afterData: { name, code, customerId: customerId || null, isDefault, tunedCount: countTuned(policy) },
  })
  const names = await loadCustomerNames(payload, customerId ? [customerId] : [])
  return toView(created, names)
}

export const updateMatchingProfile = async (payload: Payload, id: string, user: Actor, raw: MatchingProfileInput): Promise<MatchingProfileView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'matching-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawProfileDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  const oldCustomerId = relationId(existing.customer)
  assertCanWriteTarget(signedIn, oldCustomerId)

  const name = raw.name === undefined ? String(existing.name || '') : String(raw.name || '').trim()
  if (!name) throw new APIError('请填写方案名称。', 422)
  const nextCustomerId = raw.customerId === undefined ? oldCustomerId : raw.customerId?.trim() || ''
  assertCanWriteTarget(signedIn, nextCustomerId)
  if (nextCustomerId && nextCustomerId !== oldCustomerId) {
    const exists = await payload.findByID({ collection: 'customers', id: nextCustomerId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!exists) throw new APIError('所选客户不存在。', 422)
  }
  const nextCode = raw.code === undefined ? String(existing.code || '') : raw.code?.trim() || slugifyCode(name)
  if (nextCode !== existing.code) {
    const duplicate = await payload.find({ collection: 'matching-profiles', where: { and: [{ code: { equals: nextCode } }, { id: { not_equals: id } }] }, limit: 1, depth: 0, overrideAccess: true })
    if (duplicate.docs.length > 0) throw new APIError(CODE_DUPLICATE, 409)
  }
  const policy = raw.policy === undefined ? validatePolicy(existing.policy) : validatePolicy(raw.policy)
  const status = raw.status ?? (existing.status === 'archived' ? 'archived' : 'active')
  const isDefault = status === 'active' && (raw.isDefault === undefined ? Boolean(existing.isDefault) : Boolean(raw.isDefault))
  if (isDefault) await clearOtherDefaults(payload, nextCustomerId, id)

  const updated = (await payload.update({
    collection: 'matching-profiles',
    id,
    data: {
      name,
      code: nextCode,
      customer: nextCustomerId || null,
      description: raw.description ?? String(existing.description || ''),
      isDefault,
      status,
      policy,
      updatedBy: signedIn.id,
    } as never,
    overrideAccess: true,
  })) as unknown as RawProfileDoc

  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'matching',
    action: 'matching_profile_update',
    targetType: 'matching-profiles',
    targetId: id,
    afterData: { name, code: nextCode, customerId: nextCustomerId || null, isDefault, status, tunedCount: countTuned(policy) },
  })
  const names = await loadCustomerNames(payload, nextCustomerId ? [nextCustomerId] : [])
  return toView(updated, names)
}

export const deleteMatchingProfile = async (payload: Payload, id: string, user: Actor): Promise<{ id: string }> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'matching-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawProfileDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  assertCanWriteTarget(signedIn, relationId(existing.customer))
  await payload.delete({ collection: 'matching-profiles', id, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'matching',
    action: 'matching_profile_delete',
    targetType: 'matching-profiles',
    targetId: id,
    afterData: { name: existing.name, code: existing.code, customerId: relationId(existing.customer) || null },
  })
  return { id }
}

export const duplicateMatchingProfile = async (payload: Payload, id: string, user: Actor): Promise<MatchingProfileView> => {
  const source = await getMatchingProfile(payload, id, user)
  return createMatchingProfile(payload, user, {
    name: `${source.name}（副本）`.slice(0, 80),
    code: slugifyCode(source.code || source.name),
    customerId: source.customerId || null,
    description: source.description,
    isDefault: false,
    status: 'active',
    policy: source.policy,
  })
}

// 匹配运行时的方案解析（与导出模板的解析顺序一致）：
// 1. 显式传 profileId → 必须存在、启用中，且属于该客户或全局
// 2. 传 'default' → 强制用系统默认策略（即便客户配了偏好/默认方案）
// 3. 未传 → 客户偏好 preferredMatchingProfile（若启用且归属合法）→ 客户默认启用方案 → 全局默认启用方案 → null（系统默认策略）
export const resolveMatchingProfileForBom = async (
  payload: Payload,
  input: { customerId: string; profileId?: string | null },
): Promise<MatchingProfileView | null> => {
  if (input.profileId === 'default') return null
  if (input.profileId) {
    const doc = (await payload.findByID({ collection: 'matching-profiles', id: input.profileId, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawProfileDoc | null
    if (!doc) throw new APIError(NOT_FOUND, 404)
    if (doc.status === 'archived') throw new APIError(ARCHIVED_PROFILE, 422)
    const profileCustomer = relationId(doc.customer)
    if (profileCustomer && profileCustomer !== input.customerId) throw new APIError(CUSTOMER_MISMATCH, 422)
    const names = await loadCustomerNames(payload, profileCustomer ? [profileCustomer] : [])
    return toView(doc, names)
  }
  // 客户偏好优先于 isDefault 标记：如果偏好指向的方案已被归档或移除，则优雅降级到客户默认/全局默认
  const customerDoc = (await payload
    .findByID({ collection: 'customers', id: input.customerId, depth: 0, overrideAccess: true })
    .catch(() => null)) as { preferredMatchingProfile?: unknown } | null
  const preferredId = relationId(customerDoc?.preferredMatchingProfile)
  if (preferredId) {
    const prefDoc = (await payload
      .findByID({ collection: 'matching-profiles', id: preferredId, depth: 0, overrideAccess: true })
      .catch(() => null)) as unknown as RawProfileDoc | null
    if (prefDoc && prefDoc.status === 'active') {
      const owner = relationId(prefDoc.customer)
      if (!owner || owner === input.customerId) {
        const names = await loadCustomerNames(payload, owner ? [owner] : [])
        return toView(prefDoc, names)
      }
    }
  }
  const pickDefault = async (where: Where) =>
    ((await payload.find({ collection: 'matching-profiles', where, sort: '-updatedAt', limit: 1, depth: 0, overrideAccess: true })).docs[0] ?? null) as unknown as RawProfileDoc | null
  const byCustomer = await pickDefault({ and: [{ customer: { equals: input.customerId } }, { isDefault: { equals: true } }, { status: { equals: 'active' } }] })
  if (byCustomer) return toView(byCustomer, await loadCustomerNames(payload, [input.customerId]))
  const globalDefault = await pickDefault({ and: [{ customer: { exists: false } }, { isDefault: { equals: true } }, { status: { equals: 'active' } }] })
  return globalDefault ? toView(globalDefault, new Map()) : null
}

export const MATCHING_PROFILE_MESSAGES = {
  POLICY_INVALID,
  CUSTOMER_MISMATCH,
  ARCHIVED_PROFILE,
  NOT_FOUND,
  CODE_DUPLICATE,
  WRITE_DENIED,
  SCOPE_DENIED,
  GLOBAL_WRITE_DENIED,
  READ_DENIED,
  SIGN_IN_REQUIRED,
} as const
