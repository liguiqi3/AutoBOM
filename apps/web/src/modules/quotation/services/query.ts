// 报价单列表页与批量报价面板要的数据。都按当前账号的访问控制读（数据范围随角色生效）
import type { Payload, Where } from 'payload'

import type { Actor } from '@/lib/access/policy'
import { accessibleCustomerIds, can } from '@/lib/access/policy'
import { parsePagination, type PaginationQuery } from '@/lib/utils/pagination'

import { BATCH_LIMIT, type Currency, isCurrency, QUOTE_STATUSES, type QuoteStatus } from './pricing'
import { roundAmount } from './money'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

// 数据范围是「授权客户」但一个客户都没授权的账号：访问控制对整张集合都是拒绝（403）。
// 对列表来说这就是「什么都没有」，直接给空结果，不让页面报没有权限
const reachesAnyCustomer = (user: Actor) => user?.dataScope !== 'customers' || accessibleCustomerIds(user).length > 0

export type QuotationListItem = {
  id: string
  quoteNo: string
  customerId: string
  customerName: string
  bomFileId: string
  bomLabel: string
  project: string
  status: QuoteStatus
  currency: Currency
  itemCount: number
  noPriceCount: number
  openRows: number
  totalAmount: number
  marginPct: number
  validUntil: string | null
  createdAt: string
  createdById: string
  createdByName: string
  hasExport: boolean
}

export type QuotationFilters = { status: string; customer: string; q: string; from: string; to: string }

export const parseQuotationFilters = (params: PaginationQuery): QuotationFilters => ({
  status: String(params.status || ''),
  customer: String(params.customer || ''),
  q: String(params.q || '').trim(),
  from: String(params.from || ''),
  to: String(params.to || ''),
})

const statusOf = (value: unknown): QuoteStatus => (QUOTE_STATUSES.includes(value as QuoteStatus) ? (value as QuoteStatus) : 'draft')

export const listQuotations = async (payload: Payload, input: { user: Actor; params: PaginationQuery }) => {
  const { page, limit } = parsePagination(input.params, 20, 100)
  const filters = parseQuotationFilters(input.params)
  if (!reachesAnyCustomer(input.user)) return { items: [] as QuotationListItem[], totalDocs: 0, page, limit, totalPages: 0, filters }
  const where: Where = {
    and: [
      ...(filters.status && filters.status !== 'all' ? [{ status: { equals: filters.status } }] : []),
      ...(filters.customer ? [{ customer: { equals: filters.customer } }] : []),
      ...(filters.from ? [{ createdAt: { greater_than_equal: `${filters.from}T00:00:00.000Z` } }] : []),
      ...(filters.to ? [{ createdAt: { less_than_equal: `${filters.to}T23:59:59.999Z` } }] : []),
      ...(filters.q ? [{ or: [{ quoteNo: { contains: filters.q } }, { project: { contains: filters.q } }] }] : []),
    ],
  }
  const found = await payload.find({ collection: 'quotations', where, sort: '-createdAt', limit, page, depth: 1, overrideAccess: false, user: input.user as never })
  const creatorIds = [...new Set(found.docs.map((doc) => relationId(doc.createdBy)).filter(Boolean))]
  const creators = new Map<string, string>()
  for (const id of creatorIds) {
    const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (account) creators.set(id, account.username || account.email || id)
  }
  const items: QuotationListItem[] = found.docs.map((doc) => ({
    id: String(doc.id),
    quoteNo: doc.quoteNo,
    customerId: relationId(doc.customer),
    customerName: (doc.customer as { name?: string } | undefined)?.name || relationId(doc.customer),
    bomFileId: relationId(doc.bomFile),
    bomLabel: (doc.bomFile as { versionLabel?: string } | undefined)?.versionLabel || relationId(doc.bomFile),
    project: doc.project || '',
    status: statusOf(doc.status),
    currency: isCurrency(doc.currency) ? doc.currency : 'CNY',
    itemCount: doc.itemCount ?? 0,
    noPriceCount: doc.noPriceCount ?? 0,
    openRows: doc.openRows ?? 0,
    totalAmount: roundAmount(doc.totalAmount ?? 0),
    marginPct: doc.marginPct ?? 0,
    validUntil: doc.validUntil ? String(doc.validUntil).slice(0, 10) : null,
    createdAt: doc.createdAt,
    createdById: relationId(doc.createdBy),
    createdByName: creators.get(relationId(doc.createdBy)) || relationId(doc.createdBy),
    hasExport: Boolean(relationId(doc.exportFile)),
  }))
  return { items, totalDocs: found.totalDocs, page, limit, totalPages: found.totalPages, filters }
}

