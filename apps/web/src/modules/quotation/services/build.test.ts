import { describe, expect, it, vi } from 'vitest'

import { handleRouteError } from '@/lib/utils/http'

import { assertRates, buildQuotation, currenciesNeeded, DEFAULT_PROFILE, type OfferBooks, PricingError } from './build'
import type { PriceOffer, RateSnapshot } from './pricing'
import type { QuotationSource, SourceLine } from './source'

// 缺汇率的原因经路由统一出口看怎么回：读不到语言 cookie 时按中文回
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))

const offer = (id: string, overrides: Partial<PriceOffer> = {}): PriceOffer => ({
  priceItemId: `item-${id}`,
  priceListId: `list-${id}`,
  priceListCode: `LIST-${id}`,
  priceListName: `List ${id}`,
  kind: 'supplier',
  currency: 'CNY',
  tiers: [
    { minQty: 1, unitPrice: 10 },
    { minQty: 100, unitPrice: 8 },
    { minQty: 1000, unitPrice: 6 },
  ],
  moq: 100,
  effectiveFrom: null,
  effectiveTo: null,
  listEffectiveFrom: null,
  listEffectiveTo: null,
  leadTimeDays: 7,
  ...overrides,
})

const line = (index: number, overrides: Partial<SourceLine> = {}): SourceLine => ({
  rowId: `row-${index}`,
  rowNo: index,
  refdes: `R${index}`,
  description: '贴片电阻 10kΩ 1% 0603',
  customerPartNumber: `CUST-${index}`,
  manufacturerPN: 'RC0603FR-0710KL',
  qty: 10,
  layer: 'Top',
  rowStatus: 'confirmed',
  excluded: false,
  open: false,
  materialId: `mat-${index}`,
  materialCode: `MAT-${index}`,
  materialManufacturerPN: `RC0603FR-0710KL-${index}`,
  manufacturer: 'Yageo',
  category: '贴片电阻',
  substitutes: [],
  subBomId: null,
  ...overrides,
})

// 一份子 BOM 的来源（多级 BOM 的用例用）
const subBom = (id: string, lines: SourceLine[]): QuotationSource => ({
  bomFile: { id, versionLabel: id.toUpperCase(), customerId: 'customer-1', projectName: '', parseStatus: 'completed' },
  lines,
  openRows: lines.filter((entry) => entry.open).length,
  latestRunId: null,
})

const rates: RateSnapshot = { USD: { id: 'u', rate: 7, effectiveOn: '2026-11-30' } }
const books = (byMaterial: Record<string, PriceOffer[]>): OfferBooks => ({ byMaterial: new Map(Object.entries(byMaterial)), byManufacturerPN: new Map() })

