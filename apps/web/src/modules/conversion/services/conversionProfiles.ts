import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { recordAudit } from '@/modules/platform'

// 转化方案的领域服务（v0.20.0，BOM 转化自定义第四段）：把「导入配置 + 匹配方案 + 导出模板」组合成一套命名方案，
// 上传转化时一键套用。三个环节都是可选关联；留空的环节在运行时各自按默认解析（客户偏好 → 客户默认 → 全局默认 → 系统默认）
// （那套解析在各自的模块里，这里只负责组合、归属校验与审计）。
// 读与选用需要 customers.read（按客户范围）；写需要 rules.write

const SIGN_IN_REQUIRED = '请先登录后再操作转化方案。'
const READ_DENIED = '当前账号没有「客户：查看」权限。'
const WRITE_DENIED = '当前账号没有「规则：编辑」权限，不能维护转化方案。'
const SCOPE_DENIED = '当前账号无权维护该客户的转化方案。'
const NOT_FOUND = '转化方案不存在。'
const LINK_MISMATCH = '转化方案引用的{kind}不属于这个客户。'
const LINK_MISSING = '转化方案引用的{kind}不存在。'
const LINK_ARCHIVED = '转化方案引用的{kind}已归档。'

const KIND_LABELS = { import: '导入配置', matching: '匹配方案', export: '导出模板' } as const
type LinkKind = keyof typeof KIND_LABELS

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

export type ConversionProfileView = {
  id: string
  name: string
  customerId: string
  customerName: string
  description: string
  isDefault: boolean
  importProfileId: string
  importProfileName: string
  matchingProfileId: string
  matchingProfileName: string
  exportTemplateId: string
  exportTemplateName: string
  updatedAt: string
}

export type ConversionProfileInput = {
  name?: string
  customerId?: string | null
  description?: string
  isDefault?: boolean
  importProfileId?: string | null
  matchingProfileId?: string | null
  exportTemplateId?: string | null
}

// 运行时解析结果：三个环节各自该用的 ID（空串 = 不指定，由该环节自己按默认解析）
export type ConversionChain = {
  conversionProfileId: string
  conversionProfileName: string
  importProfileId: string
  matchingProfileId: string
  exportTemplateId: string
  // 上传时显式给的值优先于方案里的（用户在上传页改了某一项）
  overrides: Partial<Record<'importProfileId' | 'matchingProfileId' | 'exportTemplateId', string>>
}

type RawDoc = Record<string, unknown>

const toView = (doc: RawDoc, customerName: string): ConversionProfileView => {
  const nameOf = (value: unknown, fallback: string) =>
    value && typeof value === 'object' ? String((value as { profileName?: string; name?: string }).profileName ?? (value as { name?: string }).name ?? fallback) : fallback
  return {
    id: String(doc.id),
    name: String(doc.name || ''),
    customerId: relationId(doc.customer),
    customerName,
    description: String(doc.description || ''),
    isDefault: Boolean(doc.isDefault),
    importProfileId: relationId(doc.importProfile),
    importProfileName: nameOf(doc.importProfile, relationId(doc.importProfile)),
    matchingProfileId: relationId(doc.matchingProfile),
    matchingProfileName: nameOf(doc.matchingProfile, relationId(doc.matchingProfile)),
    exportTemplateId: relationId(doc.exportTemplate),
    exportTemplateName: nameOf(doc.exportTemplate, relationId(doc.exportTemplate)),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : '',
  }
}

const loadCustomerName = async (payload: Payload, customerId: string): Promise<string> => {
  if (!customerId) return ''
  const customer = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
  return String(customer?.name ?? '')
}

// 归属校验：引用的导入配置必须属于该客户；匹配方案 / 导出模板必须属于该客户或为全局；且都存在、未归档
const assertLinks = async (payload: Payload, customerId: string, input: ConversionProfileInput) => {
  const checks: Array<{ kind: LinkKind; id: string; collection: 'bom-import-profiles' | 'matching-profiles' | 'bom-export-templates'; allowGlobal: boolean }> = [
    { kind: 'import', id: input.importProfileId?.trim() || '', collection: 'bom-import-profiles', allowGlobal: false },
    { kind: 'matching', id: input.matchingProfileId?.trim() || '', collection: 'matching-profiles', allowGlobal: true },
    { kind: 'export', id: input.exportTemplateId?.trim() || '', collection: 'bom-export-templates', allowGlobal: true },
  ]
  for (const check of checks) {
    if (!check.id) continue
    const label = KIND_LABELS[check.kind]
    const doc = (await payload.findByID({ collection: check.collection, id: check.id, depth: 0, overrideAccess: true }).catch(() => null)) as RawDoc | null
    if (!doc) throw new APIError(LINK_MISSING.replace('{kind}', label), 422)
    const owner = relationId(doc.customer)
    if (owner && owner !== customerId) throw new APIError(LINK_MISMATCH.replace('{kind}', label), 422)
    if (!owner && !check.allowGlobal) throw new APIError(LINK_MISMATCH.replace('{kind}', label), 422)
    if (doc.status === 'archived') throw new APIError(LINK_ARCHIVED.replace('{kind}', label), 422)
  }
}

