import { describe, expect, it } from 'vitest'

import {
  chooseOffer,
  convert,
  type Currency,
  isEffectiveOn,
  missingRates,
  pickTier,
  priceLine,
  type PriceOffer,
  type RateSnapshot,
  rankOffers,
  suggestSubstitutes,
} from './pricing'

const offer = (overrides: Partial<PriceOffer> & { priceItemId: string }): PriceOffer => ({
  priceListId: `list-${overrides.priceItemId}`,
  priceListCode: `LIST-${overrides.priceItemId}`,
  priceListName: `List ${overrides.priceItemId}`,
  kind: 'supplier',
  currency: 'CNY',
  tiers: [
    { minQty: 1, unitPrice: 1 },
    { minQty: 100, unitPrice: 0.9 },
    { minQty: 1000, unitPrice: 0.8 },
  ],
  moq: 100,
  effectiveFrom: null,
  effectiveTo: null,
  listEffectiveFrom: null,
  listEffectiveTo: null,
  leadTimeDays: 7,
  ...overrides,
})

const rates: RateSnapshot = { USD: { id: 'r1', rate: 7.1, effectiveOn: '2026-11-30' }, EUR: { id: 'r2', rate: 7.8, effectiveOn: '2026-11-30' }, HKD: { id: 'r3', rate: 0.9, effectiveOn: '2026-11-30' } }

describe('阶梯价', () => {
  it('取「最低数量不超过用量」的最高一档；档位乱序也能选对', () => {
    const tiers = [
      { minQty: 1000, unitPrice: 0.8 },
      { minQty: 1, unitPrice: 1 },
      { minQty: 100, unitPrice: 0.9 },
    ]
    expect(pickTier(tiers, 1)).toMatchObject({ tierQty: 1, unitPrice: 1, belowMoq: false })
    expect(pickTier(tiers, 99)).toMatchObject({ tierQty: 1, unitPrice: 1 })
    expect(pickTier(tiers, 100)).toMatchObject({ tierQty: 100, unitPrice: 0.9 })
    expect(pickTier(tiers, 9999)).toMatchObject({ tierQty: 1000, unitPrice: 0.8 })
  })

  it('用量低于最小一档时用第一档并标记；没有有效档位时没有价格', () => {
    expect(pickTier([{ minQty: 500, unitPrice: 2 }], 10)).toEqual({ tierQty: 500, unitPrice: 2, belowMoq: true })
    expect(pickTier([], 10)).toBeNull()
    expect(pickTier([{ minQty: Number.NaN, unitPrice: 2 }], 10)).toBeNull()
  })
})

describe('生效期与汇率', () => {
  it('条目自己的生效期优先，没有就看价格表的', () => {
    expect(isEffectiveOn(offer({ priceItemId: 'a', effectiveFrom: '2026-06-01', listEffectiveFrom: '2026-01-01' }), '2026-03-01')).toBe(false)
    expect(isEffectiveOn(offer({ priceItemId: 'a', effectiveFrom: '2026-06-01', listEffectiveFrom: '2026-01-01' }), '2026-06-01')).toBe(true)
    expect(isEffectiveOn(offer({ priceItemId: 'b', listEffectiveFrom: '2026-01-01', listEffectiveTo: '2026-05-31' }), '2026-06-01')).toBe(false)
    expect(isEffectiveOn(offer({ priceItemId: 'c', listEffectiveTo: '2026-05-31' }), '2026-01-01')).toBe(true)
  })

  it('换算：人民币与外币之间、外币与外币之间；缺汇率返回 null', () => {
    expect(convert(71, 'USD', 'CNY', rates)).toBeCloseTo(504.1, 6)
    expect(convert(504.1, 'CNY', 'USD', rates)).toBeCloseTo(71, 6)
    // 78 欧元 = 608.4 人民币 = 85.69 美元
    expect(convert(78, 'EUR', 'USD', rates)).toBeCloseTo(85.69, 2)
    expect(convert(5, 'CNY', 'CNY', {})).toBe(5)
    expect(convert(5, 'JPY', 'CNY', rates)).toBeNull()
    expect(missingRates(['CNY', 'USD', 'JPY'] as Currency[], rates)).toEqual(['JPY'])
  })
})

