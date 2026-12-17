import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'

import {
  PROJECT_STATUSES,
  SUBSTITUTE_POLICIES,
  type CustomerPreferenceView,
  type ProjectBomSummary,
  type ProjectDetail,
  type ProjectStatus,
  type ProjectView,
  type SubstitutePolicy,
} from '../client'

// 项目与客户偏好的领域服务（蓝图 4.2 / 4.4、阶段 5 N5-01）：
// - 项目按客户归属，同客户下 code 唯一；读需 customers.read（按客户范围），写需 customers.write + 客户范围
// - 客户偏好集中在 customers 记录上维护（首选导出模板、首选匹配方案、替代料策略、优选品牌、复核时限、四眼审批）

const SIGN_IN_REQUIRED = '请先登录后再操作项目与客户偏好。'
const READ_DENIED = '当前账号没有「客户：查看」权限。'
const WRITE_DENIED = '当前账号没有「客户：编辑」权限。'
const SCOPE_DENIED = '当前账号无权维护该客户的项目或偏好。'
const PROJECT_NOT_FOUND = '项目不存在。'
const CUSTOMER_NOT_FOUND = '客户不存在。'

type SignedInAccount = Exclude<Actor, null | undefined>
type RawDoc = Record<string, unknown>

const requireSignedIn = (user: Actor): SignedInAccount => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  return user
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const relationName = (value: unknown): string => {
  if (value && typeof value === 'object') return String((value as { name?: unknown }).name ?? '')
  return ''
}

const asStatus = (value: unknown): ProjectStatus =>
  PROJECT_STATUSES.includes(value as ProjectStatus) ? (value as ProjectStatus) : 'active'

const asSubstitutePolicy = (value: unknown): SubstitutePolicy =>
  SUBSTITUTE_POLICIES.includes(value as SubstitutePolicy) ? (value as SubstitutePolicy) : 'allow'

type ProjectStats = {
  bomCount: number
  openReviewCount: number
  completedReviewCount: number
  lastBomAt: string | null
}

const emptyStats = (): ProjectStats => ({ bomCount: 0, openReviewCount: 0, completedReviewCount: 0, lastBomAt: null })

const loadProjectStats = async (projectIds: string[]): Promise<Map<string, ProjectStats>> => {
  const map = new Map<string, ProjectStats>()
  if (projectIds.length === 0) return map
  const pool = getDbPool()
  const { rows } = await pool.query<{
    project_id: string
    bom_count: string
    open_review_count: string
    completed_review_count: string
    last_bom_at: Date | string | null
  }>(
    `SELECT
       project_id::text AS project_id,
       COUNT(*)::text AS bom_count,
       COUNT(*) FILTER (WHERE parse_status = 'completed' AND review_completed_at IS NULL)::text AS open_review_count,
       COUNT(*) FILTER (WHERE review_completed_at IS NOT NULL)::text AS completed_review_count,
       MAX(created_at) AS last_bom_at
     FROM bom_files
     WHERE project_id = ANY($1::uuid[])
     GROUP BY project_id`,
    [projectIds],
  )
  for (const row of rows) {
    map.set(row.project_id, {
      bomCount: Number(row.bom_count) || 0,
      openReviewCount: Number(row.open_review_count) || 0,
      completedReviewCount: Number(row.completed_review_count) || 0,
      lastBomAt: row.last_bom_at ? new Date(row.last_bom_at).toISOString() : null,
    })
  }
  return map
}

const toProjectView = (doc: RawDoc, stats: ProjectStats, fallbackCustomerName = ''): ProjectView => ({
  id: String(doc.id),
  name: String(doc.name ?? ''),
  code: String(doc.code ?? ''),
  customerId: relationId(doc.customer),
  customerName: relationName(doc.customer) || fallbackCustomerName,
  status: asStatus(doc.status),
  notes: String(doc.notes ?? ''),
  bomCount: stats.bomCount,
  openReviewCount: stats.openReviewCount,
  completedReviewCount: stats.completedReviewCount,
  lastBomAt: stats.lastBomAt,
  updatedAt: doc.updatedAt ? String(doc.updatedAt) : '',
  createdAt: doc.createdAt ? String(doc.createdAt) : '',
})