const clearOtherDefaults = async (payload: Payload, customerId: string, exceptId?: string) => {
  const where: Where = exceptId
    ? { and: [{ customer: { equals: customerId } }, { isDefault: { equals: true } }, { id: { not_equals: exceptId } }] }
    : { and: [{ customer: { equals: customerId } }, { isDefault: { equals: true } }] }
  const { docs } = await payload.find({ collection: 'conversion-profiles', where, limit: 50, depth: 0, overrideAccess: true })
  for (const doc of docs) await payload.update({ collection: 'conversion-profiles', id: doc.id, data: { isDefault: false }, overrideAccess: true })
}

const assertWriteTarget = (user: SignedInAccount, customerId: string) => {
  if (!can(user, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  if (!customerId) throw new APIError('请选择客户。', 422)
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
}

const linkData = (input: ConversionProfileInput) => ({
  importProfile: input.importProfileId?.trim() || null,
  matchingProfile: input.matchingProfileId?.trim() || null,
  exportTemplate: input.exportTemplateId?.trim() || null,
})

export const listConversionProfiles = async (payload: Payload, user: Actor, options: { customerId?: string } = {}): Promise<ConversionProfileView[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const where: Where | undefined = options.customerId ? { customer: { equals: options.customerId } } : undefined
  const { docs } = await payload.find({
    collection: 'conversion-profiles',
    user: signedIn,
    where,
    sort: ['-isDefault', 'name'],
    limit: 200,
    depth: 1,
    overrideAccess: false,
  })
  return (docs as unknown as RawDoc[]).map((doc) => toView(doc, doc.customer && typeof doc.customer === 'object' ? String((doc.customer as { name?: string }).name ?? '') : ''))
}

export const getConversionProfile = async (payload: Payload, id: string, user: Actor): Promise<ConversionProfileView> => {
  const signedIn = requireSignedIn(user)
  const doc = await payload.findByID({ collection: 'conversion-profiles', id, depth: 1, user: signedIn, overrideAccess: false }).catch(() => null)
  if (!doc) throw new APIError(NOT_FOUND, 404)
  const raw = doc as unknown as RawDoc
  return toView(raw, await loadCustomerName(payload, relationId(raw.customer)))
}

export const createConversionProfile = async (payload: Payload, user: Actor, raw: ConversionProfileInput): Promise<ConversionProfileView> => {
  const signedIn = requireSignedIn(user)
  const name = String(raw.name || '').trim()
  const customerId = raw.customerId?.trim() || ''
  // 权限先于参数校验
  assertWriteTarget(signedIn, customerId)
  if (!name) throw new APIError('请填写方案名称。', 422)
  if (!(await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null))) throw new APIError('所选客户不存在。', 422)
  await assertLinks(payload, customerId, raw)

  const isDefault = Boolean(raw.isDefault)
  if (isDefault) await clearOtherDefaults(payload, customerId)
  const created = (await payload.create({
    collection: 'conversion-profiles',
    data: { name, customer: customerId, description: String(raw.description || ''), isDefault, ...linkData(raw) } as never,
    overrideAccess: true,
  })) as unknown as RawDoc
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'conversion',
    action: 'conversion_profile_create',
    targetType: 'conversion-profiles',
    targetId: String(created.id),
    afterData: { name, customerId, isDefault, ...linkData(raw) },
  })
  return toView(created, await loadCustomerName(payload, customerId))
}

export const updateConversionProfile = async (payload: Payload, id: string, user: Actor, raw: ConversionProfileInput): Promise<ConversionProfileView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'conversion-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  const customerId = raw.customerId === undefined ? relationId(existing.customer) : raw.customerId?.trim() || ''
  assertWriteTarget(signedIn, customerId)
  const name = raw.name === undefined ? String(existing.name || '') : String(raw.name || '').trim()
  if (!name) throw new APIError('请填写方案名称。', 422)
  // 没传的关联沿用原值
  const merged: ConversionProfileInput = {
    importProfileId: raw.importProfileId === undefined ? relationId(existing.importProfile) : raw.importProfileId,
    matchingProfileId: raw.matchingProfileId === undefined ? relationId(existing.matchingProfile) : raw.matchingProfileId,
    exportTemplateId: raw.exportTemplateId === undefined ? relationId(existing.exportTemplate) : raw.exportTemplateId,
  }
  await assertLinks(payload, customerId, merged)
  const isDefault = Boolean(raw.isDefault)
  if (isDefault) await clearOtherDefaults(payload, customerId, id)
  const updated = (await payload.update({
    collection: 'conversion-profiles',
    id,
    data: { name, customer: customerId, description: raw.description ?? String(existing.description || ''), isDefault, ...linkData(merged) } as never,
    overrideAccess: true,
  })) as unknown as RawDoc
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'conversion',
    action: 'conversion_profile_update',
    targetType: 'conversion-profiles',
    targetId: id,
    afterData: { name, customerId, isDefault, ...linkData(merged) },
  })
  return toView(updated, await loadCustomerName(payload, customerId))
}

