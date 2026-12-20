import { describe, expect, it } from 'vitest'

import { applyUplift, generateBaselineFeeList, type DfmAssessment } from '@autobom/core'

import { buildQuotation, DEFAULT_PROFILE, type OfferBooks } from './build'
import { emptyFeeContext, type LineFee, type QuotationFeeContext } from './fees'
import type { PriceOffer, RateSnapshot } from './pricing'
import type { SourceLine } from './source'

// 报价行的加工费算式（清单第 197 节）：unitCost 仍是采购成本；卖价 =（采购成本 + 加工费 + 每件调整额）×（1 + 加价率）
// （客户价 = 客户价 + 加工费 + 调整额，不加价）；行成本合计 = costExtended + processingFeeExtended + dfmExtended。
// 舍入一律走 money.ts，各合计与逐行之和分毫不差。连库的部分（取现行库与映射）由 tests/int 覆盖，这里喂现成的上下文

const offer = (id: string, overrides: Partial<PriceOffer> = {}): PriceOffer => ({
  priceItemId: `item-${id}`,
  priceListId: `list-${id}`,
  priceListCode: `LIST-${id}`,
  priceListName: `List ${id}`,
  kind: 'supplier',
  currency: 'CNY',
  tiers: [{ minQty: 1, unitPrice: 10 }],
  moq: null,
  effectiveFrom: null,
  effectiveTo: null,
  listEffectiveFrom: null,
  listEffectiveTo: null,
  leadTimeDays: null,
  ...overrides,
})
const rates: RateSnapshot = {}
const books = (byMaterial: Record<string, PriceOffer[]>): OfferBooks => ({ byMaterial: new Map(Object.entries(byMaterial)), byManufacturerPN: new Map() })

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
  materialManufacturerPN: `PN-${index}`,
  manufacturer: 'Yageo',
  category: '贴片电阻',
  processCategory: 'smt',
  packageFamily: '0603',
  paramPackageKey: '0603',
  feeCodeKey: '',
  purchaseCost: null,
  packageRaw: '0603',
  layerNo: 1,
  substitutes: [],
  subBomId: null,
  ...overrides,
})

// 一份小的规则库（不含上调）与评审结果，给 buildQuotation 喂现成的上下文
const feeContext = (overrides: {
  feeByLine?: Map<string, LineFee>
  dfm?: DfmAssessment | null
  hasLibrary?: boolean
}): QuotationFeeContext => ({
  ...emptyFeeContext,
  hasLibrary: overrides.hasLibrary ?? true,
  feeListId: 'list-1',
  feeVersion: 'generated-1-uplift-0.30',
  feeNote: '基线 + 0.3',
  feeByLine: overrides.feeByLine ?? new Map(),
  dfm: overrides.dfm ?? null,
})
const resolved = (feePerPiece: number): LineFee => ({ feePerPiece, status: 'resolved', ruleId: 'smt-size-0603', via: 'rule' })
const dfm = (perLine: Record<string, number>): DfmAssessment => ({
  findings: [],
  adjustmentTotalCNY: Object.values(perLine).reduce((sum, value) => sum + value, 0),
  perLine,
  byRisk: { low: 0, medium: 0, high: 0 },
})

