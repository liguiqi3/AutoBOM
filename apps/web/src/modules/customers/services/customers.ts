import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'

import { CUSTOMER_STATUSES, type CustomerInput, type CustomerListResult, type CustomerStatus, type CustomerView } from '../client'
import { buildCustomerWorkbookBuffer } from './customerSheet'

// 客户主档的工作台服务（清单第 208 节）：客户列表的查询、新建、修改、删除与导出。
// 读要「客户：查看」并按数据范围收窄，写要「客户：维护」并且客户在当前账号的客户范围内（新建沿用集合的规则）；
// 删除时客户集合的 beforeDelete 守卫会拒绝仍有 BOM、匹配运行、项目、报价单或报价条款的客户

const SIGN_IN_REQUIRED = '请先登录后操作客户列表。'
const READ_DENIED = '当前账号没有「客户：查看」权限。'
const WRITE_DENIED = '当前账号没有「客户：编辑」权限。'
const CUSTOMER_NOT_FOUND = '客户不存在。'
const NAME_REQUIRED = '请填写客户名称。'
const NAME_TOO_LONG = '客户名称不能超过 200 个字符。'
const CODE_TOO_LONG = '客户编码不能超过 60 个字符。'
const STATUS_INVALID = '客户状态只能是启用或停用。'
const ALIAS_TOO_LONG = '单个客户别名不能超过 200 个字符。'
const ALIAS_TOO_MANY = '客户别名最多 50 个。'
const CONTACT_TOO_LONG = '联系人不能超过 200 个字符。'
const PHONE_TOO_LONG = '电话不能超过 60 个字符。'
const EMAIL_TOO_LONG = '邮箱不能超过 200 个字符。'
const EMAIL_INVALID = '邮箱格式不正确。'
const NOTES_TOO_LONG = '备注不能超过 2000 个字符。'

type RawDoc = Record<string, unknown>

const requireUser = (user: Actor): Exclude<Actor, null | undefined> => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  return user
}

const asStatus = (value: unknown): CustomerStatus => (value === 'inactive' ? 'inactive' : 'active')

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const textOf = (value: unknown): string => (value === null || value === undefined ? '' : String(value))

const normalizeAliases = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const text = typeof item === 'object' && item !== null ? textOf((item as { value?: unknown }).value).trim() : textOf(item).trim()
    if (!text) continue
    if (text.length > 200) throw new APIError(ALIAS_TOO_LONG, 422)
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length > 50) throw new APIError(ALIAS_TOO_MANY, 422)
  }
  return out
}

const cleanOptional = (value: unknown, max: number, tooLong: string): string | undefined => {
  if (value === undefined) return undefined
  if (value === null) return ''
  const text = String(value).trim()
  if (text.length > max) throw new APIError(tooLong, 422)
  return text
}

const contactOf = (doc: RawDoc): { contact: string; phone: string; email: string; rest: Record<string, unknown> } => {
  const info = asRecord(doc.contactInfo)
  const { contact: _contact, phone: _phone, email: _email, ...rest } = info
  return { contact: textOf(info.contact), phone: textOf(info.phone), email: textOf(info.email), rest }
}

const toCustomerView = (doc: RawDoc, counts?: { projectCount: number; bomCount: number }): CustomerView => {
  const contact = contactOf(doc)
  return {
    id: String(doc.id),
    name: textOf(doc.name),
    code: textOf(doc.code),
    status: asStatus(doc.status),
    aliases: Array.isArray(doc.aliases) ? doc.aliases.map((item) => textOf((item as { value?: unknown })?.value)).filter(Boolean) : [],
    contact: contact.contact,
    phone: contact.phone,
    email: contact.email,
    notes: textOf(doc.notes),
    projectCount: counts?.projectCount ?? 0,
    bomCount: counts?.bomCount ?? 0,
    updatedAt: textOf(doc.updatedAt),
    createdAt: textOf(doc.createdAt),
  }
}

