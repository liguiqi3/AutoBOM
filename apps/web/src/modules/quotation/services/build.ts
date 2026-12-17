// 把一份 BOM 的来源行算成报价明细与汇总（不碰数据库）。来源行来自 source.ts，价格与汇率来自 priceBooks.ts，
// 每一行怎么选价、卖价怎么来在 pricing.ts 的 priceLine。
// 多级 BOM（清单第 164 节）：行上引用了子 BOM 的，把子 BOM 的行接着算下去，成本逐层滚上来；单层 BOM 的结果与以前相同
import { PublicError } from '@/lib/utils/errors'

import { percentage, roundAmount, roundUnit } from './money'
import { chooseOffer, emptyPriceLine, type Currency, type PriceOffer, type PriceLine, priceLine, type RateSnapshot, rankOffers, suggestSubstitutes } from './pricing'
import type { QuotationSource, SourceLine } from './source'

// 客户的商务条款；没有条款的客户用这一份
export type QuoteProfile = {
  currency: Currency
  markupPct: number
  taxRatePct: number
  validityDays: number
  incoterm: string
  paymentTerms: string
  // 协议价格表：只有它的客户价对这个客户有效
  priceListId: string | null
}
export const DEFAULT_PROFILE: QuoteProfile = { currency: 'CNY', markupPct: 15, taxRatePct: 13, validityDays: 30, incoterm: '', paymentTerms: '', priceListId: null }

export type BuiltItem = PriceLine & {
  // 明细里的序号：先父后子，整份明细里不重复
  lineNo: number
  // 第几层：1 是报价的那一份 BOM 自己的行，2 是它引用的子 BOM 的行……
  level: number
  // 父行的序号（这一行所在的子 BOM 是被哪一行引用的）；第一层没有
  parentLine: number | null
  bomRow: string
  refdes: string
  description: string
  customerPartNumber: string
  material: string | null
  materialCode: string
  manufacturerPN: string
  manufacturer: string
  category: string
  // 这一行自己的数量（上一层的每用到一个，用几个）
  qty: number
  // 每一份顶层 BOM 一共用到几个：这一行的数量乘上它上面每一层的数量。选档位、算行成本与行金额都用它；第一层与 qty 相同
  totalQty: number
  // 这一行引用的子 BOM：成本是从它的行滚上来的，这一行自己的物料不单独取价
  subBom: string | null
  priceListName: string
  costExtended: number | null
  extendedPrice: number | null
  substitutes: Array<{ materialId: string; materialCode: string; manufacturerPN: string; unitCost: number; saving: number; savingPct: number }>
}

export type BuiltSummary = {
  materialCost: number
  subtotal: number
  taxAmount: number
  total: number
  marginPct: number
  // 采购成本按原币种（供应商报价时用的币种）
  costByCurrency: Array<{ currency: string; cost: number }>
  costByCategory: Array<{ category: string; cost: number; pct: number }>
  costBySupplier: Array<{ priceListCode: string; priceListName: string; cost: number; pct: number }>
  // 按层级的成本（多级 BOM）：每一层里不是子装配的行有几行、成本合计与占比；各层加起来就是材料成本
  costByLevel: Array<{ level: number; itemCount: number; cost: number; pct: number }>
  // 展开之后一共几层（单层 BOM 是 1）、引用了几份不同的子 BOM
  levelCount: number
  subBomCount: number
  // 明细的行数（各层都算）
  itemCount: number
  // 下面四个只数第一层的行：子 BOM 里的行缺价时，引用它的那一行就是缺价
  pricedCount: number
  customerPricedCount: number
  noPriceCount: number
  unmatchedCount: number
  // 各层里还没有结论的行、不进报价的行、用量低于档位的行
  openRows: number
  excludedCount: number
  belowMoqCount: number
  potentialSavings: number
  substitutesCount: number
}

export type BuiltQuotation = { items: BuiltItem[]; summary: BuiltSummary }