export type ProjectInput = {
  name?: string
  code?: string
  customerId?: string
  status?: ProjectStatus
  notes?: string
}

export const listProjects = async (
  payload: Payload,
  user: Actor,
  options: { customerId?: string; status?: string; q?: string } = {},
): Promise<ProjectView[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const conditions: Where[] = []
  if (options.customerId?.trim()) conditions.push({ customer: { equals: options.customerId.trim() } })
  if (options.status && PROJECT_STATUSES.includes(options.status as ProjectStatus)) {
    conditions.push({ status: { equals: options.status } })
  }
  if (options.q?.trim()) {
    const keyword = options.q.trim()
    conditions.push({ or: [{ name: { like: keyword } }, { code: { like: keyword } }] })
  }
  const where: Where | undefined = conditions.length > 0 ? { and: conditions } : undefined
  const { docs } = await payload.find({
    collection: 'projects',
    user: signedIn,
    overrideAccess: false,
    where,
    sort: '-updatedAt',
    limit: 200,
    depth: 1,
  })
  const rawDocs = docs as unknown as RawDoc[]
  const stats = await loadProjectStats(rawDocs.map((doc) => String(doc.id)))
  return rawDocs.map((doc) => toProjectView(doc, stats.get(String(doc.id)) ?? emptyStats()))
}

export const getProject = async (payload: Payload, id: string, user: Actor): Promise<ProjectDetail> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const doc = (await payload
    .findByID({ collection: 'projects', id, depth: 1, user: signedIn, overrideAccess: false })
    .catch(() => null)) as unknown as RawDoc | null
  if (!doc) throw new APIError(PROJECT_NOT_FOUND, 404)

  const [statsMap, bomRes] = await Promise.all([
    loadProjectStats([String(doc.id)]),
    payload.find({
      collection: 'bom-files',
      where: { project: { equals: String(doc.id) } },
      sort: '-createdAt',
      limit: 50,
      depth: 0,
      overrideAccess: true,
    }),
  ])
  const boms: ProjectBomSummary[] = (bomRes.docs as unknown as RawDoc[]).map((item) => ({
    id: String(item.id),
    versionLabel: String(item.versionLabel ?? ''),
    parseStatus: String(item.parseStatus ?? ''),
    rowCount: Number(item.rowCount ?? 0),
    reviewPriority: String(item.reviewPriority ?? 'normal'),
    reviewCompletedAt: item.reviewCompletedAt ? String(item.reviewCompletedAt) : null,
    createdAt: item.createdAt ? String(item.createdAt) : '',
  }))
  return { ...toProjectView(doc, statsMap.get(String(doc.id)) ?? emptyStats()), boms }
}

export const createProject = async (payload: Payload, user: Actor, raw: ProjectInput): Promise<ProjectView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const customerId = String(raw.customerId ?? '').trim()
  if (!customerId) throw new APIError('请选择所属客户。', 422)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError(SCOPE_DENIED, 403)

  const name = String(raw.name ?? '').trim()
  if (!name) throw new APIError('请填写项目名称。', 422)
  if (name.length > 100) throw new APIError('项目名称最多 100 个字符。', 422)

  const status = raw.status !== undefined ? raw.status : 'active'
  if (!PROJECT_STATUSES.includes(status)) throw new APIError('项目状态无效。', 422)

  const customer = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!customer) throw new APIError('所选客户不存在。', 422)

  const created = (await payload.create({
    collection: 'projects',
    data: {
      name,
      code: raw.code?.trim() || '',
      customer: customerId,
      status,
      notes: raw.notes ?? '',
    } as never,
    user: signedIn,
    overrideAccess: true,
  })) as unknown as RawDoc

  return toProjectView(created, emptyStats(), String(customer.name ?? ''))
}

