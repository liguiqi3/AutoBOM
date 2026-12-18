import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { importSpecSchema } from '@autobom/importers/shared'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { recordAudit } from '@/modules/platform'

import { applyProfileSpec, resolveBomImportProfile } from './importProfile'

// 导入配置的领域服务（v0.18.0，BOM 转化自定义第二段）：工作台 /import-profiles 的可视化设计器经这里写入，
// 带权限点、数据范围、Zod 校验（结构化规格）、同客户唯一默认与审计。旧的五个 JSON 列由 bom-import-profiles 的后台表单
// 与 Payload REST 照常维护（那是数据维护权限的事），这里只管新规格

const SIGN_IN_REQUIRED = '请先登录后再操作导入配置。'
const READ_DENIED = '当前账号没有「客户：查看」权限。'
const WRITE_DENIED = '当前账号没有「规则：编辑」权限，不能维护导入配置。'
const SCOPE_DENIED = '当前账号无权维护该客户的导入配置。'
const NOT_FOUND = '导入配置不存在。'
const CUSTOMER_MISSING = '请选择客户。'
const SPEC_INVALID = '导入规格不合法。'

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

export type ImportProfileView = {
  id: string
  profileName: string
  customerId: string
  customerName: string
  description: string
  isDefault: boolean
  spec: Record<string, unknown>
  // 兼容字段：旧写法原样带出，设计器里可读
  legacy: { sheetRules: unknown; headerMappings: unknown; rowStartRules: unknown; requiredFields: unknown; preprocessRules: unknown }
  createdAt: string
  updatedAt: string
}

export type ImportProfileInput = {
  profileName?: string
  customerId?: string | null
  description?: string
  isDefault?: boolean
  spec?: unknown
}

const toView = (doc: Record<string, unknown>, customerNames: Map<string, string>): ImportProfileView => {
  const customerId = relationId(doc.customer)
  const customerObj = doc.customer && typeof doc.customer === 'object' ? (doc.customer as { name?: string }) : null
  return {
    id: String(doc.id),
    profileName: String(doc.profileName || ''),
    customerId,
    customerName: customerObj?.name || customerNames.get(customerId) || '',
    description: String(doc.description || ''),
    isDefault: Boolean(doc.isDefault),
    spec: doc.spec && typeof doc.spec === 'object' && !Array.isArray(doc.spec) ? (doc.spec as Record<string, unknown>) : {},
    legacy: {
      sheetRules: doc.sheetRules ?? {},
      headerMappings: doc.headerMappings ?? {},
      rowStartRules: doc.rowStartRules ?? {},
      requiredFields: doc.requiredFields ?? [],
      preprocessRules: doc.preprocessRules ?? {},
    },
    createdAt: doc.createdAt ? String(doc.createdAt) : '',
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : '',
  }
}

const loadCustomerNames = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { docs } = await payload.find({ collection: 'customers', where: { id: { in: unique } }, limit: unique.length, depth: 0, overrideAccess: true })
  return new Map(docs.map((c) => [String(c.id), String(c.name)]))
}

const assertCustomer = async (payload: Payload, customerId: string) => {
  const exists = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!exists) throw new APIError(CUSTOMER_MISSING, 422)
}

// 同一客户内至多一套默认配置（上传时不选配置就套它）
const clearOtherDefaults = async (payload: Payload, customerId: string, exceptId?: string) => {
  const where: Where = exceptId
    ? { and: [{ customer: { equals: customerId } }, { isDefault: { equals: true } }, { id: { not_equals: exceptId } }] }
    : { and: [{ customer: { equals: customerId } }, { isDefault: { equals: true } }] }
  const { docs } = await payload.find({ collection: 'bom-import-profiles', where, limit: 50, depth: 0, overrideAccess: true })
  for (const doc of docs) {
    await payload.update({ collection: 'bom-import-profiles', id: doc.id, data: { isDefault: false }, overrideAccess: true })
  }
}

export const listImportProfiles = async (payload: Payload, user: Actor, options: { customerId?: string } = {}): Promise<ImportProfileView[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const parts: Where[] = []
  if (options.customerId) {
    if (!canAccessCustomer(signedIn, options.customerId)) throw new APIError(SCOPE_DENIED, 403)
    parts.push({ customer: { equals: options.customerId } })
  }
  const where: Where | undefined = parts.length === 0 ? undefined : parts[0]
  const { docs } = await payload.find({ collection: 'bom-import-profiles', user: signedIn, where, sort: ['-isDefault', 'profileName'], limit: 200, depth: 1, overrideAccess: false })
  const rawDocs = docs as unknown as Record<string, unknown>[]
  const names = await loadCustomerNames(payload, rawDocs.map((d) => relationId(d.customer)))
  return rawDocs.map((d) => toView(d, names))
}

export const getImportProfile = async (payload: Payload, id: string, user: Actor): Promise<ImportProfileView> => {
  const signedIn = requireSignedIn(user)
  const doc = await payload.findByID({ collection: 'bom-import-profiles', id, depth: 1, user: signedIn, overrideAccess: false }).catch(() => null)
  if (!doc) throw new APIError(NOT_FOUND, 404)
  return toView(doc as unknown as Record<string, unknown>, new Map())
}

