import { describe, expect, it } from 'vitest'

import { dfmAssessmentLinesOf, dfmReviewOf, emptyFeeContext } from './fees'
import type { SourceLine } from './source'

// 评审输入与评审记录的两个口径（清单第 197 节，评审后修正）：
//   评审的输入只有进报价的叶子行——驳回、忽略的行不生产，引用子 BOM 的行按子行之和滚上去、自己不带调整额；
//   评审记录的合计用报价的按行口径（与报价单上的列同源同值），findings 的小计保留评审自己的数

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

describe('评审输入的行（与 buildQuotation 的遍历口径一致）', () => {
  it('驳回与忽略的行不算；引用子 BOM 的行不算（它们不自己带调整额）；子 BOM 展开出来的行照评', () => {
    const lines = [
      line(1),
      line(2, { excluded: true }),
      line(3, { subBomId: 'sub-1' }),
      line(11, { subBomId: null }), // 子 BOM 里的行（调用方已展开进 lines）
    ]
    expect(dfmAssessmentLinesOf(lines).map((entry) => entry.rowId)).toEqual(['row-1', 'row-11'])
  })
})

describe('评审记录的合计口径', () => {
  const ctx = {
    ...emptyFeeContext,
    hasLibrary: true,
    feeListId: 'list-1',
    feeVersion: 'generated-1-uplift-0.30',
    feeNote: '',
    dfm: {
      findings: [{ checkId: 'bga', lineKeys: ['row-1'], risk: 'high' as const, adjustmentPerPieceCNY: 0.5, quantity: 10, adjustmentCNY: 5.0001 }],
      // 评审自己的合计（按检查项、4 位舍入）：与按行合计（每行两位小数之和）可以差出分位
      adjustmentTotalCNY: 5.0001,
      perLine: { 'row-1': 0.5 },
      byRisk: { low: 0, medium: 0, high: 1 },
    },
  }
  it('记录里的合计用调用方给的按行合计（与报价里实际加的钱一分不差），findings 的小计原样保留', () => {
    const review = dfmReviewOf(ctx, 5)
    expect(review).not.toBeNull()
    expect(review!.adjustmentTotalCNY).toBe(5)
    expect(review!.findings[0]?.adjustmentCNY).toBe(5.0001)
    expect(review!.perLine).toEqual({ 'row-1': 0.5 })
  })
  it('没有现行规则库（hasLibrary: false）或没有评审结果时是 null', () => {
    expect(dfmReviewOf(emptyFeeContext, 0)).toBeNull()
    expect(dfmReviewOf({ ...ctx, dfm: null }, 0)).toBeNull()
  })
})