describe('报价明细的汇总', () => {
  it('每一行按用量选档、加价率算卖价；合计是各行之和再加税', () => {
    const built = buildQuotation({
      lines: [line(1), line(2, { qty: 500 }), line(3, { qty: 1 })],
      books: books({ 'mat-1': [offer('a')], 'mat-2': [offer('a')], 'mat-3': [offer('b', { kind: 'customer', tiers: [{ minQty: 1, unitPrice: 9 }] })] }),
      rates,
      // 第三行的客户价来自客户协议价（协议价格表是 list-b），客户价不加价
      profile: { ...DEFAULT_PROFILE, priceListId: 'list-b', markupPct: 25, taxRatePct: 13 },
      quoteDate: '2026-11-30',
    })
    expect(built.items.map((item) => item.pricingStatus)).toEqual(['priced', 'priced', 'customer_priced'])
    // 10 个：第一档 10 元，加价 25% 卖 12.5
    expect(built.items[0]).toMatchObject({ tierQty: 1, unitCost: 10, unitPrice: 12.5, costExtended: 100, extendedPrice: 125 })
    // 500 个：第二档 8 元，卖 10
    expect(built.items[1]).toMatchObject({ tierQty: 100, unitCost: 8, unitPrice: 10, costExtended: 4000, extendedPrice: 5000 })
    // 客户价不加价
    expect(built.items[2]).toMatchObject({ unitCost: 9, unitPrice: 9, pricingStatus: 'customer_priced' })
    // 合计：材料成本 4109、税前售价 5134、税额 13%、毛利率 =（税前售价 − 材料成本）/ 税前售价 = 1025 / 5134
    expect(built.summary).toMatchObject({ materialCost: 4109, subtotal: 5134, taxAmount: 667.42, total: 5801.42, marginPct: 19.96, itemCount: 3, pricedCount: 2, customerPricedCount: 1 })
  })

  it('没有物料的行记成未匹配、没有价格的行记成缺价；驳回 / 忽略的行不进报价；待确认的行按当前候选先算出来、计在 openRows', () => {
    const built = buildQuotation({
      lines: [line(1), line(2, { materialId: null }), line(3), line(4, { excluded: true, rowStatus: 'ignored' }), line(5, { open: true, rowStatus: 'matched' })],
      books: books({ 'mat-1': [offer('a')], 'mat-5': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    // 第四行（忽略）不在明细里；第五行（待确认）在——发布时由 openRows 拦下
    expect(built.items.map((item) => [item.bomRow, item.pricingStatus])).toEqual([
      ['row-1', 'priced'],
      ['row-2', 'unmatched'],
      ['row-3', 'no_price'],
      ['row-5', 'priced'],
    ])
    expect(built.summary).toMatchObject({ unmatchedCount: 1, noPriceCount: 1, excludedCount: 1, openRows: 1, itemCount: 4 })
    // 没有成本的行不进合计：第一行 100 + 第五行 100
    expect(built.summary.materialCost).toBe(200)
  })

  it('客户价只认协议价格表里的；别的客户的协议价不参与', () => {
    const built = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('mine', { kind: 'customer', priceListId: 'agreed' }), offer('other', { kind: 'customer', priceListId: 'someone-else', tiers: [{ minQty: 1, unitPrice: 1 }] })] }),
      rates,
      profile: { ...DEFAULT_PROFILE, priceListId: 'agreed' },
      quoteDate: '2026-11-30',
    })
    expect(built.items[0]).toMatchObject({ pricingStatus: 'customer_priced', priceListCode: 'LIST-mine', unitPrice: 10 })
    // 没有协议价格表的客户：两张客户价都不算，没有供应商价就是缺价
    const none = buildQuotation({ lines: [line(1)], books: books({ 'mat-1': [offer('mine', { kind: 'customer' })] }), rates, profile: DEFAULT_PROFILE, quoteDate: '2026-11-30' })
    expect(none.items[0].pricingStatus).toBe('no_price')
  })

  it('换用更便宜的候选物料能省多少：按用量算差额，只取每行最省的一项计进潜力', () => {
    const built = buildQuotation({
      lines: [
        line(1, {
          substitutes: [
            { materialId: 'alt-1', materialCode: 'ALT-1', materialManufacturerPN: 'ALT-1' },
            { materialId: 'alt-2', materialCode: 'ALT-2', materialManufacturerPN: 'ALT-2' },
          ],
        }),
      ],
      books: books({ 'mat-1': [offer('a')], 'alt-1': [offer('x', { tiers: [{ minQty: 1, unitPrice: 9 }] })], 'alt-2': [offer('y', { tiers: [{ minQty: 1, unitPrice: 7 }] })] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    expect(built.items[0].substitutes.map((entry) => [entry.materialId, entry.saving])).toEqual([
      ['alt-2', 30],
      ['alt-1', 10],
    ])
    expect(built.summary).toMatchObject({ potentialSavings: 30, substitutesCount: 1 })
  })

  it('按分类、按供应商、按原币种汇总；其它来源留在行上', () => {
    const built = buildQuotation({
      lines: [line(1, { category: '贴片电阻' }), line(2, { category: '贴片电容' })],
      books: books({ 'mat-1': [offer('a'), offer('b', { currency: 'USD', tiers: [{ minQty: 1, unitPrice: 2 }] })], 'mat-2': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    expect(built.summary.costByCategory.map((entry) => [entry.category, entry.cost, entry.pct])).toEqual([
      ['贴片电阻', 100, 50],
      ['贴片电容', 100, 50],
    ])
    expect(built.summary.costBySupplier).toEqual([{ priceListCode: 'LIST-a', priceListName: 'List a', cost: 200, pct: 100 }])
    expect(built.summary.costByCurrency).toEqual([{ currency: 'CNY', cost: 200 }])
    expect(built.items[0].alternatives).toEqual([expect.objectContaining({ priceListCode: 'LIST-b', sourceCurrency: 'USD', unitPriceQuoted: 14 })])
  })
})

describe('多级 BOM：成本按层级滚上来', () => {
  const subBooks = (): OfferBooks =>
    books({
      'mat-1': [offer('a')],
      'mat-2': [offer('a')],
      'mat-3': [offer('a')],
      'mat-4': [offer('a')],
      'mat-5': [offer('a')],
      'mat-6': [offer('a')],
    })

  it('单层 BOM：层级都是第一层，累计数量就是自己的数量，层级成本只有一层', () => {
    const built = buildQuotation({ lines: [line(1), line(2, { qty: 500 })], books: subBooks(), rates, profile: DEFAULT_PROFILE, quoteDate: '2026-11-30' })
    expect(built.items.map((item) => [item.lineNo, item.level, item.parentLine, item.qty, item.totalQty, item.subBom])).toEqual([
      [1, 1, null, 10, 10, null],
      [2, 1, null, 500, 500, null],
    ])
    expect(built.summary).toMatchObject({ levelCount: 1, subBomCount: 0, itemCount: 2 })
    expect(built.summary.costByLevel).toEqual([{ level: 1, itemCount: 2, cost: 4100, pct: 100 }])
  })

  it('引用子 BOM 的那一行：成本是子 BOM 各行成本之和，按累计数量选档，加价只在这一行上算一次；序号先父后子', () => {
    const subs = new Map([['sub-1', subBom('sub-1', [line(3, { qty: 10 }), line(4, { qty: 500 })])]])
    const built = buildQuotation({
      lines: [line(1, { subBomId: 'sub-1', qty: 2 }), line(2, { qty: 10 })],
      subs,
      books: subBooks(),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    // 子 BOM 的第二行按累计数量 1,000 选第三档（6 元）；按它自己的数量 500 会选第二档（8 元）
    expect(built.items.map((item) => [item.bomRow, item.lineNo, item.level, item.parentLine, item.totalQty, item.pricingStatus])).toEqual([
      ['row-1', 1, 1, null, 2, 'priced'],
      ['row-3', 2, 2, 1, 20, 'priced'],
      ['row-4', 3, 2, 1, 1000, 'priced'],
      ['row-2', 4, 1, null, 10, 'priced'],
    ])
    expect(built.items[1]).toMatchObject({ tierQty: 1, unitCost: 10, costExtended: 200, extendedPrice: 230 })
    expect(built.items[2]).toMatchObject({ tierQty: 1000, unitCost: 6, costExtended: 6000, extendedPrice: 6900 })
    // 子装配这一行：成本 6,200、每个 3,100，加价 15% 卖 3,565，两个 7,130；它自己的物料没有单独取价
    expect(built.items[0]).toMatchObject({ subBom: 'sub-1', qty: 2, unitCost: 3100, unitPrice: 3565, costExtended: 6200, extendedPrice: 7130, priceListCode: '', substitutes: [] })
    // 合计只数第一层与不是子装配的行：材料成本 6,200 + 100，税前 7,130 + 115
    expect(built.summary).toMatchObject({ materialCost: 6300, subtotal: 7245, itemCount: 4, pricedCount: 2, noPriceCount: 0, levelCount: 2, subBomCount: 1 })
    expect(built.summary.costByLevel).toEqual([
      { level: 1, itemCount: 1, cost: 100, pct: 1.59 },
      { level: 2, itemCount: 2, cost: 6200, pct: 98.41 },
    ])
    // 按分类、按供应商的成本只算叶子行，加起来还是材料成本
    expect(built.summary.costBySupplier).toEqual([{ priceListCode: 'LIST-a', priceListName: 'List a', cost: 6300, pct: 100 }])
    expect(built.summary.costByCurrency).toEqual([{ currency: 'CNY', cost: 6300 }])
  })

  it('子 BOM 里有一行缺价：子装配这一行就是缺价，成本与金额留空；缺价只数第一层', () => {
    const subs = new Map([['sub-1', subBom('sub-1', [line(3), line(4)])]])
    const built = buildQuotation({
      lines: [line(1, { subBomId: 'sub-1', qty: 2 }), line(2, { qty: 10 })],
      subs,
      // 子 BOM 的第二行没有价格
      books: books({ 'mat-2': [offer('a')], 'mat-3': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    expect(built.items[0]).toMatchObject({ pricingStatus: 'no_price', unitCost: null, unitPrice: null, costExtended: null, extendedPrice: null })
    expect(built.items[2].pricingStatus).toBe('no_price')
    expect(built.summary).toMatchObject({ materialCost: 300, subtotal: 115, itemCount: 4, pricedCount: 1, noPriceCount: 1, levelCount: 2 })
    expect(built.summary.costByLevel).toEqual([
      { level: 1, itemCount: 1, cost: 100, pct: 33.33 },
      { level: 2, itemCount: 2, cost: 200, pct: 66.67 },
    ])
  })

  it('子 BOM 里没有进报价的行（都被驳回或忽略）：子装配这一行缺价', () => {
    const subs = new Map([['sub-1', subBom('sub-1', [line(3, { excluded: true, rowStatus: 'rejected' })])]])
    const built = buildQuotation({ lines: [line(1, { subBomId: 'sub-1' })], subs, books: subBooks(), rates, profile: DEFAULT_PROFILE, quoteDate: '2026-11-30' })
    expect(built.items).toHaveLength(1)
    expect(built.items[0]).toMatchObject({ pricingStatus: 'no_price', costExtended: null })
    expect(built.summary).toMatchObject({ itemCount: 1, noPriceCount: 1, excludedCount: 1 })
  })

  it('同一份子 BOM 用在两个地方：各按自己的累计数量选档，合计不重复算；待确认的行在各层都计进 openRows', () => {
    const subs = new Map([['sub-1', subBom('sub-1', [line(3, { qty: 30 }), line(5, { qty: 1, open: true, rowStatus: 'matched' })])]])
    const built = buildQuotation({
      lines: [line(1, { subBomId: 'sub-1', qty: 2 }), line(2, { subBomId: 'sub-1', qty: 5 })],
      subs,
      books: subBooks(),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    // 同一个 BOM 行在明细里出现两次（各自的父行不同）：第一次按 60 个选第一档，第二次按 150 个选第二档
    expect(built.items.map((item) => [item.bomRow, item.lineNo, item.parentLine, item.totalQty, item.unitCost])).toEqual([
      ['row-1', 1, null, 2, 310],
      ['row-3', 2, 1, 60, 10],
      ['row-5', 3, 1, 2, 10],
      ['row-2', 4, null, 5, 250],
      ['row-3', 5, 4, 150, 8],
      ['row-5', 6, 4, 5, 10],
    ])
    // 第一处：60 × 10 + 2 × 10 = 620，每个 310；第二处：150 × 8 + 5 × 10 = 1250，每个 250
    expect(built.items[0]).toMatchObject({ costExtended: 620, unitCost: 310, unitPrice: 356.5, extendedPrice: 713 })
    expect(built.items[3]).toMatchObject({ costExtended: 1250, unitCost: 250, unitPrice: 287.5, extendedPrice: 1437.5 })
    // 待确认的行按行数（不是出现的次数）计
    expect(built.summary).toMatchObject({ materialCost: 1870, subtotal: 2150.5, itemCount: 6, pricedCount: 2, openRows: 1, levelCount: 2, subBomCount: 1 })
    expect(built.summary.costByLevel).toEqual([{ level: 2, itemCount: 4, cost: 1870, pct: 100 }])
  })

  it('三层：第三层的数量乘上它上面两层的数量，成本一层层滚上来', () => {
    const subs = new Map([
      ['sub-1', subBom('sub-1', [line(5, { subBomId: 'sub-2', qty: 3 })])],
      ['sub-2', subBom('sub-2', [line(6, { qty: 4 })])],
    ])
    const built = buildQuotation({ lines: [line(1, { subBomId: 'sub-1', qty: 2 })], subs, books: subBooks(), rates, profile: DEFAULT_PROFILE, quoteDate: '2026-11-30' })
    expect(built.items.map((item) => [item.lineNo, item.level, item.parentLine, item.totalQty])).toEqual([
      [1, 1, null, 2],
      [2, 2, 1, 6],
      [3, 3, 2, 24],
    ])
    expect(built.items[2]).toMatchObject({ unitCost: 10, costExtended: 240 })
    expect(built.items[1]).toMatchObject({ unitCost: 40, unitPrice: 46, costExtended: 240, extendedPrice: 276 })
    expect(built.items[0]).toMatchObject({ unitCost: 120, unitPrice: 138, costExtended: 240, extendedPrice: 276 })
    expect(built.summary).toMatchObject({ materialCost: 240, subtotal: 276, itemCount: 3, pricedCount: 1, levelCount: 3, subBomCount: 2 })
  })
})

describe('汇率的检查', () => {
  it('要用到的币种都在快照里才放行；缺了说得出缺哪个、哪天', () => {
    const lines = [line(1)]
    const booksWithUsd = books({ 'mat-1': [offer('a', { currency: 'USD' })] })
    expect(currenciesNeeded(lines, booksWithUsd, DEFAULT_PROFILE).sort()).toEqual(['CNY', 'USD'])
    expect(() => assertRates(['CNY', 'USD'], rates, '2026-11-30')).not.toThrow()
    expect(() => assertRates(['CNY', 'USD', 'EUR'], rates, '2026-11-30')).toThrow(PricingError)
    expect(() => assertRates(['EUR'], rates, '2026-11-30')).toThrow(/缺少汇率：EUR（2026-11-30 当天或之前没有记录）/)
  })

  it('缺汇率是写给调用方的原因：带 422，经路由统一出口按 422 回文案（原先没有状态码，按 500 回）', async () => {
    let thrown: unknown
    try {
      assertRates(['EUR'], rates, '2026-11-30')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ name: 'PricingError', status: 422 })

    const response = await handleRouteError(thrown)
    expect(response.status).toBe(422)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['message', 'success'])
    expect(String(body.message)).toContain('2026-11-30')
  })
})