const loadCounts = async (ids: string[]): Promise<Map<string, { projectCount: number; bomCount: number }>> => {
  const map = new Map<string, { projectCount: number; bomCount: number }>()
  if (ids.length === 0) return map
  const pool = getDbPool()
  const [projects, boms] = await Promise.all([
    pool.query<{ id: string; n: number }>('SELECT customer_id::text AS id, count(*)::int AS n FROM projects WHERE customer_id = ANY($1::uuid[]) GROUP BY customer_id', [ids]),
    pool.query<{ id: string; n: number }>('SELECT customer_id::text AS id, count(*)::int AS n FROM bom_files WHERE customer_id = ANY($1::uuid[]) GROUP BY customer_id', [ids]),
  ])
  for (const row of projects.rows) map.set(row.id, { projectCount: row.n, bomCount: 0 })
  for (const row of boms.rows) {
    const current = map.get(row.id) ?? { projectCount: 0, bomCount: 0 }
    current.bomCount = row.n
    map.set(row.id, current)
  }
  return map
}

export type CustomerListOptions = {
  q?: string
  status?: string
  page?: number
  limit?: number
}

const listWhere = (options: CustomerListOptions): Where | undefined => {
  const conditions: Where[] = []
  const q = String(options.q ?? '').trim()
  if (q) {
    conditions.push({ or: [{ name: { contains: q } }, { code: { contains: q } }, { 'aliases.value': { contains: q } }, { notes: { contains: q } }] })
  }
  if (options.status && CUSTOMER_STATUSES.includes(options.status as CustomerStatus)) {
    conditions.push({ status: { equals: options.status } })
  }
  if (conditions.length === 0) return undefined
  return conditions.length === 1 ? conditions[0] : { and: conditions }
}

export const listCustomers = async (payload: Payload, user: Actor, options: CustomerListOptions = {}): Promise<CustomerListResult> => {
  const signedIn = requireUser(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const page = Math.max(1, Math.trunc(Number(options.page ?? 1)) || 1)
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(options.limit ?? 20)) || 20))
  const result = await payload.find({
    collection: 'customers',
    user: signedIn,
    overrideAccess: false,
    where: listWhere(options),
    page,
    limit,
    sort: 'name',
    depth: 0,
  })
  const ids = result.docs.map((doc) => String(doc.id))
  const counts = await loadCounts(ids)
  return {
    customers: (result.docs as unknown as RawDoc[]).map((doc) => toCustomerView(doc, counts.get(String(doc.id)))),
    pagination: { page: result.page ?? page, limit, totalDocs: result.totalDocs, totalPages: result.totalPages ?? 0 },
  }
}

export const exportCustomers = async (payload: Payload, user: Actor, options: Pick<CustomerListOptions, 'q' | 'status'> = {}): Promise<{ buffer: Buffer; filename: string }> => {
  const signedIn = requireUser(user)
  if (!can(signedIn, 'customers.read')) throw new APIError(READ_DENIED, 403)
  const result = await payload.find({
    collection: 'customers',
    user: signedIn,
    overrideAccess: false,
    where: listWhere(options),
    sort: 'name',
    pagination: false,
    depth: 0,
  })
  const rows = (result.docs as unknown as RawDoc[]).map((doc) => {
    const view = toCustomerView(doc)
    return {
      name: view.name,
      code: view.code,
      status: view.status,
      aliases: view.aliases,
      contact: view.contact,
      phone: view.phone,
      email: view.email,
      notes: view.notes,
    }
  })
  return { buffer: await buildCustomerWorkbookBuffer(rows), filename: `customers-${new Date().toISOString().slice(0, 10)}.xlsx` }
}

