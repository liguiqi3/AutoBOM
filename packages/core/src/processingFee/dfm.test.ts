import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList } from './baseline'
import { assessDfm } from './dfm'
import type { DfmAssessmentLine, ProcessingFeeList } from './types'

const baseline = generateBaselineFeeList()
const L = (
  lineKey: string,
  quantity: number,
  extra: Partial<Omit<DfmAssessmentLine, 'lineKey' | 'quantity'>> = {},
): DfmAssessmentLine => ({ lineKey, quantity, ...extra })

describe('DFM 评审：按行的检查项', () => {
  it('tiny-package：贴片且 01005 / 0201 命中，0402 与机插不命中', () => {
    const hit = assessDfm(baseline, [
      L('a', 1, { processCategory: 'smt', packageKey: '0201' }),
      L('b', 2, { processCategory: 'smt', packageKey: '01005' }),
    ])
    expect(hit.findings).toHaveLength(1)
    expect(hit.findings[0]).toMatchObject({
      checkId: 'tiny-package',
      lineKeys: ['a', 'b'],
      risk: 'medium',
      adjustmentPerPieceCNY: 0.1,
      quantity: 3,
      adjustmentCNY: 0.3,
    })
    // 厚度码后缀吞掉之后是 0603，不命中
    expect(assessDfm(baseline, [L('a', 1, { processCategory: 'smt', packageKey: '0603_06' })]).findings).toHaveLength(0)
    // 机插的 0201 不命中（tiny-package 只看贴片）
    expect(assessDfm(baseline, [L('b', 1, { processCategory: 'mi', packageKey: '0201' })]).findings).toHaveLength(0)
  })

  it('fine-pitch-ic：QFP / LQFP / TSSOP / SSOP 命中，QFN 不命中', () => {
    const hit = assessDfm(baseline, [
      L('a', 1, { processCategory: 'smt', packageKey: 'TSSOP10' }),
      L('b', 4, { processCategory: 'smt', packageKey: 'LQFP64' }),
    ])
    expect(hit.findings.map((f) => f.checkId)).toEqual(['fine-pitch-ic'])
    expect(hit.findings[0]).toMatchObject({ risk: 'low', adjustmentPerPieceCNY: 0.05, quantity: 5, adjustmentCNY: 0.25 })
    expect(assessDfm(baseline, [L('a', 1, { packageKey: 'QFN32' })]).findings).toHaveLength(0)
  })

  it('bga：高风险，每件 +0.50', () => {
    const hit = assessDfm(baseline, [L('u1', 2, { processCategory: 'smt', packageKey: 'BGA-256' })])
    expect(hit.findings).toHaveLength(1)
    expect(hit.findings[0]).toMatchObject({
      checkId: 'bga',
      risk: 'high',
      adjustmentPerPieceCNY: 0.5,
      quantity: 2,
      adjustmentCNY: 1,
    })
    expect(hit.adjustmentTotalCNY).toBe(1)
  })

  it('connector：物料类别带「连接器」或 connector 才命中', () => {
    const hit = assessDfm(baseline, [
      L('j1', 1, { processCategory: 'smt', packageKey: 'SOT23', category: '连接器' }),
      L('j2', 1, { category: 'Connector, board-to-board' }),
      L('r1', 1, { category: '电阻' }),
    ])
    expect(hit.findings).toHaveLength(1)
    expect(hit.findings[0]).toMatchObject({ checkId: 'connector', lineKeys: ['j1', 'j2'], quantity: 2, adjustmentCNY: 0.1 })
  })

  it('large-heavy：贴片且 1210 及以上，或 DPAK / D2PAK / TO 命中；1206 与非贴片不命中', () => {
    const hit = assessDfm(baseline, [
      L('a', 1, { processCategory: 'smt', packageKey: '1210' }),
      L('b', 1, { processCategory: 'smt', packageKey: '2512' }),
      L('c', 1, { processCategory: 'smt', packageKey: 'TO220' }),
      L('d', 1, { processCategory: 'smt', packageKey: 'DPAK' }),
      L('e', 1, { processCategory: 'smt', packageKey: '1206' }),
    ])
    expect(hit.findings).toHaveLength(1)
    expect(hit.findings[0]).toMatchObject({ checkId: 'large-heavy', lineKeys: ['a', 'b', 'c', 'd'], quantity: 4 })
    // 非贴片的 1210 / 1812 不命中
    expect(assessDfm(baseline, [L('f', 1, { processCategory: 'mi', packageKey: '1812' })]).findings).toHaveLength(0)
  })

  it('manual-insertion：机插满 10 行才命中，命中也不调金额', () => {
    const nine = assessDfm(baseline, Array.from({ length: 9 }, (_, i) => L(`mi${i}`, 1, { processCategory: 'mi' })))
    expect(nine.findings).toHaveLength(0)
    const ten = assessDfm(baseline, Array.from({ length: 10 }, (_, i) => L(`mi${i}`, 1, { processCategory: 'mi' })))
    expect(ten.findings).toHaveLength(1)
    expect(ten.findings[0]).toMatchObject({
      checkId: 'manual-insertion',
      risk: 'low',
      adjustmentPerPieceCNY: 0,
      quantity: 10,
      adjustmentCNY: 0,
    })
    expect(ten.adjustmentTotalCNY).toBe(0)
  })
})