export const createImportProfile = async (payload: Payload, user: Actor, raw: ImportProfileInput): Promise<ImportProfileView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const profileName = String(raw.profileName || '').trim()
  if (!profileName) throw new APIError('请填写配置名称。', 422)
  const customerId = String(raw.customerId || '').trim()
  if (!customerId) throw new APIError(CUSTOMER_MISSING, 422)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError(SCOPE_DENIED, 403)
  await assertCustomer(payload, customerId)
  const spec = validateSpec(raw.spec)

  if (raw.isDefault) await clearOtherDefaults(payload, customerId)
  const created = await payload.create({
    collection: 'bom-import-profiles',
    data: { profileName, customer: customerId, description: String(raw.description || ''), isDefault: Boolean(raw.isDefault), spec },
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'import',
    action: 'import_profile_create',
    targetType: 'bom-import-profiles',
    targetId: String(created.id),
    afterData: { profileName, customerId, isDefault: Boolean(raw.isDefault), ruleCount: countRules(spec) },
  })
  const names = await loadCustomerNames(payload, [customerId])
  return toView(created as unknown as Record<string, unknown>, names)
}

export const updateImportProfile = async (payload: Payload, id: string, user: Actor, raw: ImportProfileInput): Promise<ImportProfileView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'bom-import-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as Record<string, unknown> | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  const customerId = raw.customerId === undefined ? relationId(existing.customer) : String(raw.customerId || '').trim()
  if (!customerId) throw new APIError(CUSTOMER_MISSING, 422)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError(SCOPE_DENIED, 403)
  if (customerId !== relationId(existing.customer)) await assertCustomer(payload, customerId)

  const profileName = raw.profileName === undefined ? String(existing.profileName || '') : String(raw.profileName || '').trim()
  if (!profileName) throw new APIError('请填写配置名称。', 422)
  const spec = raw.spec === undefined ? undefined : validateSpec(raw.spec)
  const isDefault = raw.isDefault === undefined ? Boolean(existing.isDefault) : Boolean(raw.isDefault)
  if (isDefault) await clearOtherDefaults(payload, customerId, id)

  const updated = await payload.update({
    collection: 'bom-import-profiles',
    id,
    data: {
      profileName,
      customer: customerId,
      ...(raw.description !== undefined ? { description: String(raw.description || '') } : {}),
      isDefault,
      ...(spec !== undefined ? { spec } : {}),
    },
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'import',
    action: 'import_profile_update',
    targetType: 'bom-import-profiles',
    targetId: id,
    afterData: { profileName, customerId, isDefault, ...(spec !== undefined ? { ruleCount: countRules(spec) } : {}) },
  })
  const names = await loadCustomerNames(payload, [customerId])
  return toView(updated as unknown as Record<string, unknown>, names)
}

export const deleteImportProfile = async (payload: Payload, id: string, user: Actor): Promise<{ id: string }> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'bom-import-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as Record<string, unknown> | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  const customerId = relationId(existing.customer)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError(SCOPE_DENIED, 403)
  await payload.delete({ collection: 'bom-import-profiles', id, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'import',
    action: 'import_profile_delete',
    targetType: 'bom-import-profiles',
    targetId: id,
    afterData: { profileName: existing.profileName, customerId },
  })
  return { id }
}

export const duplicateImportProfile = async (payload: Payload, id: string, user: Actor): Promise<ImportProfileView> => {
  const source = await getImportProfile(payload, id, user)
  return createImportProfile(payload, user, {
    profileName: `${source.profileName}（副本）`.slice(0, 80),
    customerId: source.customerId,
    description: source.description,
    isDefault: false,
    spec: source.spec,
  })
}

// 规格校验：结构不合法时 422，并把第一条错误原样带出（设计器按它定位）。
// 空值也统一过一遍 Zod：无论新建、更新还是复制，「没有规则」存进库的都是同一个规范形态（{ version: 1 }）
const validateSpec = (value: unknown): Record<string, unknown> => {
  const parsed = importSpecSchema.safeParse(value ?? {})
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const path = first?.path?.length ? `${first.path.join('.')}: ` : ''
    throw new APIError(`${SPEC_INVALID}${path}${first?.message ?? ''}`, 422)
  }
  return parsed.data as Record<string, unknown>
}

const countRules = (spec: Record<string, unknown>): number =>
  ['columns', 'rowFilters', 'derivedFields', 'requiredFields'].reduce((sum, key) => sum + (Array.isArray(spec[key]) ? (spec[key] as unknown[]).length : 0), 0)

// 上传前预览 / 匹配前核对：按配置的规格套到一组解析结果上（Worker 与预览共用，口径一致）
export const previewProfileSpec = (records: Parameters<typeof applyProfileSpec>[0], spec: unknown) => {
  const validated = validateSpec(spec)
  return applyProfileSpec(records, validated as Parameters<typeof applyProfileSpec>[1])
}

// 重新解析 / 重试时沿用：按 ID 取配置（校验归属）
export { resolveBomImportProfile }
