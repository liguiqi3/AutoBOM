// 计价记录（清单第 163 节）：报价单每算一次（生成、重新计价）留一份明细与合计的快照，只追加，不修改、不删除。
// 这里只管「从报价单的字段里取出一份快照」「写下一条记录」「把记录读回成快照」；什么时候写在 quotations.ts，
// 读出两次来对比在 compare.ts，怎么比在 versionDiff.ts
import type { Payload, PayloadRequest } from 'payload'

import type { QuotationRevision } from '@/payload-types'

import { dayOf } from './dates'
import type { RevisionItem, RevisionSnapshot, RevisionTotals } from './versionDiff'

export type RevisionOrigin = 'create' | 'reprice' | 'baseline'

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value))
const numberOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const nullableNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : [])
const relationOf = (value: unknown): string | null => {
  if (!value) return null
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const recordOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
// json 字段的值只收对象、数组与基本类型：不是对象的一份记成空值
const jsonOf = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

const itemOf = (value: unknown): RevisionItem => {
  const item = recordOf(value)
  return {
    lineNo: numberOf(item.lineNo),
    bomRow: relationOf(item.bomRow) ?? '',
    refdes: text(item.refdes),
    description: text(item.description),
    customerPartNumber: text(item.customerPartNumber),
    material: relationOf(item.material),
    materialCode: text(item.materialCode),
    manufacturerPN: text(item.manufacturerPN),
    manufacturer: text(item.manufacturer),
    category: text(item.category),
    // 每一份顶层 BOM 用到几个（多级 BOM）：第一层就是这一行自己的数量；加上累计数量之前的快照里只有自己的数量
    qty: numberOf(item.totalQty ?? item.qty),
    level: item.level === null || item.level === undefined ? 1 : numberOf(item.level),
    parentLine: nullableNumber(item.parentLine),
    subBom: relationOf(item.subBom),
    pricingStatus: text(item.pricingStatus),
    priceListCode: text(item.priceListCode),
    priceListName: text(item.priceListName),
    sourceCurrency: item.sourceCurrency === null || item.sourceCurrency === undefined || item.sourceCurrency === '' ? null : text(item.sourceCurrency),
    sourceUnitPrice: nullableNumber(item.sourceUnitPrice),
    tierQty: nullableNumber(item.tierQty),
    unitCost: nullableNumber(item.unitCost),
    unitPrice: nullableNumber(item.unitPrice),
    costExtended: nullableNumber(item.costExtended),
    extendedPrice: nullableNumber(item.extendedPrice),
    // 加工费与可制造性调整（清单第 197 节）：加上这几列之前的快照里没有，对比时按「没有」处理
    processingFeeExtended: nullableNumber(item.processingFeeExtended),
    dfmExtended: nullableNumber(item.dfmExtended),
    flags: stringsOf(item.flags),
  }
}

// 从报价单的字段里取一份快照。doc 可以是刚算出来、准备写进报价单的字段，也可以是从库里读出来的报价单：
// 两边的字段名相同。items 里只留对比与导出用得到的列，不带降本建议与其它来源
export const snapshotOf = (doc: Record<string, unknown>, head: { revisionNo: number; origin: RevisionOrigin; pricedAt: string }): RevisionSnapshot => ({
  ...head,
  rateDate: dayOf(doc.rateDate) ?? '',
  currency: text(doc.currency),
  markupPct: numberOf(doc.markupPct),
  taxRatePct: numberOf(doc.taxRatePct),
  items: (Array.isArray(doc.items) ? doc.items : []).map(itemOf),
  totals: {
    materialCost: numberOf(doc.materialCost),
    subtotal: numberOf(doc.subtotal),
    taxAmount: numberOf(doc.taxAmount),
    total: numberOf(doc.totalAmount),
    itemCount: numberOf(doc.itemCount),
    noPriceCount: numberOf(doc.noPriceCount),
    unmatchedCount: numberOf(doc.unmatchedCount),
    // 加工费与可制造性调整（清单第 197 节）：加上之前的快照里没有，读回来是 0
    processingFeeTotal: numberOf(doc.processingFeeTotal),
    dfmAdjustmentTotal: numberOf(doc.dfmAdjustmentTotal),
  },
})

// 写进计价记录的字段（合计另存一份合计对象，读回时用）
const recordFields = (snapshot: RevisionSnapshot) => ({
  pricedAt: snapshot.pricedAt,
  rateDate: snapshot.rateDate || null,
  // 币种在集合里是枚举：快照里存的是码值，这里按枚举的类型交出去
  currency: snapshot.currency as QuotationRevision['currency'],
  markupPct: snapshot.markupPct,
  taxRatePct: snapshot.taxRatePct,
  totalAmount: snapshot.totals.total,
  totals: snapshot.totals satisfies RevisionTotals,
  items: snapshot.items,
})

const latestOf = async (payload: Payload, quotationId: string, req?: PayloadRequest) =>
  payload.find({ collection: 'quotation-revisions', where: { quotation: { equals: quotationId } }, sort: '-revisionNo', limit: 1, depth: 0, overrideAccess: true, ...(req ? { req } : {}) })

// 这份报价单最近的一条计价记录；一条都没有时是空值
export const latestQuotationRevision = async (payload: Payload, quotationId: string, req?: PayloadRequest) => {
  const found = await latestOf(payload, quotationId, req)
  return found.docs[0] ?? null
}

// 记下一次计价。第几次 = 这份报价单已有记录里最大的一次加一；重新计价时调用方握着锁、在同一个事务里写，
// 两次同时到达的重新计价排成队，不会记出两个同样的「第几次」
export const recordRevision = async (
  payload: Payload,
  input: { quotationId: string; customerId: string; origin: RevisionOrigin; snapshot: RevisionSnapshot; pricedBy: string; exchangeRates?: unknown },
  options: { req?: PayloadRequest } = {},
) => {
  const latest = await latestQuotationRevision(payload, input.quotationId, options.req)
  return payload.create({
    collection: 'quotation-revisions',
    data: {
      quotation: input.quotationId,
      customer: input.customerId,
      revisionNo: numberOf(latest?.revisionNo) + 1,
      origin: input.origin,
      pricedBy: input.pricedBy || null,
      exchangeRates: jsonOf(input.exchangeRates),
      ...recordFields(input.snapshot),
    },
    overrideAccess: true,
    ...(options.req ? { req: options.req } : {}),
  })
}

// 把一条计价记录读回成快照（对比与导出用）。读回来的日期是 ISO 串，取前十位
export const snapshotOfRevision = (doc: Record<string, unknown>): RevisionSnapshot => {
  const stored = recordOf(doc.totals)
  return {
    revisionNo: numberOf(doc.revisionNo),
    origin: text(doc.origin),
    pricedAt: text(doc.pricedAt),
    rateDate: dayOf(doc.rateDate) ?? '',
    currency: text(doc.currency),
    markupPct: numberOf(doc.markupPct),
    taxRatePct: numberOf(doc.taxRatePct),
    items: (Array.isArray(doc.items) ? doc.items : []).map(itemOf),
    totals: {
      materialCost: numberOf(stored.materialCost),
      subtotal: numberOf(stored.subtotal),
      taxAmount: numberOf(stored.taxAmount),
      total: numberOf(stored.total),
      itemCount: numberOf(stored.itemCount),
      noPriceCount: numberOf(stored.noPriceCount),
      unmatchedCount: numberOf(stored.unmatchedCount),
      processingFeeTotal: numberOf(stored.processingFeeTotal),
      dfmAdjustmentTotal: numberOf(stored.dfmAdjustmentTotal),
    },
  }
}