const parseInput = (raw: CustomerInput, existing?: RawDoc) => {
  const data: Record<string, unknown> = {}
  let contactInfo: Record<string, unknown> | undefined
  const ensureContact = () => {
    if (!contactInfo) contactInfo = { ...asRecord((existing ?? {}).contactInfo) }
    return contactInfo
  }
  if (raw.name !== undefined || !existing) {
    const name = String(raw.name ?? '').trim()
    if (!name) throw new APIError(NAME_REQUIRED, 422)
    if (name.length > 200) throw new APIError(NAME_TOO_LONG, 422)
    data.name = name
  }
  if (raw.code !== undefined) {
    const code = String(raw.code ?? '').trim()
    if (code.length > 60) throw new APIError(CODE_TOO_LONG, 422)
    if (code) data.code = code
  }
  if (raw.status !== undefined) {
    if (!CUSTOMER_STATUSES.includes(raw.status)) throw new APIError(STATUS_INVALID, 422)
    data.status = raw.status
  } else if (!existing) {
    data.status = 'active'
  }
  if (raw.aliases !== undefined) data.aliases = normalizeAliases(raw.aliases).map((value) => ({ value }))
  for (const field of ['contact', 'phone', 'email'] as const) {
    if (raw[field] === undefined) continue
    const max = field === 'contact' ? 200 : field === 'phone' ? 60 : 200
    const tooLong = field === 'contact' ? CONTACT_TOO_LONG : field === 'phone' ? PHONE_TOO_LONG : EMAIL_TOO_LONG
    const value = cleanOptional(raw[field], max, tooLong) ?? ''
    if (field === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new APIError(EMAIL_INVALID, 422)
    ensureContact()[field] = value
  }
  if (contactInfo && Object.keys(contactInfo).length > 0) data.contactInfo = contactInfo
  if (raw.notes !== undefined) data.notes = cleanOptional(raw.notes, 2000, NOTES_TOO_LONG) ?? ''
  return data
}

export const createCustomer = async (payload: Payload, user: Actor, raw: CustomerInput): Promise<CustomerView> => {
  const signedIn = requireUser(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const data = parseInput(raw)
  const created = await payload.create({
    collection: 'customers',
    data: data as never,
    user: signedIn as never,
    overrideAccess: false,
  })
  return toCustomerView(created as unknown as RawDoc)
}

export const updateCustomer = async (payload: Payload, user: Actor, id: string, raw: CustomerInput): Promise<CustomerView> => {
  const signedIn = requireUser(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload
    .findByID({ collection: 'customers', id, depth: 0, user: signedIn as never, overrideAccess: false, disableErrors: true })
    .catch(() => null)) as unknown as RawDoc | null
  if (!existing) throw new APIError(CUSTOMER_NOT_FOUND, 404)
  if (!canAccessCustomer(signedIn, id)) throw new APIError(CUSTOMER_NOT_FOUND, 404)
  const data = parseInput(raw, existing)
  const updated = await payload.update({
    collection: 'customers',
    id,
    data: data as never,
    user: signedIn as never,
    overrideAccess: false,
  })
  const counts = await loadCounts([String(updated.id)])
  return toCustomerView(updated as unknown as RawDoc, counts.get(String(updated.id)))
}

export const deleteCustomer = async (payload: Payload, user: Actor, id: string): Promise<{ id: string }> => {
  const signedIn = requireUser(user)
  if (!can(signedIn, 'customers.write')) throw new APIError(WRITE_DENIED, 403)
  const existing = (await payload
    .findByID({ collection: 'customers', id, depth: 0, user: signedIn as never, overrideAccess: false, disableErrors: true })
    .catch(() => null)) as unknown as RawDoc | null
  if (!existing || !canAccessCustomer(signedIn, id)) throw new APIError(CUSTOMER_NOT_FOUND, 404)
  await payload.delete({ collection: 'customers', id, user: signedIn as never, overrideAccess: false })
  return { id }
}

export const CUSTOMER_MANAGE_MESSAGES = {
  SIGN_IN_REQUIRED,
  READ_DENIED,
  WRITE_DENIED,
  CUSTOMER_NOT_FOUND,
} as const
