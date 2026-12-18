import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, scopeConstraint, seesEverything, type Actor } from '@/lib/access/policy'
import type { Locale } from '@/i18n/config'
import { recordAudit } from '@/modules/platform'

import {
  buildSamplePreviewInput,
  evaluateExportTemplate,
  type TemplateCandidateInfo,
  type TemplateMaterialInfo,
  type TemplateReviewInfo,
  type TemplateRowInfo,
} from './exportTemplateEngine'
import {
  exportTemplatePayloadSchema,
  type ExportPreviewResult,
  type ExportSheetConfig,
  type ExportTemplateInput,
  type ExportTemplateSummary,
  type ExportTemplateView,
} from './exportTemplateSchema'

// BOM 导出模板领域服务（v0.17.0，对接蓝图 N7-03）：
// - 读与选用：需要 bom.read；全局模板所有有 bom.read 的账号可见，客户专属模板按客户范围收窄。
// - 新建 / 编辑 / 复制 / 删除：需要 rules.write，且客户专属模板要求在数据范围内（全局模板仅全库范围账号可改，避免单客户用户误改全局模板）。
// - 唯一默认：同一客户（或全局范围）内至多一套启用中的默认模板，勾选「默认模板」时自动取消同范围旧默认。
// - 所有写操作记审计日志（模块 export）。

const SIGN_IN_REQUIRED = '请先登录后再操作导出模板。'
const READ_DENIED = '当前账号没有「BOM：查看」权限。'
const WRITE_DENIED = '当前账号没有「规则：编辑」权限，不能维护导出模板。'
const SCOPE_DENIED = '当前账号无权维护该客户的导出模板。'
const GLOBAL_WRITE_DENIED = '只有具备全部数据范围的账号才能维护全局导出模板。'
const NOT_FOUND = '导出模板不存在。'
const CODE_DUPLICATE = '模板编码已存在，请换一个编码。'
const CUSTOMER_MISMATCH = '所选导出模板不属于这份 BOM 的客户。'
const ARCHIVED_TEMPLATE = '所选导出模板已归档，不能用于导出。'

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
  return ascii ? `${ascii}-${suffix}` : `tpl-${suffix}`
}

type RawTemplateDoc = {
  id: string
  name: string
  code?: string | null
  customer?: unknown
  description?: string | null
  isDefault?: boolean | null
  status?: 'active' | 'archived' | null
  fileNamePattern?: string | null
  includeLegacySheet?: boolean | null
  includeReviewSheet?: boolean | null
  sheets?: unknown
  createdAt?: string
  updatedAt?: string
}

const toView = (doc: RawTemplateDoc, customerNames: Map<string, string>): ExportTemplateView => {
  const customerId = relationId(doc.customer)
  const customerObj = doc.customer && typeof doc.customer === 'object' ? (doc.customer as { name?: string | null }) : null
  const customerName = customerId ? customerObj?.name || customerNames.get(customerId) || customerId : ''
  const sheets = Array.isArray(doc.sheets) ? (doc.sheets as ExportSheetConfig[]) : []
  return {
    id: String(doc.id),
    name: doc.name,
    code: doc.code || '',
    customerId,
    customerName,
    description: doc.description || '',
    isDefault: Boolean(doc.isDefault),
    status: doc.status === 'archived' ? 'archived' : 'active',
    fileNamePattern: doc.fileNamePattern || '{bomName}_{template}_{date}',
    includeLegacySheet: Boolean(doc.includeLegacySheet),
    includeReviewSheet: doc.includeReviewSheet !== false,
    sheets,
    createdAt: doc.createdAt || '',
    updatedAt: doc.updatedAt || '',
  }
}

const toSummary = (view: ExportTemplateView): ExportTemplateSummary => ({
  id: view.id,
  name: view.name,
  code: view.code,
  customerId: view.customerId,
  customerName: view.customerName,
  description: view.description,
  isDefault: view.isDefault,
  status: view.status,
  fileNamePattern: view.fileNamePattern,
  updatedAt: view.updatedAt,
  sheetCount: view.sheets.length,
  columnCount: view.sheets.reduce((sum, s) => sum + (Array.isArray(s.columns) ? s.columns.length : 0), 0),
})

const loadCustomerNames = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { docs } = await payload.find({ collection: 'customers', where: { id: { in: unique } }, limit: unique.length, depth: 0, overrideAccess: true })
  return new Map(docs.map((c) => [String(c.id), c.name]))
}