export const deleteConversionProfile = async (payload: Payload, id: string, user: Actor): Promise<{ id: string }> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'conversion-profiles', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)
  assertWriteTarget(signedIn, relationId(existing.customer))
  await payload.delete({ collection: 'conversion-profiles', id, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'conversion',
    action: 'conversion_profile_delete',
    targetType: 'conversion-profiles',
    targetId: id,
    afterData: { name: existing.name, customerId: relationId(existing.customer) },
  })
  return { id }
}

// 上传页「不用方案」这个选项的值：表示不套任何方案（不是方案 ID）。任务数据里原样带着它
export const NO_CONVERSION_PROFILE = 'none'

// 运行时解析（上传 / 重新解析 / 重试共用）：
// 显式传了 conversionProfileId 就按它（校验存在、属于该客户、引用仍然有效）；没传时取该客户的默认转化方案；都没有 → 三个环节各自为空（各自按默认解析）。
// overrides 里显式给的值优先于方案里的（用户在上传页改了某一项）；没有方案时也照用——显式给的值不能因为没有方案就被丢掉
export const resolveConversionChain = async (
  payload: Payload,
  input: { customerId: string; conversionProfileId?: string | null; overrides?: ConversionChain['overrides'] },
): Promise<ConversionChain> => {
  const pickOverride = (key: 'importProfileId' | 'matchingProfileId' | 'exportTemplateId') => (input.overrides?.[key] || '').trim()
  const empty: ConversionChain = {
    conversionProfileId: '',
    conversionProfileName: '',
    importProfileId: pickOverride('importProfileId'),
    matchingProfileId: pickOverride('matchingProfileId'),
    exportTemplateId: pickOverride('exportTemplateId'),
    overrides: input.overrides ?? {},
  }
  let doc: RawDoc | null = null
  // 「不用方案」不查方案，也不取客户的默认方案（队列里可能还有带这个值的任务，这里认它，不让它们失败）
  const wantsNoProfile = input.conversionProfileId === NO_CONVERSION_PROFILE
  if (input.conversionProfileId && !wantsNoProfile) {
    doc = (await payload.findByID({ collection: 'conversion-profiles', id: input.conversionProfileId, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
    if (!doc) throw new APIError(NOT_FOUND, 404)
    if (relationId(doc.customer) !== input.customerId) throw new APIError('所选转化方案不属于这个客户。', 422)
  } else if (!wantsNoProfile) {
    const found = await payload.find({
      collection: 'conversion-profiles',
      where: { and: [{ customer: { equals: input.customerId } }, { isDefault: { equals: true } }] },
      sort: '-updatedAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    doc = (found.docs[0] ?? null) as unknown as RawDoc | null
  }
  if (!doc) return empty
  // 方案引用的环节可能在方案保存之后被归档 / 改到别的客户：运行时再校验一次，不合法就报可读错误（Worker 失败回写链路会呈现）
  const ids = { importProfileId: relationId(doc.importProfile), matchingProfileId: relationId(doc.matchingProfile), exportTemplateId: relationId(doc.exportTemplate) }
  await assertLinks(payload, input.customerId, ids)
  const pick = (key: 'importProfileId' | 'matchingProfileId' | 'exportTemplateId') => input.overrides?.[key] || ids[key]
  return {
    conversionProfileId: String(doc.id),
    conversionProfileName: String(doc.name || ''),
    importProfileId: pick('importProfileId'),
    matchingProfileId: pick('matchingProfileId'),
    exportTemplateId: pick('exportTemplateId'),
    overrides: input.overrides ?? {},
  }
}

export const CONVERSION_PROFILE_MESSAGES = {
  NOT_FOUND,
  WRITE_DENIED,
  SCOPE_DENIED,
  READ_DENIED,
  SIGN_IN_REQUIRED,
  LINK_MISMATCH,
  LINK_MISSING,
  LINK_ARCHIVED,
} as const