describe('报价行带加工费与可制造性调整', () => {
  it('卖价按总成本（采购 + 加工费 + 每件调整额）加价；unitCost 仍是采购成本；行成本三段分开', () => {
    // 采购 10 元，加工费 0.4，每件调整 0.05；加价 15% → (10 + 0.4 + 0.05) × 1.15 = 12.0175（4 位）
    const built = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: feeContext({ feeByLine: new Map([['row-1', resolved(0.4)]]), dfm: dfm({ 'row-1': 0.05 }) }),
    })
    expect(built.items[0]).toMatchObject({
      unitCost: 10,
      unitPrice: 12.0175,
      costExtended: 100,
      processingFeePerPiece: 0.4,
      processingFeeExtended: 4,
      dfmAdjustmentPerPiece: 0.05,
      dfmExtended: 0.5,
      feeStatus: 'resolved',
    })
    // 行金额 = 12.0175 × 10 = 120.175 → 两位收 120.18
    expect(built.items[0].extendedPrice).toBe(120.18)
  })

  it('解析不出加工费的行：加工费为空、卖价按采购成本 + 调整额算，feeStatus 标出来并计入 feeUnresolvedCount', () => {
    const built = buildQuotation({
      lines: [line(1), line(2)],
      books: books({ 'mat-1': [offer('a')], 'mat-2': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: feeContext({ feeByLine: new Map<string, LineFee>([['row-1', resolved(0.4)], ['row-2', { feePerPiece: null, status: 'no-rule', ruleId: null, via: null }]]), dfm: dfm({}) }),
    })
    expect(built.items[1]).toMatchObject({ processingFeePerPiece: null, processingFeeExtended: null, feeStatus: 'no-rule' })
    // 第二行卖价：10 × 1.15 = 11.5（与没有加工费时一样）
    expect(built.items[1].unitPrice).toBe(11.5)
    expect(built.summary.feeUnresolvedCount).toBe(1)
    // 合计只有第一行的加工费
    expect(built.summary.processingFeeTotal).toBe(4)
  })

  it('没有价格时退回物料上的 purchaseCost：计价结果仍是 no_price，但成本、加工费与卖价照算', () => {
    const built = buildQuotation({
      lines: [line(1, { purchaseCost: 2 })],
      books: books({}),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: feeContext({ feeByLine: new Map([['row-1', resolved(0.4)]]), dfm: dfm({}) }),
    })
    expect(built.items[0]).toMatchObject({
      pricingStatus: 'no_price',
      unitCost: 2,
      // (2 + 0.4) × 1.15 = 2.76
      unitPrice: 2.76,
      costExtended: 20,
      processingFeeExtended: 4,
      extendedPrice: 27.6,
    })
    // 计价结果仍是缺价：发布门槛照旧按它把关
    expect(built.summary.noPriceCount).toBe(1)
  })

  it('客户价行：卖价 = 客户价 + 加工费 + 调整额（不加价）', () => {
    const built = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('c', { kind: 'customer', priceListId: 'agreed', tiers: [{ minQty: 1, unitPrice: 9 }] })] }),
      rates,
      profile: { ...DEFAULT_PROFILE, priceListId: 'agreed' },
      quoteDate: '2026-11-30',
      fees: feeContext({ feeByLine: new Map([['row-1', resolved(0.4)]]), dfm: dfm({ 'row-1': 0.1 }) }),
    })
    expect(built.items[0]).toMatchObject({ pricingStatus: 'customer_priced', unitCost: 9, unitPrice: 9.5 })
  })

  it('多级 BOM：子装配行按子行之和滚上去（成本、加工费、调整额都已含），汇总只数叶子行，逐行之和与小计分毫不差', () => {
    const subLeaf1 = { ...line(11, { qty: 4 }) }
    const subLeaf2 = { ...line(12, { qty: 2 }) }
    const ctx = feeContext({
      feeByLine: new Map<string, LineFee>([
        ['row-1', resolved(0.4)],
        ['row-11', resolved(0.4)],
        ['row-12', resolved(0.4)],
      ]),
      dfm: dfm({ 'row-1': 0.05, 'row-11': 0.05, 'row-12': 0.05 }),
    })
    const built = buildQuotation({
      lines: [line(1), { ...line(2, { qty: 1 }), subBomId: 'sub-1' }],
      subs: new Map([['sub-1', { bomFile: { id: 'sub-1', versionLabel: 'SUB-1', customerId: 'c', projectName: '', parseStatus: 'completed' }, lines: [subLeaf1, subLeaf2], openRows: 0, latestRunId: null }]]),
      books: books({ 'mat-1': [offer('a')], 'mat-11': [offer('a')], 'mat-12': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: ctx,
    })
    const parent = built.items.find((item) => item.subBom !== null)!
    const leaves = built.items.filter((item) => item.subBom === null)
    // 子装配行：成本 40 + 20 = 60；加工费 (4+2) × 0.4 = 2.4；调整 (4+2) × 0.05 = 0.3
    // 子装配行的单件成本 60/1 = 60；卖价 = (60 + 2.4 + 0.3) × 1.15 = 72.105 → 4 位 72.105
    expect(parent).toMatchObject({ costExtended: 60, processingFeeExtended: 2.4, dfmExtended: 0.3, feeStatus: 'sub' })
    // 各合计与逐行之和分毫不差：materialCost 与 processingFeeTotal、dfmAdjustmentTotal 都按叶子行加
    const leafSum = (pick: (item: (typeof leaves)[number]) => number | null) => Math.round(leaves.reduce((sum, item) => sum + (pick(item) ?? 0), 0) * 100)
    expect(Math.round(built.summary.materialCost * 100)).toBe(leafSum((item) => item.costExtended))
    expect(Math.round(built.summary.processingFeeTotal * 100)).toBe(leafSum((item) => item.processingFeeExtended))
    expect(Math.round(built.summary.dfmAdjustmentTotal * 100)).toBe(leafSum((item) => item.dfmExtended))
    // 毛利按总成本（材料 + 加工费 + 调整）算
    const totalCost = built.summary.materialCost + built.summary.processingFeeTotal + built.summary.dfmAdjustmentTotal
    expect(built.summary.marginPct).toBe(Math.round(((built.summary.subtotal - totalCost) / built.summary.subtotal) * 10000) / 100)
  })

  it('没有规则库（不传 fees 或 hasLibrary: false）时结果与以前的算式相同', () => {
    const plain = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
    })
    const noLibrary = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: feeContext({ hasLibrary: false }),
    })
    for (const built of [plain, noLibrary]) {
      expect(built.items[0]).toMatchObject({ unitCost: 10, unitPrice: 11.5, costExtended: 100, extendedPrice: 115, processingFeePerPiece: null, processingFeeExtended: null, dfmExtended: 0, feeStatus: 'no-library' })
      expect(built.summary).toMatchObject({ materialCost: 100, subtotal: 115, processingFeeTotal: 0, dfmAdjustmentTotal: 0, feeUnresolvedCount: 0 })
      expect(built.summary.dfmReview).toBeNull()
    }
  })

  it('评审结果整份放进 summary.dfmReview（版本、命中的检查项带标题与提示、每行的调整额）；合计用报价的按行口径', () => {
    const list = applyUplift(generateBaselineFeeList(), 0.3, '统一上调')
    // 评审自己的合计（4 位舍入、按检查项）故意给成与按行合计不同的数：记录里的合计要跟着报价走（0.5 × 10 件 = 5）
    const dfmFull = (perLine: Record<string, number>): DfmAssessment => ({ findings: [{ checkId: 'bga', lineKeys: ['row-1'], risk: 'high', adjustmentPerPieceCNY: 0.5, quantity: 10, adjustmentCNY: 5.0001 }], adjustmentTotalCNY: 5.0001, perLine, byRisk: { low: 0, medium: 0, high: 1 } })
    const built = buildQuotation({
      lines: [line(1)],
      books: books({ 'mat-1': [offer('a')] }),
      rates,
      profile: DEFAULT_PROFILE,
      quoteDate: '2026-11-30',
      fees: { ...emptyFeeContext, hasLibrary: true, feeListId: 'list-1', feeVersion: 'generated-1-uplift-0.30', feeNote: list.note, feeByLine: new Map<string, LineFee>([['row-1', resolved(0.4)]]), dfm: dfmFull({ 'row-1': 0.5 }), list },
    })
    expect(built.summary.dfmReview).toMatchObject({ feeVersion: 'generated-1-uplift-0.30', byRisk: { high: 1 }, adjustmentTotalCNY: 5 })
    expect(built.summary.dfmReview!.adjustmentTotalCNY).toBe(built.summary.dfmAdjustmentTotal)
    expect(built.summary.dfmReview!.findings[0]).toMatchObject({ checkId: 'bga', risk: 'high', title: 'BGA', adjustmentPerPieceCNY: 0.5, adjustmentCNY: 5.0001 })
  })
})