export const updateProject = async (payload: Payload, id: string, user: Actor, raw: ProjectInput): Promise<ProjectView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'projects', id, depth: 1, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(PROJECT_NOT_FOUND, 404)

  const existingCustomerId = relationId(existing.customer)
  if (!canAccessCustomer(signedIn, existingCustomerId)) throw new APIError(SCOPE_DENIED, 403)

  const nextCustomerId = raw.customerId !== undefined ? String(raw.customerId).trim() : existingCustomerId
  if (!nextCustomerId) throw new APIError('请选择所属客户。', 422)
  if (nextCustomerId !== existingCustomerId) {
    if (!canAccessCustomer(signedIn, nextCustomerId)) throw new APIError(SCOPE_DENIED, 403)
    const linked = await payload.count({ collection: 'bom-files', where: { project: { equals: id } }, overrideAccess: true })
    if (linked.totalDocs > 0) throw new APIError('该项目下已有 BOM，不能更换所属客户。', 422)
    const targetCustomer = await payload.findByID({ collection: 'customers', id: nextCustomerId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!targetCustomer) throw new APIError('所选客户不存在。', 422)
  }

  const nextName = raw.name !== undefined ? String(raw.name).trim() : String(existing.name ?? '')
  if (!nextName) throw new APIError('请填写项目名称。', 422)
  if (nextName.length > 100) throw new APIError('项目名称最多 100 个字符。', 422)

  const nextStatus = raw.status !== undefined ? raw.status : asStatus(existing.status)
  if (!PROJECT_STATUSES.includes(nextStatus)) throw new APIError('项目状态无效。', 422)

  const updated = (await payload.update({
    collection: 'projects',
    id,
    data: {
      name: nextName,
      code: raw.code !== undefined ? raw.code.trim() : String(existing.code ?? ''),
      customer: nextCustomerId,
      status: nextStatus,
      notes: raw.notes !== undefined ? raw.notes : String(existing.notes ?? ''),
    } as never,
    user: signedIn,
    overrideAccess: true,
  })) as unknown as RawDoc

  // 项目改名时同步刷新关联 BOM 的冗余 project_name，保持复核队列、导出与报价单显示一致
  if (nextName !== String(existing.name ?? '')) {
    await getDbPool().query('UPDATE bom_files SET project_name = $1, updated_at = now() WHERE project_id = $2', [nextName, id])
  }

  const [statsMap, customer] = await Promise.all([
    loadProjectStats([id]),
    payload.findByID({ collection: 'customers', id: nextCustomerId, depth: 0, overrideAccess: true }).catch(() => null),
  ])
  return toProjectView(updated, statsMap.get(id) ?? emptyStats(), String(customer?.name ?? ''))
}

export const deleteProject = async (payload: Payload, id: string, user: Actor): Promise<{ id: string }> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'projects', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(PROJECT_NOT_FOUND, 404)
  if (!canAccessCustomer(signedIn, relationId(existing.customer))) throw new APIError(SCOPE_DENIED, 403)

  await payload.delete({ collection: 'projects', id, user: signedIn, overrideAccess: true })
  return { id }
}

const normalizeManufacturers = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const text = typeof item === 'string' ? item.trim() : typeof item === 'object' && item !== null ? String((item as { value?: unknown }).value ?? '').trim() : ''
    if (!text) continue
    if (text.length > 60) throw new APIError('单个优选品牌名称最多 60 个字符。', 422)
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length > 20) throw new APIError('优选品牌最多配置 20 项。', 422)
  }
  return out
}