// 报价算不出来的原因（缺汇率、子 BOM 还没有完成匹配）是写给调用方看的：缺什么、去哪里补，经路由按 422 回（原先没有状态码，按 500 回）
export class PricingError extends PublicError {
  constructor(message: string) {
    super(message, 422)
    this.name = 'PricingError'
  }
}

export type OfferBooks = { byMaterial: Map<string, PriceOffer[]>; byManufacturerPN: Map<string, PriceOffer[]> }

// 一个物料能用的来源：按物料 ID 与按制造商 PN 查到的并集（去重）。客户价只认协议价格表里的
const offersFor = (books: OfferBooks, materialId: string, manufacturerPN: string, profile: QuoteProfile): PriceOffer[] => {
  const seen = new Set<string>()
  const offers: PriceOffer[] = []
  const candidates = [...(books.byMaterial.get(materialId) || []), ...(manufacturerPN ? books.byManufacturerPN.get(manufacturerPN.trim().toUpperCase()) || [] : [])]
  for (const offer of candidates) {
    if (seen.has(offer.priceItemId)) continue
    seen.add(offer.priceItemId)
    if (offer.kind === 'customer' && offer.priceListId !== profile.priceListId) continue
    offers.push(offer)
  }
  return offers
}

// 报价要用到的全部来源行：报价的那一份 BOM 的行，加上每一份子 BOM 的行（多级 BOM）
export const allSourceLinesOf = (sources: { root: QuotationSource; subs: Map<string, QuotationSource> }): SourceLine[] => [
  ...sources.root.lines,
  ...[...sources.subs.values()].flatMap((source) => source.lines),
]

// 报价要用到的币种：报价币种，加上会用到的价格表的币种（替代料的也要算）。缺汇率时在建单之前就报出来
export const currenciesNeeded = (lines: SourceLine[], books: OfferBooks, profile: QuoteProfile): Currency[] => {
  const currencies = new Set<Currency>([profile.currency])
  for (const line of lines) {
    if (line.excluded || !line.materialId) continue
    for (const offer of offersFor(books, line.materialId, line.materialManufacturerPN, profile)) currencies.add(offer.currency)
    for (const substitute of line.substitutes) {
      for (const offer of books.byMaterial.get(substitute.materialId) || []) if (offer.kind === 'supplier') currencies.add(offer.currency)
    }
  }
  return [...currencies]
}

export const assertRates = (currencies: Currency[], rates: RateSnapshot, quoteDate: string) => {
  const missing = currencies.filter((currency) => currency !== 'CNY' && !rates[currency]?.rate)
  if (missing.length > 0) throw new PricingError(`缺少汇率：${missing.join('、')}（${quoteDate} 当天或之前没有记录），请先在后台录入汇率。`)
}

// 一个候选物料最便宜的供应商成本（报价币种），给降本建议用
const cheapestSupplierCost = (books: OfferBooks, materialId: string, manufacturerPN: string, qty: number, quoteDate: string, currency: Currency, rates: RateSnapshot) => {
  const offers = offersFor(books, materialId, manufacturerPN, { ...DEFAULT_PROFILE, currency }).filter((offer) => offer.kind === 'supplier')
  return rankOffers(offers, qty, quoteDate, currency, rates)[0]?.unitPriceQuoted ?? null
}

// 子装配这一行：成本是它展开出来的各行成本之和（各行都是保留两位小数的数，加起来分毫不差），
// 单位成本、单价与行金额照别的行的算法从它推出来，加价只在这一行上算一次。
// 有一行没有成本（缺价、未匹配），或者子 BOM 里没有进报价的行，这一行就还是缺价
const rollUp = (node: BuiltItem, children: BuiltItem[], totalQty: number, markupPct: number): BuiltItem => {
  if (children.length === 0 || !children.every((child) => child.costExtended !== null) || totalQty <= 0) return node
  const costExtended = roundAmount(children.reduce((sum, child) => sum + (child.costExtended ?? 0), 0))
  const unitCost = roundUnit(costExtended / totalQty)
  const unitPrice = roundUnit(unitCost * (1 + markupPct / 100))
  return Object.assign(node, { pricingStatus: 'priced', unitCost, unitPrice, costExtended, extendedPrice: roundAmount(unitPrice * totalQty) })
}