// 顶部卡片：草稿数、已发布数、本月发布的报价（按币种分开加——不同币种的金额不能加在一起）、本月降本潜力
export const quotationKpi = async (payload: Payload, user: Actor) => {
  const empty = { drafts: 0, issued: 0, monthTotals: {} as Partial<Record<Currency, number>>, monthSavings: 0 }
  if (!reachesAnyCustomer(user)) return empty
  const count = (where: Where) => payload.count({ collection: 'quotations', where, overrideAccess: false, user: user as never })
  const monthStart = new Date()
  monthStart.setDate(1)
  monthStart.setHours(0, 0, 0, 0)
  const month = { createdAt: { greater_than_equal: monthStart.toISOString() } }
  const [drafts, issued, thisMonth] = await Promise.all([
    count({ status: { equals: 'draft' } }),
    count({ status: { equals: 'issued' } }),
    payload.find({ collection: 'quotations', where: { and: [{ status: { in: ['issued', 'accepted'] } }, month] }, limit: 500, depth: 0, overrideAccess: false, user: user as never }),
  ])
  const monthTotals: Partial<Record<Currency, number>> = {}
  let savings = 0
  for (const doc of thisMonth.docs) {
    const currency = isCurrency(doc.currency) ? doc.currency : 'CNY'
    monthTotals[currency] = roundAmount((monthTotals[currency] ?? 0) + (doc.totalAmount ?? 0))
    savings += Number(((doc.summary as { potentialSavings?: number } | null)?.potentialSavings ?? 0))
  }
  return { drafts: drafts.totalDocs, issued: issued.totalDocs, monthTotals, monthSavings: roundAmount(savings) }
}

export type QuotableBom = { id: string; versionLabel: string; customerId: string; customerName: string; projectName: string; rowCount: number }

// 可以报价的 BOM：匹配已完成、还没有草稿报价单的，按当前账号的访问控制取（数据范围随角色生效）
export const listQuotableBoms = async (payload: Payload, input: { user: Actor; customer?: string; q?: string; limit?: number }): Promise<QuotableBom[]> => {
  const limit = Math.min(input.limit ?? 50, BATCH_LIMIT)
  if (!can(input.user, 'bom.read') || !reachesAnyCustomer(input.user)) return []
  const found = await payload.find({
    collection: 'bom-files',
    where: {
      and: [
        { parseStatus: { equals: 'completed' } },
        ...(input.customer ? [{ customer: { equals: input.customer } }] : []),
        ...(input.q ? [{ versionLabel: { contains: input.q } }] : []),
      ],
    },
    sort: '-createdAt',
    limit: limit * 2,
    depth: 1,
    overrideAccess: false,
    user: input.user as never,
  })
  const ids = found.docs.map((doc) => String(doc.id))
  const withDraft = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += 300) {
    const drafts = await payload.find({ collection: 'quotations', where: { and: [{ bomFile: { in: ids.slice(offset, offset + 300) } }, { status: { equals: 'draft' } }] }, limit: 1000, depth: 0, overrideAccess: true })
    for (const doc of drafts.docs) withDraft.add(relationId(doc.bomFile))
  }
  return found.docs
    .filter((doc) => !withDraft.has(String(doc.id)))
    .slice(0, limit)
    .map((doc) => ({
      id: String(doc.id),
      versionLabel: doc.versionLabel,
      customerId: relationId(doc.customer),
      customerName: (doc.customer as { name?: string } | undefined)?.name || relationId(doc.customer),
      projectName: doc.projectName || '',
      rowCount: doc.rowCount ?? 0,
    }))
}

export const loadQuotationRun = async (payload: Payload, id: string, user: Actor) => {
  if (!can(user, 'quotes.create')) return null
  try {
    return await payload.findByID({ collection: 'quotation-runs', id, depth: 1, overrideAccess: false, user: user as never })
  } catch {
    return null
  }
}