const toCustomerPreferenceView = (doc: RawDoc): CustomerPreferenceView => ({
  customerId: String(doc.id),
  customerName: String(doc.name ?? ''),
  customerCode: String(doc.code ?? ''),
  status: String(doc.status ?? 'active'),
  reviewSlaHours: typeof doc.reviewSlaHours === 'number' && Number.isFinite(doc.reviewSlaHours) ? doc.reviewSlaHours : null,
  reviewApprovalRequired: Boolean(doc.reviewApprovalRequired),
  preferredExportTemplateId: relationId(doc.preferredExportTemplate),
  preferredExportTemplateName: relationName(doc.preferredExportTemplate),
  preferredMatchingProfileId: relationId(doc.preferredMatchingProfile),
  preferredMatchingProfileName: relationName(doc.preferredMatchingProfile),
  substitutePolicy: asSubstitutePolicy(doc.substitutePolicy),
  preferredManufacturers: Array.isArray(doc.preferredManufacturers)
    ? doc.preferredManufacturers
        .map((item) => (typeof item === 'object' && item !== null ? String((item as { value?: unknown }).value ?? '').trim() : String(item ?? '').trim()))
        .filter(Boolean)
    : [],
  updatedAt: doc.updatedAt ? String(doc.updatedAt) : '',
})

export const listCustomerPreferences = async (payload: Payload, user: Actor): Promise<CustomerPreferenceView[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const { docs } = await payload.find({
    collection: 'customers',
    user: signedIn,
    overrideAccess: false,
    sort: 'name',
    limit: 200,
    depth: 1,
  })
  return (docs as unknown as RawDoc[]).map(toCustomerPreferenceView)
}

export const getCustomerPreferences = async (payload: Payload, customerId: string, user: Actor): Promise<CustomerPreferenceView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const doc = (await payload
    .findByID({ collection: 'customers', id: customerId, depth: 1, user: signedIn, overrideAccess: false })
    .catch(() => null)) as unknown as RawDoc | null
  if (!doc) throw new APIError(CUSTOMER_NOT_FOUND, 404)
  return toCustomerPreferenceView(doc)
}

export type CustomerPreferenceInput = {
  reviewSlaHours?: number | null
  reviewApprovalRequired?: boolean
  preferredExportTemplateId?: string | null
  preferredMatchingProfileId?: string | null
  substitutePolicy?: SubstitutePolicy
  preferredManufacturers?: string[]
}

export const updateCustomerPreferences = async (
  payload: Payload,
  customerId: string,
  user: Actor,
  raw: CustomerPreferenceInput,
): Promise<CustomerPreferenceView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError(SCOPE_DENIED, 403)
  const existing = (await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(CUSTOMER_NOT_FOUND, 404)

  const data: Record<string, unknown> = {}
  if (raw.reviewSlaHours !== undefined) {
    if (raw.reviewSlaHours !== null && (!Number.isFinite(raw.reviewSlaHours) || raw.reviewSlaHours <= 0)) {
      throw new APIError('复核时限必须是正数或留空。', 422)
    }
    data.reviewSlaHours = raw.reviewSlaHours
  }
  if (raw.reviewApprovalRequired !== undefined) data.reviewApprovalRequired = Boolean(raw.reviewApprovalRequired)
  if (raw.preferredExportTemplateId !== undefined) data.preferredExportTemplate = raw.preferredExportTemplateId?.trim() || null
  if (raw.preferredMatchingProfileId !== undefined) data.preferredMatchingProfile = raw.preferredMatchingProfileId?.trim() || null
  if (raw.substitutePolicy !== undefined) {
    if (!SUBSTITUTE_POLICIES.includes(raw.substitutePolicy)) throw new APIError('替代料策略无效。', 422)
    data.substitutePolicy = raw.substitutePolicy
  }
  if (raw.preferredManufacturers !== undefined) {
    const normalized = normalizeManufacturers(raw.preferredManufacturers)
    data.preferredManufacturers = normalized.map((value) => ({ value }))
  }

  await payload.update({
    collection: 'customers',
    id: customerId,
    data: data as never,
    user: signedIn,
    overrideAccess: true,
  })
  const refreshed = (await payload.findByID({ collection: 'customers', id: customerId, depth: 1, overrideAccess: true })) as unknown as RawDoc
  return toCustomerPreferenceView(refreshed)
}

export const PROJECT_MESSAGES = {
  SIGN_IN_REQUIRED,
  READ_DENIED,
  WRITE_DENIED,
  SCOPE_DENIED,
  PROJECT_NOT_FOUND,
  CUSTOMER_NOT_FOUND,
} as const