export const buildQuotation = (input: {
  lines: SourceLine[]
  // lines 所属的 BOM 引用到的子 BOM（多级 BOM）；不给就是单层
  subs?: Map<string, QuotationSource>
  books: OfferBooks
  rates: RateSnapshot
  profile: QuoteProfile
  quoteDate: string
}): BuiltQuotation => {
  const { lines, books, rates, profile, quoteDate } = input
  const subs = input.subs ?? new Map<string, QuotationSource>()
  const items: BuiltItem[] = []
  let excludedCount = 0

  // 把一份 BOM 的行算成明细。multiplier 是它上面每一层数量的乘积（第一层是 1）。
  // 返回这一份 BOM 的行：引用了子 BOM 的行先占一个序号（先父后子），子行算完之后再把成本滚上来
  const walk = (sourceLines: SourceLine[], multiplier: number, level: number, parent: BuiltItem | null): BuiltItem[] => {
    const built: BuiltItem[] = []
    for (const line of sourceLines) {
      if (line.excluded) {
        excludedCount += 1
        continue
      }
      const totalQty = multiplier * line.qty
      const lineNo = items.length + 1
      const identity = {
        lineNo,
        level,
        parentLine: parent?.lineNo ?? null,
        bomRow: line.rowId,
        refdes: line.refdes,
        description: line.description,
        customerPartNumber: line.customerPartNumber,
        material: line.materialId,
        materialCode: line.materialCode,
        manufacturerPN: line.materialManufacturerPN || line.manufacturerPN,
        manufacturer: line.manufacturer,
        category: line.category,
        qty: line.qty,
        totalQty,
        subBom: line.subBomId,
      }

      if (line.subBomId) {
        const node: BuiltItem = { ...identity, ...emptyPriceLine('no_price'), priceListName: '', costExtended: null, extendedPrice: null, substitutes: [] }
        items.push(node)
        const subSource = subs.get(line.subBomId)
        built.push(rollUp(node, subSource ? walk(subSource.lines, totalQty, level + 1, node) : [], totalQty, profile.markupPct))
        continue
      }

      if (!line.materialId) {
        const item: BuiltItem = { ...identity, ...emptyPriceLine('unmatched'), priceListName: '', costExtended: null, extendedPrice: null, substitutes: [] }
        items.push(item)
        built.push(item)
        continue
      }

      const ranked = rankOffers(offersFor(books, line.materialId, line.materialManufacturerPN, profile), totalQty, quoteDate, profile.currency, rates)
      const chosen = chooseOffer(ranked)
      const price = priceLine(chosen, profile.markupPct)
      const chosenOffer = chosen.chosen?.offer
      const substitutes =
        price.unitCost === null
          ? []
          : suggestSubstitutes(
              price.unitCost,
              totalQty,
              line.substitutes.map((substitute) => ({
                materialId: substitute.materialId,
                materialCode: substitute.materialCode,
                manufacturerPN: substitute.materialManufacturerPN,
                unitCost: cheapestSupplierCost(books, substitute.materialId, substitute.materialManufacturerPN, totalQty, quoteDate, profile.currency, rates),
              })),
            )

      const item: BuiltItem = {
        ...identity,
        ...price,
        pricingStatus: price.pricingStatus,
        priceListName: chosenOffer?.priceListName ?? '',
        priceListId: price.priceListId,
        priceItemId: price.priceItemId,
        costExtended: price.unitCost === null ? null : roundAmount(price.unitCost * totalQty),
        extendedPrice: price.unitPrice === null ? null : roundAmount(price.unitPrice * totalQty),
        substitutes,
      }
      items.push(item)
      built.push(item)
    }
    return built
  }
  walk(lines, 1, 1, null)

  // 子装配那一行的成本、金额是它展开出来的各行之和：各种合计只数最外层（第一层）的行与不是子装配的行，才不会重复算
  const top = items.filter((item) => item.level === 1)
  const leaves = items.filter((item) => item.subBom === null)
  const priced = leaves.filter((item) => item.pricingStatus === 'priced' || item.pricingStatus === 'customer_priced')
  const withCost = leaves.filter((item) => item.costExtended !== null)
  const materialCost = roundAmount(withCost.reduce((total, item) => total + (item.costExtended ?? 0), 0))
  const subtotal = roundAmount(top.reduce((total, item) => total + (item.extendedPrice ?? 0), 0))
  const taxAmount = roundAmount((subtotal * profile.taxRatePct) / 100)
  const total = roundAmount(subtotal + taxAmount)

  // 按某个键汇总供应商价的成本；只统计有供应商价的行（客户价的行没有采购成本可比）
  const groupCost = <T extends { cost: number; pct: number }>(keyOf: (item: BuiltItem) => string, extraOf: (key: string) => Omit<T, 'cost' | 'pct'>): T[] => {
    const totals = new Map<string, number>()
    for (const item of priced) {
      const key = keyOf(item)
      totals.set(key, roundAmount((totals.get(key) ?? 0) + (item.costExtended ?? 0)))
    }
    const sum = roundAmount([...totals.values()].reduce((total_, value) => total_ + value, 0))
    return [...totals.entries()].map(([key, cost]) => ({ ...extraOf(key), cost, pct: percentage(cost, sum) }) as T).sort((a, b) => b.cost - a.cost)
  }
  const listNames = new Map<string, string>()
  for (const offers of books.byMaterial.values()) for (const offer of offers) listNames.set(offer.priceListCode, offer.priceListName)

  const currencyTotals = new Map<string, number>()
  for (const item of withCost) {
    const currency = item.sourceCurrency || ''
    const original = roundAmount((item.sourceUnitPrice ?? 0) * item.totalQty)
    currencyTotals.set(currency, roundAmount((currencyTotals.get(currency) ?? 0) + original))
  }

  const levelTotals = new Map<number, { itemCount: number; cost: number }>()
  for (const item of leaves) {
    const entry = levelTotals.get(item.level) ?? { itemCount: 0, cost: 0 }
    entry.itemCount += 1
    entry.cost = roundAmount(entry.cost + (item.costExtended ?? 0))
    levelTotals.set(item.level, entry)
  }
  const allLines = [...lines, ...[...subs.values()].flatMap((source) => source.lines)]

  return {
    items,
    summary: {
      materialCost,
      subtotal,
      taxAmount,
      total,
      marginPct: percentage(subtotal - materialCost, subtotal),
      costByCurrency: [...currencyTotals.entries()].map(([currency, cost]) => ({ currency, cost })).sort((a, b) => b.cost - a.cost),
      costByCategory: groupCost((item) => item.category || '未分类', (category) => ({ category })),
      costBySupplier: groupCost((item) => item.priceListCode, (priceListCode) => ({ priceListCode, priceListName: listNames.get(priceListCode) ?? priceListCode })),
      costByLevel: [...levelTotals.entries()].sort((a, b) => a[0] - b[0]).map(([level, entry]) => ({ level, ...entry, pct: percentage(entry.cost, materialCost) })),
      levelCount: items.reduce((deepest, item) => Math.max(deepest, item.level), 1),
      subBomCount: items.some((item) => item.subBom !== null) ? new Set(items.map((item) => item.subBom).filter(Boolean)).size : 0,
      itemCount: items.length,
      pricedCount: top.filter((item) => item.pricingStatus === 'priced').length,
      customerPricedCount: top.filter((item) => item.pricingStatus === 'customer_priced').length,
      noPriceCount: top.filter((item) => item.pricingStatus === 'no_price').length,
      unmatchedCount: top.filter((item) => item.pricingStatus === 'unmatched').length,
      openRows: allLines.filter((line) => line.open).length,
      excludedCount,
      belowMoqCount: items.filter((item) => item.flags.includes('below_moq')).length,
      potentialSavings: roundAmount(items.reduce((total_, item) => total_ + (item.substitutes[0]?.saving ?? 0), 0)),
      substitutesCount: items.filter((item) => item.substitutes.length > 0).length,
    },
  }
}
