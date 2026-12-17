// 计价里不碰数据库的部分：币种与状态的常量、阶梯档位的选择、生效期、汇率换算、一个物料的多个来源里选哪个。
// 单独成文件是为了能直接写单元用例；读价格表、汇率与 BOM 的部分在 priceBooks.ts 与 source.ts
import { roundUnit } from './money'

export const CURRENCIES = ['CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP'] as const
export type Currency = (typeof CURRENCIES)[number]
// 汇率都以人民币为基准：1 外币 = rate 元人民币。人民币自己不存汇率，恒为 1
export const BASE_CURRENCY: Currency = 'CNY'
export const FOREIGN_CURRENCIES = CURRENCIES.filter((currency) => currency !== BASE_CURRENCY)
export const isCurrency = (value: unknown): value is Currency => typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value)

export const QUOTE_STATUSES = ['draft', 'issued', 'accepted', 'rejected', 'voided'] as const
export type QuoteStatus = (typeof QUOTE_STATUSES)[number]
export const RUN_STATUSES = ['queued', 'running', 'completed', 'failed'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]
export const PRICING_STATUSES = ['priced', 'customer_priced', 'no_price', 'unmatched'] as const
export type PricingStatus = (typeof PRICING_STATUSES)[number]

// 报价单的状态流转：草稿可以发布或作废；已发布的可以接受、拒绝或作废；有了结果之后不再变
export const QUOTE_TRANSITIONS: Record<QuoteStatus, readonly QuoteStatus[]> = {
  draft: ['issued', 'voided'],
  issued: ['accepted', 'rejected', 'voided'],
  accepted: [],
  rejected: [],
  voided: [],
}
export const isFinalStatus = (status: QuoteStatus) => QUOTE_TRANSITIONS[status].length === 0

export const QUOTE_STATUS_DEFAULT: QuoteStatus = 'draft'

// 一条批量报价最多处理多少份 BOM（再多分几次）
export const BATCH_LIMIT = 200
// 一份报价单里最多给多少行去算替代料的降本空间（每行要多查几个物料的价格）
export const SUBSTITUTE_LIMIT = 400

export type PriceTier = { minQty: number; unitPrice: number }

// 一个来源：某张价格表里对某个物料（或某个制造商 PN）的报价。日期都是 YYYY-MM-DD
export type PriceOffer = {
  priceItemId: string
  priceListId: string
  priceListCode: string
  priceListName: string
  kind: 'supplier' | 'customer'
  currency: Currency
  tiers: PriceTier[]
  moq: number | null
  // 条目自己的生效期，没有就跟着价格表的
  effectiveFrom: string | null
  effectiveTo: string | null
  // 价格表的生效期（条目没有自己的日期时用）
  listEffectiveFrom: string | null
  listEffectiveTo: string | null
  leadTimeDays: number | null
}

export type RateSnapshot = Partial<Record<Exclude<Currency, 'CNY'>, { id: string; rate: number; effectiveOn: string }>>

export type TierPick = { tierQty: number; unitPrice: number; belowMoq: boolean }

// 阶梯价：取「最低数量不超过用量」的档位里最低数量最大的那一档；一档都不满足时用第一档，并标记用量低于该档
export const pickTier = (tiers: PriceTier[], qty: number): TierPick | null => {
  const sorted = tiers.filter((tier) => Number.isFinite(tier.minQty) && Number.isFinite(tier.unitPrice) && tier.minQty >= 0).sort((a, b) => a.minQty - b.minQty)
  if (sorted.length === 0) return null
  const applicable = sorted.filter((tier) => tier.minQty <= qty)
  const tier = applicable[applicable.length - 1] ?? sorted[0]
  return { tierQty: tier.minQty, unitPrice: tier.unitPrice, belowMoq: qty < tier.minQty }
}

const within = (date: string, from: string | null, to: string | null) => (!from || from <= date) && (!to || to >= date)

// 报价日这一天这条价格是否有效：条目自己的生效期优先，没有就看价格表的
export const isEffectiveOn = (offer: PriceOffer, date: string) =>
  within(date, offer.effectiveFrom ?? offer.listEffectiveFrom, offer.effectiveTo ?? offer.listEffectiveTo)

// 把一个币种的金额换算成另一个币种。汇率表里缺任一个币种时返回 null
export const convert = (amount: number, from: Currency, to: Currency, rates: RateSnapshot): number | null => {
  if (from === to) return amount
  const fromRate = from === BASE_CURRENCY ? 1 : rates[from]?.rate
  const toRate = to === BASE_CURRENCY ? 1 : rates[to]?.rate
  if (!fromRate || !toRate) return null
  return (amount * fromRate) / toRate
}

export const missingRates = (currencies: Iterable<Currency>, rates: RateSnapshot) =>
  [...new Set([...currencies].filter((currency) => currency !== BASE_CURRENCY && !rates[currency]?.rate))]

export type RankedOffer = {
  offer: PriceOffer
  tierQty: number
  unitPrice: number
  // 换算成报价币种之后的单价
  unitPriceQuoted: number
  belowMoq: boolean
}