describe('来源的排序与选择', () => {
  it('按报价币种的单价从低到高；报价日无效的、缺汇率的来源不进来', () => {
    const ranked = rankOffers(
      [
        offer({ priceItemId: 'cheap', tiers: [{ minQty: 1, unitPrice: 9 }] }),
        offer({ priceItemId: 'dear', tiers: [{ minQty: 1, unitPrice: 12 }] }),
        offer({ priceItemId: 'usd', currency: 'USD', tiers: [{ minQty: 1, unitPrice: 1.2 }] }),
        offer({ priceItemId: 'jpy', currency: 'JPY', tiers: [{ minQty: 1, unitPrice: 100 }] }),
        offer({ priceItemId: 'old', listEffectiveTo: '2025-12-31' }),
      ],
      10,
      '2026-11-30',
      'CNY',
      rates,
    )
    expect(ranked.map((entry) => entry.offer.priceItemId)).toEqual(['usd', 'cheap', 'dear'])
    expect(ranked[0].unitPriceQuoted).toBeCloseTo(8.52, 6)
  })

  it('同价时取价格表编码在前的；阶梯按用量选档', () => {
    const ranked = rankOffers(
      [
        offer({ priceItemId: 'b', priceListCode: 'SUP-B', tiers: [{ minQty: 1, unitPrice: 5 }] }),
        offer({ priceItemId: 'a', priceListCode: 'SUP-A', tiers: [{ minQty: 1, unitPrice: 5 }] }),
        offer({ priceItemId: 'tiered', priceListCode: 'SUP-T', tiers: [{ minQty: 1, unitPrice: 6 }, { minQty: 10, unitPrice: 4 }] }),
      ],
      10,
      '2026-11-30',
      'CNY',
      rates,
    )
    expect(ranked.map((entry) => entry.offer.priceListCode)).toEqual(['SUP-T', 'SUP-A', 'SUP-B'])
    expect(ranked[0]).toMatchObject({ tierQty: 10, unitPrice: 4 })
  })

  it('客户价优先（它就是卖价）；没有客户价取最便宜的供应商价；其余的留作对比', () => {
    const customer = offer({ priceItemId: 'cus', kind: 'customer', tiers: [{ minQty: 1, unitPrice: 20 }] })
    const supplier = offer({ priceItemId: 'sup', tiers: [{ minQty: 1, unitPrice: 8 }] })
    const chosen = chooseOffer(rankOffers([supplier, customer], 10, '2026-11-30', 'CNY', rates))
    expect(chosen.status).toBe('customer_priced')
    expect(chosen.chosen?.offer.priceItemId).toBe('cus')
    expect(chosen.others.map((entry) => entry.offer.priceItemId)).toEqual(['sup'])

    const only = chooseOffer(rankOffers([supplier], 10, '2026-11-30', 'CNY', rates))
    expect(only.status).toBe('priced')
    expect(chooseOffer([])).toEqual({ status: 'no_price', chosen: null, others: [] })
  })

  it('一行的卖价：客户价不加价，供应商价按加价率加价；没有来源是缺价', () => {
    const customer = chooseOffer([{ offer: offer({ priceItemId: 'cus', kind: 'customer', tiers: [{ minQty: 1, unitPrice: 20 }] }), tierQty: 1, unitPrice: 20, unitPriceQuoted: 20, belowMoq: false }])
    expect(priceLine(customer, 15)).toMatchObject({ pricingStatus: 'customer_priced', unitCost: 20, unitPrice: 20, priceListCode: 'LIST-cus' })
    const supplier = chooseOffer([{ offer: offer({ priceItemId: 'sup', tiers: [{ minQty: 1, unitPrice: 8 }] }), tierQty: 1, unitPrice: 8, unitPriceQuoted: 8, belowMoq: true }])
    const line = priceLine(supplier, 15)
    expect(line).toMatchObject({ pricingStatus: 'priced', unitCost: 8, unitPrice: 9.2, tierQty: 1 })
    expect(line.flags).toEqual(['below_moq'])
    expect(priceLine(chooseOffer([]), 15)).toMatchObject({ pricingStatus: 'no_price', unitCost: null, unitPrice: null })
  })

  it('降本建议：只列单位成本更低的候选，按可省金额从多到少', () => {
    const suggestions = suggestSubstitutes(10, 100, [
      { materialId: 'a', materialCode: 'A', manufacturerPN: 'A1', unitCost: 9.5 },
      { materialId: 'b', materialCode: 'B', manufacturerPN: 'B1', unitCost: null },
      { materialId: 'c', materialCode: 'C', manufacturerPN: 'C1', unitCost: 12 },
      { materialId: 'd', materialCode: 'D', manufacturerPN: 'D1', unitCost: 8 },
    ])
    expect(suggestions.map((entry) => entry.materialId)).toEqual(['d', 'a'])
    expect(suggestions[0]).toMatchObject({ saving: 200, savingPct: 20 })
    expect(suggestions[1]).toMatchObject({ saving: 50, savingPct: 5 })
    expect(suggestSubstitutes(null, 100, [{ materialId: 'a', materialCode: 'A', manufacturerPN: 'A1', unitCost: 1 }])).toEqual([])
  })
})