const assertCanWriteTarget = (user: SignedInAccount, customerId: string) => {
  if (!can(user, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  if (!customerId) {
    if (!seesEverything(user)) throw new APIError(GLOBAL_WRITE_DENIED, 403)
    return
  }
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
}

const validateInput = (raw: unknown): ExportTemplateInput => {
  const parsed = exportTemplatePayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    throw new APIError(first?.message || '导出模板配置不合法。', 422)
  }
  return parsed.data
}

// 同一范围（某客户或全局）内至多一套默认模板
const clearOtherDefaults = async (payload: Payload, customerId: string, exceptId?: string) => {
  const scopeWhere: Where = customerId ? { customer: { equals: customerId } } : { customer: { exists: false } }
  const where: Where = exceptId
    ? { and: [scopeWhere, { isDefault: { equals: true } }, { id: { not_equals: exceptId } }] }
    : { and: [scopeWhere, { isDefault: { equals: true } }] }
  const { docs } = await payload.find({ collection: 'bom-export-templates', where, limit: 100, depth: 0, overrideAccess: true })
  for (const doc of docs) {
    await payload.update({
      collection: 'bom-export-templates',
      id: doc.id,
      data: { isDefault: false },
      overrideAccess: true,
    })
  }
}

// 列出当前账号可见的导出模板。传入 customerId 时只返回「该客户专属 + 全局模板」供 BOM 导出下拉选用
export const listExportTemplates = async (
  payload: Payload,
  user: Actor,
  options: { customerId?: string; status?: 'active' | 'archived' | 'all' } = {},
): Promise<ExportTemplateSummary[]> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'bom.read')) throw new APIError(READ_DENIED, 403)

  const parts: Where[] = []
  if (options.status && options.status !== 'all') {
    parts.push({ status: { equals: options.status } })
  }
  if (options.customerId) {
    if (!canAccessCustomer(signedIn, options.customerId)) throw new APIError(SCOPE_DENIED, 403)
    parts.push({ or: [{ customer: { equals: options.customerId } }, { customer: { exists: false } }] })
  } else {
    const scope = scopeConstraint(signedIn, { customer: 'customer' })
    if (scope === false) parts.push({ customer: { exists: false } })
    else if (scope !== true) parts.push({ or: [{ customer: { exists: false } }, scope] })
  }

  const where: Where | undefined = parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : { and: parts }
  const { docs } = await payload.find({
    collection: 'bom-export-templates',
    where,
    sort: ['-isDefault', '-updatedAt'],
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  const rawDocs = docs as unknown as RawTemplateDoc[]
  const names = await loadCustomerNames(payload, rawDocs.map((d) => relationId(d.customer)))
  const views = rawDocs.map((d) => toView(d, names))
  // 面向某个客户列出时，客户专属模板排在全局模板前面，默认模板优先
  if (options.customerId) {
    views.sort((a, b) => {
      const aOwn = a.customerId === options.customerId ? 1 : 0
      const bOwn = b.customerId === options.customerId ? 1 : 0
      if (aOwn !== bOwn) return bOwn - aOwn
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }
  return views.map(toSummary)
}

export const getExportTemplate = async (payload: Payload, id: string, user: Actor): Promise<ExportTemplateView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const doc = (await payload
    .findByID({ collection: 'bom-export-templates', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as RawTemplateDoc | null
  if (!doc) throw new APIError(NOT_FOUND, 404)
  const customerId = relationId(doc.customer)
  if (customerId && !canAccessCustomer(signedIn, customerId)) throw new APIError(NOT_FOUND, 404)
  const names = await loadCustomerNames(payload, customerId ? [customerId] : [])
  return toView(doc, names)
}

export const createExportTemplate = async (payload: Payload, user: Actor, raw: unknown): Promise<ExportTemplateView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const input = validateInput(raw)
  const customerId = input.customerId?.trim() || ''
  assertCanWriteTarget(signedIn, customerId)

  if (customerId) {
    const exists = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!exists) throw new APIError('所选客户不存在。', 422)
  }

  const code = input.code?.trim() || slugifyCode(input.name)
  const existingCode = await payload.find({
    collection: 'bom-export-templates',
    where: { code: { equals: code } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existingCode.docs.length > 0) throw new APIError(CODE_DUPLICATE, 409)

  const status = input.status ?? 'active'
  const isDefault = status === 'active' && Boolean(input.isDefault)
  if (isDefault) await clearOtherDefaults(payload, customerId)

  const created = (await payload.create({
    collection: 'bom-export-templates',
    data: {
      name: input.name,
      code,
      customer: customerId || null,
      description: input.description || '',
      isDefault,
      status,
      fileNamePattern: input.fileNamePattern || '{bomName}_{template}_{date}',
      includeLegacySheet: Boolean(input.includeLegacySheet),
      includeReviewSheet: input.includeReviewSheet !== false,
      sheets: input.sheets,
      createdBy: signedIn.id,
      updatedBy: signedIn.id,
    } as never,
    overrideAccess: true,
  })) as unknown as RawTemplateDoc

  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'export',
    action: 'export_template_create',
    targetType: 'bom-export-templates',
    targetId: String(created.id),
    afterData: { name: input.name, code, customerId: customerId || null, isDefault, sheetCount: input.sheets.length },
  })

  const names = await loadCustomerNames(payload, customerId ? [customerId] : [])
  return toView(created, names)
}

export const updateExportTemplate = async (payload: Payload, id: string, user: Actor, raw: unknown): Promise<ExportTemplateView> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload
    .findByID({ collection: 'bom-export-templates', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as RawTemplateDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)

  const oldCustomerId = relationId(existing.customer)
  assertCanWriteTarget(signedIn, oldCustomerId)

  const input = validateInput(raw)
  const nextCustomerId = input.customerId === undefined ? oldCustomerId : input.customerId?.trim() || ''
  assertCanWriteTarget(signedIn, nextCustomerId)

  if (nextCustomerId && nextCustomerId !== oldCustomerId) {
    const exists = await payload.findByID({ collection: 'customers', id: nextCustomerId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!exists) throw new APIError('所选客户不存在。', 422)
  }

  const nextCode = input.code?.trim() || existing.code || slugifyCode(input.name)
  if (nextCode !== existing.code) {
    const duplicate = await payload.find({
      collection: 'bom-export-templates',
      where: { and: [{ code: { equals: nextCode } }, { id: { not_equals: id } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (duplicate.docs.length > 0) throw new APIError(CODE_DUPLICATE, 409)
  }

  const status = input.status ?? (existing.status === 'archived' ? 'archived' : 'active')
  const isDefault = status === 'active' && Boolean(input.isDefault)
  if (isDefault) await clearOtherDefaults(payload, nextCustomerId, id)

  const updated = (await payload.update({
    collection: 'bom-export-templates',
    id,
    data: {
      name: input.name,
      code: nextCode,
      customer: nextCustomerId || null,
      description: input.description ?? '',
      isDefault,
      status,
      fileNamePattern: input.fileNamePattern || '{bomName}_{template}_{date}',
      includeLegacySheet: Boolean(input.includeLegacySheet),
      includeReviewSheet: input.includeReviewSheet !== false,
      sheets: input.sheets,
      updatedBy: signedIn.id,
    } as never,
    overrideAccess: true,
  })) as unknown as RawTemplateDoc

  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'export',
    action: 'export_template_update',
    targetType: 'bom-export-templates',
    targetId: id,
    afterData: { name: input.name, code: nextCode, customerId: nextCustomerId || null, isDefault, status, sheetCount: input.sheets.length },
  })

  const names = await loadCustomerNames(payload, nextCustomerId ? [nextCustomerId] : [])
  return toView(updated, names)
}

export const deleteExportTemplate = async (payload: Payload, id: string, user: Actor): Promise<{ id: string }> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'rules.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload
    .findByID({ collection: 'bom-export-templates', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as RawTemplateDoc | null
  if (!existing) throw new APIError(NOT_FOUND, 404)

  const customerId = relationId(existing.customer)
  assertCanWriteTarget(signedIn, customerId)

  await payload.delete({ collection: 'bom-export-templates', id, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(signedIn.id),
    module: 'export',
    action: 'export_template_delete',
    targetType: 'bom-export-templates',
    targetId: id,
    afterData: { name: existing.name, code: existing.code, customerId: customerId || null },
  })
  return { id }
}

export const duplicateExportTemplate = async (payload: Payload, id: string, user: Actor): Promise<ExportTemplateView> => {
  const source = await getExportTemplate(payload, id, user)
  return createExportTemplate(payload, user, {
    name: `${source.name}（副本）`.slice(0, 80),
    code: slugifyCode(source.code || source.name),
    customerId: source.customerId || null,
    description: source.description,
    isDefault: false,
    status: 'active',
    fileNamePattern: source.fileNamePattern,
    includeLegacySheet: source.includeLegacySheet,
    includeReviewSheet: source.includeReviewSheet,
    sheets: source.sheets,
  })
}

// 导出执行时的模板解析顺序：
// 1. 显式传 templateId → 必须存在、启用中，且属于该客户或全局（不匹配抛 422/404）
// 2. 传 templateId === 'legacy' → 强制走系统传统 30 列（即便客户配置了偏好/默认模板也能一键回退）
// 3. 未传 → 优先取客户偏好 preferredExportTemplate（若启用且归属合法）→ 客户默认启用模板 → 全局默认启用模板 → null（原有 30 列）
export const resolveExportTemplateForBom = async (
  payload: Payload,
  input: { customerId: string; templateId?: string | null },
): Promise<ExportTemplateView | null> => {
  if (input.templateId === 'legacy') return null
  if (input.templateId) {
    const doc = (await payload
      .findByID({ collection: 'bom-export-templates', id: input.templateId, depth: 0, overrideAccess: true })
      .catch(() => null)) as unknown as RawTemplateDoc | null
    if (!doc) throw new APIError(NOT_FOUND, 404)
    if (doc.status === 'archived') throw new APIError(ARCHIVED_TEMPLATE, 422)
    const tplCustomerId = relationId(doc.customer)
    if (tplCustomerId && tplCustomerId !== input.customerId) throw new APIError(CUSTOMER_MISMATCH, 422)
    const names = await loadCustomerNames(payload, tplCustomerId ? [tplCustomerId] : [])
    return toView(doc, names)
  }

  // 客户偏好优先于 isDefault 标记：若偏好指向的模板已被归档或删除，自动降级而不阻断导出
  const customerDoc = (await payload
    .findByID({ collection: 'customers', id: input.customerId, depth: 0, overrideAccess: true })
    .catch(() => null)) as { preferredExportTemplate?: unknown } | null
  const preferredId = relationId(customerDoc?.preferredExportTemplate)
  if (preferredId) {
    const prefDoc = (await payload
      .findByID({ collection: 'bom-export-templates', id: preferredId, depth: 0, overrideAccess: true })
      .catch(() => null)) as unknown as RawTemplateDoc | null
    if (prefDoc && prefDoc.status === 'active') {
      const owner = relationId(prefDoc.customer)
      if (!owner || owner === input.customerId) {
        const names = await loadCustomerNames(payload, owner ? [owner] : [])
        return toView(prefDoc, names)
      }
    }
  }

  const byCustomer = await payload.find({
    collection: 'bom-export-templates',
    where: { and: [{ customer: { equals: input.customerId } }, { isDefault: { equals: true } }, { status: { equals: 'active' } }] },
    sort: '-updatedAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const picked = (byCustomer.docs[0] as unknown as RawTemplateDoc | undefined) ?? null
  if (picked) {
    const names = await loadCustomerNames(payload, [input.customerId])
    return toView(picked, names)
  }

  const globalDefault = await payload.find({
    collection: 'bom-export-templates',
    where: { and: [{ customer: { exists: false } }, { isDefault: { equals: true } }, { status: { equals: 'active' } }] },
    sort: '-updatedAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const pickedGlobal = (globalDefault.docs[0] as unknown as RawTemplateDoc | undefined) ?? null
  return pickedGlobal ? toView(pickedGlobal, new Map()) : null
}

// 设计器实时预览：支持传入未保存的模板草稿，按真实 BOM（前 25 行，需在用户客户范围内）或内置示例数据实时求值。
// locale 是预览语言（不传时是中文）：表名、表头与取值与同一种语言的导出一致
export const previewExportTemplate = async (
  payload: Payload,
  user: Actor,
  input: { template: unknown; bomFileId?: string; locale?: Locale },
): Promise<ExportPreviewResult> => {
  const signedIn = requireSignedIn(user)
  if (!can(signedIn, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const template = validateInput(input.template)
  const locale = input.locale ?? 'zh'

  if (!input.bomFileId) {
    return evaluateExportTemplate(template, buildSamplePreviewInput(locale), { maxRowsPerSheet: 25, sampleSource: 'mock', locale })
  }

  const bomFile = await payload.findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!bomFile) throw new APIError('所选 BOM 不存在。', 404)
  const customerId = relationId(bomFile.customer)
  if (!canAccessCustomer(signedIn, customerId)) throw new APIError('当前账号无权预览该客户的 BOM。', 403)

  const [customer, rowsRes, latestRunRes] = await Promise.all([
    payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null),
    payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomFile.id } }, sort: 'rowNo', limit: 25, depth: 0, overrideAccess: true }),
    payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFile.id } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true }),
  ])

  const rowIds = rowsRes.docs.map((r) => String(r.id))
  const runId = latestRunRes.docs[0]?.id ? String(latestRunRes.docs[0].id) : ''
  const [candidatesRes, reviewsRes] =
    runId && rowIds.length > 0
      ? await Promise.all([
          payload.find({
            collection: 'matching-candidates',
            where: { and: [{ matchingRun: { equals: runId } }, { bomRow: { in: rowIds } }] },
            sort: 'rank',
            limit: 250,
            depth: 0,
            overrideAccess: true,
          }),
          payload.find({
            collection: 'bom-row-reviews',
            where: { and: [{ matchingRun: { equals: runId } }, { bomRow: { in: rowIds } }] },
            sort: 'createdAt',
            limit: 250,
            depth: 0,
            overrideAccess: true,
          }),
        ])
      : [{ docs: [] }, { docs: [] }]

  const materialIds = new Set<string>()
  for (const c of candidatesRes.docs) {
    const mid = relationId(c.material)
    if (mid) materialIds.add(mid)
  }
  for (const rv of reviewsRes.docs) {
    const mid = relationId(rv.selectedMaterial)
    if (mid) materialIds.add(mid)
  }
  const matMap = new Map<string, TemplateMaterialInfo>()
  if (materialIds.size > 0) {
    const mids = [...materialIds]
    const [mats, params] = await Promise.all([
      payload.find({ collection: 'materials', where: { id: { in: mids } }, limit: mids.length, depth: 0, overrideAccess: true }),
      payload.find({ collection: 'material-parameters', where: { material: { in: mids } }, limit: mids.length, depth: 0, overrideAccess: true }),
    ])
    const paramMap = new Map<string, Record<string, unknown>>()
    for (const p of params.docs) {
      const mid = relationId(p.material)
      if (mid && p.extraParameters && typeof p.extraParameters === 'object') {
        paramMap.set(mid, p.extraParameters as Record<string, unknown>)
      }
    }
    for (const m of mats.docs) {
      matMap.set(String(m.id), {
        materialCode: m.materialCode,
        normalizedName: m.normalizedName,
        manufacturerPN: m.manufacturerPN,
        manufacturer: m.manufacturer,
        lifecycleStatus: m.lifecycleStatus,
        category: m.category,
        parameters: paramMap.get(String(m.id)),
      })
    }
  }

  const candidatesByRow = new Map<string, TemplateCandidateInfo[]>()
  for (const c of candidatesRes.docs) {
    const rid = relationId(c.bomRow)
    const mid = relationId(c.material)
    if (!rid || !mid) continue
    candidatesByRow.set(rid, [
      ...(candidatesByRow.get(rid) || []),
      {
        materialId: mid,
        rank: c.rank,
        score: c.score,
        matchSource: c.matchSource || 'rule',
        reasonSummary: c.reasonSummary || '',
        material: matMap.get(mid) ?? null,
      },
    ])
  }

  const reviewerIds = [...new Set(reviewsRes.docs.map((rv) => relationId(rv.reviewedBy)).filter(Boolean))]
  const reviewerNames = new Map<string, string>()
  if (reviewerIds.length > 0) {
    const usersRes = await payload.find({ collection: 'users', where: { id: { in: reviewerIds } }, limit: reviewerIds.length, depth: 0, overrideAccess: true })
    for (const u of usersRes.docs) reviewerNames.set(String(u.id), u.username || u.email || String(u.id))
  }
  const reviewsByRow = new Map<string, TemplateReviewInfo>()
  for (const rv of reviewsRes.docs) {
    const rid = relationId(rv.bomRow)
    const mid = relationId(rv.selectedMaterial)
    if (!rid) continue
    reviewsByRow.set(rid, {
      action: rv.action,
      comment: rv.comment || '',
      reviewedAt: rv.reviewedAt,
      reviewer: reviewerNames.get(relationId(rv.reviewedBy)) || relationId(rv.reviewedBy),
      material: mid ? matMap.get(mid) ?? null : null,
    })
  }

  const rows: TemplateRowInfo[] = rowsRes.docs.map((row) => ({
    id: String(row.id),
    rowNo: row.rowNo,
    rawData: row.rawData,
    customerPartNumber: row.customerPartNumber,
    manufacturerPN: row.manufacturerPN,
    description: row.description,
    refdes: row.refdes,
    qty: row.qty,
    packageRaw: row.packageRaw,
    layer: row.layer,
    normalizedData: row.normalizedData,
    currentStatus: row.currentStatus,
  }))

  return evaluateExportTemplate(
    template,
    {
      bomName: bomFile.versionLabel || String(bomFile.id),
      customerName: customer?.name || customerId,
      projectName: bomFile.projectName || '',
      rows,
      candidatesByRow,
      reviewsByRow,
    },
    { maxRowsPerSheet: 25, sampleSource: 'bom', locale },
  )
}