// 报价日有效、能换算的来源，按报价币种的单价从低到高；同价取价格表编码在前的
export const rankOffers = (offers: PriceOffer[], qty: number, quoteDate: string, quoteCurrency: Currency, rates: RateSnapshot): RankedOffer[] => {
  const ranked: RankedOffer[] = []
  for (const offer of offers) {
    if (!isEffectiveOn(offer, quoteDate)) continue
    const pick = pickTier(offer.tiers, qty)
    if (!pick) continue
    const converted = convert(pick.unitPrice, offer.currency, quoteCurrency, rates)
    if (converted === null) continue
    ranked.push({ offer, tierQty: pick.tierQty, unitPrice: pick.unitPrice, unitPriceQuoted: converted, belowMoq: pick.belowMoq })
  }
  return ranked.sort((a, b) => a.unitPriceQuoted - b.unitPriceQuoted || a.offer.priceListCode.localeCompare(b.offer.priceListCode))
}

export type ChosenPrice =
  | { status: 'customer_priced' | 'priced'; chosen: RankedOffer; others: RankedOffer[] }
  | { status: 'no_price'; chosen: null; others: [] }

// 客户价优先：它是协议卖价，直接按它卖、不加价。没有客户价时在供应商价里取最低的。其余的来源留作对比
export const chooseOffer = (ranked: RankedOffer[]): ChosenPrice => {
  const customer = ranked.filter((entry) => entry.offer.kind === 'customer')
  const suppliers = ranked.filter((entry) => entry.offer.kind === 'supplier')
  if (customer.length > 0) return { status: 'customer_priced', chosen: customer[0], others: [...customer.slice(1), ...suppliers] }
  if (suppliers.length > 0) return { status: 'priced', chosen: suppliers[0], others: suppliers.slice(1) }
  return { status: 'no_price', chosen: null, others: [] }
}

export type PriceLine = {
  pricingStatus: PricingStatus
  priceItemId: string | null
  priceListId: string | null
  priceListCode: string
  sourceCurrency: Currency | null
  sourceUnitPrice: number | null
  tierQty: number | null
  unitCost: number | null
  unitPrice: number | null
  flags: string[]
  alternatives: Array<{ priceListCode: string; priceListName: string; kind: 'supplier' | 'customer'; sourceCurrency: Currency; sourceUnitPrice: number; unitPriceQuoted: number; tierQty: number }>
}

export const emptyPriceLine = (status: PricingStatus = 'no_price'): PriceLine => ({
  pricingStatus: status,
  priceItemId: null,
  priceListId: null,
  priceListCode: '',
  sourceCurrency: null,
  sourceUnitPrice: null,
  tierQty: null,
  unitCost: null,
  unitPrice: null,
  flags: [],
  alternatives: [],
})

// 一行明细的计价结果：成本按选中的来源算，卖价 = 成本 ×（1 + 加价率）；有客户价时客户价就是卖价
export const priceLine = (chosen: ChosenPrice, markupPct: number): PriceLine => {
  if (!chosen.chosen) return emptyPriceLine('no_price')
  const { offer } = chosen.chosen
  const unitCost = roundUnit(chosen.chosen.unitPriceQuoted)
  const unitPrice = offer.kind === 'customer' ? unitCost : roundUnit(unitCost * (1 + markupPct / 100))
  return {
    pricingStatus: chosen.status,
    priceItemId: offer.priceItemId,
    priceListId: offer.priceListId,
    priceListCode: offer.priceListCode,
    sourceCurrency: offer.currency,
    sourceUnitPrice: chosen.chosen.unitPrice,
    tierQty: chosen.chosen.tierQty,
    unitCost,
    unitPrice,
    flags: chosen.chosen.belowMoq ? ['below_moq'] : [],
    alternatives: chosen.others.slice(0, 5).map((entry) => ({
      priceListCode: entry.offer.priceListCode,
      priceListName: entry.offer.priceListName,
      kind: entry.offer.kind,
      sourceCurrency: entry.offer.currency,
      sourceUnitPrice: entry.unitPrice,
      unitPriceQuoted: roundUnit(entry.unitPriceQuoted),
      tierQty: entry.tierQty,
    })),
  }
}

// 换用别的候选物料能省多少：只看同样有价、折算后单位成本更低的候选，按用量算出差额
export type SubstituteSuggestion = { materialId: string; materialCode: string; manufacturerPN: string; unitCost: number; saving: number; savingPct: number }

export const suggestSubstitutes = (
  currentUnitCost: number | null,
  qty: number,
  candidates: Array<{ materialId: string; materialCode: string; manufacturerPN: string; unitCost: number | null }>,
): SubstituteSuggestion[] => {
  if (currentUnitCost === null || qty <= 0) return []
  return candidates
    .map((candidate) => ({ ...candidate, saving: (currentUnitCost - (candidate.unitCost ?? Infinity)) * qty }))
    .filter((candidate) => Number.isFinite(candidate.saving) && candidate.saving > 0)
    .map((candidate) => ({
      materialId: candidate.materialId,
      materialCode: candidate.materialCode,
      manufacturerPN: candidate.manufacturerPN,
      unitCost: candidate.unitCost as number,
      saving: roundUnit(candidate.saving),
      savingPct: roundUnit(((currentUnitCost - (candidate.unitCost as number)) / currentUnitCost) * 100),
    }))
    .sort((a, b) => b.saving - a.saving)
}