describe('DFM 评审：按整份 BOM 才能判断的两条', () => {
  it('double-sided：贴片顶面与底面都有才命中，调整落在底面的贴片行', () => {
    const both = assessDfm(baseline, [
      L('top1', 1, { processCategory: 'smt', packageKey: '0402', layer: 1 }),
      L('bot1', 2, { processCategory: 'smt', packageKey: '0603', layer: 2 }),
      L('bot2', 3, { processCategory: 'smt', packageKey: '0402', layer: 2 }),
    ])
    expect(both.findings.map((f) => f.checkId)).toEqual(['double-sided'])
    expect(both.findings[0]).toMatchObject({ lineKeys: ['bot1', 'bot2'], quantity: 5, adjustmentCNY: 0.25 })
    expect(both.perLine).toEqual({ bot1: 0.05, bot2: 0.05 })

    // 只有顶面的贴片（另一面只有铆钉，不算贴片）：不命中
    const topOnly = assessDfm(baseline, [
      L('top1', 1, { processCategory: 'smt', packageKey: '0402', layer: 1 }),
      L('bot1', 2, { processCategory: 'rivet', packageKey: 'DIP8', layer: 2 }),
    ])
    expect(topOnly.findings).toHaveLength(0)
  })

  it('mixed-technology：贴片与插件都有才命中，调整落在插件行（机插 / 径向 / 轴向）', () => {
    const mixed = assessDfm(baseline, [
      L('s1', 1, { processCategory: 'smt', packageKey: '0402' }),
      L('mi1', 2, { processCategory: 'mi' }),
      L('ri1', 1, { processCategory: 'ri' }),
      L('ai1', 1, { processCategory: 'ai' }),
    ])
    expect(mixed.findings.map((f) => f.checkId)).toEqual(['mixed-technology'])
    expect(mixed.findings[0]).toMatchObject({
      lineKeys: ['mi1', 'ri1', 'ai1'],
      risk: 'medium',
      quantity: 4,
      adjustmentCNY: 0.8,
    })
    // 只有插件：不命中
    const thOnly = assessDfm(baseline, [
      L('mi1', 2, { processCategory: 'mi' }),
      L('ai1', 1, { processCategory: 'ai' }),
    ])
    expect(thOnly.findings).toHaveLength(0)
  })

  it('双面加混装一起命中时各算各的，每行的每件调整额累加', () => {
    const result = assessDfm(baseline, [
      L('top1', 1, { processCategory: 'smt', packageKey: '0402', layer: 1 }),
      L('bot1', 2, { processCategory: 'smt', packageKey: '0603', layer: 2 }),
      L('th1', 3, { processCategory: 'ai' }),
    ])
    expect(result.findings.map((f) => f.checkId)).toEqual(['double-sided', 'mixed-technology'])
    expect(result.perLine).toEqual({ bot1: 0.05, th1: 0.2 })
    // 合计 = 0.05×2 + 0.2×3
    expect(result.adjustmentTotalCNY).toBe(0.7)
    expect(result.byRisk).toEqual({ low: 1, medium: 1, high: 0 })
  })
})

describe('DFM 评审：顺序、去重与自定义规则库', () => {
  it('命中顺序稳定（按检查项的固定次序），没命中的不出现', () => {
    const result = assessDfm(baseline, [
      L('u1', 1, { processCategory: 'smt', packageKey: 'BGA-256', layer: 1 }),
      L('u2', 1, { processCategory: 'smt', packageKey: '0201', layer: 1 }),
      L('tssop', 1, { processCategory: 'smt', packageKey: 'TSSOP10', layer: 1 }),
      L('j1', 1, { processCategory: 'smt', packageKey: 'SOT23', category: '连接器', layer: 1 }),
    ])
    expect(result.findings.map((f) => f.checkId)).toEqual(['tiny-package', 'fine-pitch-ic', 'bga', 'connector'])
    expect(result.byRisk).toEqual({ low: 2, medium: 1, high: 1 })
  })

  it('同一检查项里重复的行键去重、保持传入次序', () => {
    const result = assessDfm(baseline, [
      L('r1', 1, { processCategory: 'smt', packageKey: '0201' }),
      L('r1', 1, { processCategory: 'smt', packageKey: '0201' }),
    ])
    expect(result.findings[0].lineKeys).toEqual(['r1'])
  })

  it('检查项只在规则库里有的才跑；金额按规则库里的读', () => {
    const custom: ProcessingFeeList = {
      version: 'custom-1',
      note: '自定义：只有 BGA，金额改 1 元',
      source: 'manual',
      sources: [],
      baseFees: [],
      dfmChecks: [{ id: 'bga', risk: 'high', title: 'BGA', message: 'x', adjustmentPerPieceCNY: 1 }],
    }
    const result = assessDfm(custom, [
      L('u1', 2, { processCategory: 'smt', packageKey: 'BGA-256' }),
      L('r1', 1, { processCategory: 'smt', packageKey: '0201' }),
    ])
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({ checkId: 'bga', adjustmentPerPieceCNY: 1, adjustmentCNY: 2 })
    expect(result.adjustmentTotalCNY).toBe(2)
  })

  it('空 BOM 没有任何命中', () => {
    expect(assessDfm(baseline, [])).toEqual({
      findings: [],
      adjustmentTotalCNY: 0,
      perLine: {},
      byRisk: { low: 0, medium: 0, high: 0 },
    })
  })
})
