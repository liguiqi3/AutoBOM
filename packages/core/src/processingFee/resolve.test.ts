import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList, STANDARD_UPLIFT_PER_PIECE_CNY } from './baseline'
import { roundMoney } from './money'
import { applyUplift } from './uplift'
import { processingFeePerPiece, resolveBaseFee, splitTotalCost } from './resolve'
import type { ProcessingFeeList } from './types'

const baseline = generateBaselineFeeList()
const emptyList: ProcessingFeeList = {
  version: 'test-empty',
  note: '空表',
  source: 'manual',
  sources: [],
  baseFees: [],
  dfmChecks: [],
}

describe('取费：从具体到宽，工序认不出而封装是尺寸码时按贴片算', () => {
  it('同工序 + 同尺寸的具体档', () => {
    expect(resolveBaseFee(baseline, { processCategory: 'smt', packageKey: '0603' })).toEqual({
      feeCNY: 0.1,
      ruleId: 'smt-size-0603',
      processCategory: 'smt',
      packageFamily: '0603',
    })
    // 原文与厚度码后缀都行
    expect(resolveBaseFee(baseline, { processCategory: 'smt', packageKey: '0603_06' })?.feeCNY).toBe(0.1)
    expect(resolveBaseFee(baseline, { processCategory: 'SMT', packageKey: '2512' })?.feeCNY).toBe(0.25)
  })

  it('同工序 + 同字母族；族对不上落到同工序默认', () => {
    expect(resolveBaseFee(baseline, { processCategory: '贴片', packageKey: 'SOT-23' })).toMatchObject({
      feeCNY: 0.15,
      ruleId: 'smt-family-SOT',
      packageFamily: 'SOT',
    })
    // SOIC 折到 SOP 族，取的是族档 0.30、不是默认 0.15
    expect(resolveBaseFee(baseline, { processCategory: 'smt', packageKey: 'SOIC8' })).toMatchObject({
      feeCNY: 0.3,
      ruleId: 'smt-family-SOP',
    })
    // 没有族的封装落到贴片默认
    expect(resolveBaseFee(baseline, { processCategory: 'smt', packageKey: 'RELAYLD1' })).toMatchObject({
      feeCNY: 0.15,
      ruleId: 'smt-default',
      packageFamily: '',
    })
  })

  it('工序认不出而封装是尺寸码：按贴片算（无源件常见不填安装方式）', () => {
    expect(resolveBaseFee(baseline, { packageKey: '0603' })).toMatchObject({ feeCNY: 0.1, ruleId: 'smt-size-0603' })
    expect(resolveBaseFee(baseline, { processCategory: '手工焊', packageKey: '2512' })).toMatchObject({
      feeCNY: 0.25,
      ruleId: 'smt-size-2512',
    })
    // 公制码换算之后同样按贴片
    expect(resolveBaseFee(baseline, { packageKey: '1608' })).toMatchObject({ feeCNY: 0.1, ruleId: 'smt-size-0603' })
  })

  it('工序认不出而封装是字母族或没有封装：不推，回 null', () => {
    expect(resolveBaseFee(baseline, { packageKey: 'SOT-23' })).toBeNull()
    expect(resolveBaseFee(baseline, {})).toBeNull()
    expect(resolveBaseFee(baseline, { processCategory: '不存在' })).toBeNull()
    expect(resolveBaseFee(emptyList, { processCategory: 'smt', packageKey: '0603' })).toBeNull()
  })

  it('其余工序按各自的默认档', () => {
    expect(resolveBaseFee(baseline, { processCategory: '机插' })).toMatchObject({ feeCNY: 0.15, ruleId: 'mi' })
    expect(resolveBaseFee(baseline, { processCategory: 'ri' })).toMatchObject({ feeCNY: 0.12, ruleId: 'ri' })
    expect(resolveBaseFee(baseline, { processCategory: 'ai' })).toMatchObject({ feeCNY: 0.1, ruleId: 'ai' })
    expect(resolveBaseFee(baseline, { processCategory: '铆钉' })).toMatchObject({ feeCNY: 0.3, ruleId: 'rivet' })
    expect(resolveBaseFee(baseline, { processCategory: 'other' })).toMatchObject({ feeCNY: 0.25, ruleId: 'other' })
  })

  it('加工费代码拆出的工序与封装优先于散传的字段', () => {
    expect(
      resolveBaseFee(baseline, { processCategory: 'mi', packageKey: 'SOT23', feeCodeKey: 'SMT-0603' }),
    ).toMatchObject({ feeCNY: 0.1, ruleId: 'smt-size-0603' })
    // 代码只拆得出封装时（首段不是工序），封装用代码里的，工序看散传的
    expect(resolveBaseFee(baseline, { processCategory: 'smt', feeCodeKey: 'SOT-23' })).toMatchObject({
      feeCNY: 0.15,
      ruleId: 'smt-family-SOT',
    })
    // 代码整段是尺寸码：工序认不出，走按贴片的推断
    expect(resolveBaseFee(baseline, { feeCodeKey: '0603' })).toMatchObject({ feeCNY: 0.1, ruleId: 'smt-size-0603' })
    expect(resolveBaseFee(baseline, { feeCodeKey: 'AI-TO-220' })).toMatchObject({ feeCNY: 0.1, ruleId: 'ai' })
  })
})

describe('单件加工费：基线 + 上调', () => {
  it('没有上调就是基线本身', () => {
    const resolved = resolveBaseFee(baseline, { processCategory: 'smt', packageKey: '0603' })
    expect(processingFeePerPiece(baseline, resolved)).toBe(0.1)
  })

  it('有上调就叠加（0.3 元的统一上调）', () => {
    const uplifted = applyUplift(baseline, STANDARD_UPLIFT_PER_PIECE_CNY, '维护人 2026-12-19 的统一上调')
    const resolved = resolveBaseFee(uplifted, { processCategory: 'smt', packageKey: '0603' })
    expect(processingFeePerPiece(uplifted, resolved)).toBe(0.4)
    // 没取到基线的没有加工费，上调也叠不上去
    expect(processingFeePerPiece(uplifted, null)).toBeNull()
  })

  it('金额按 4 位小数四舍五入', () => {
    expect(roundMoney(0.30000000000000004)).toBe(0.3)
    expect(roundMoney(1.00005)).toBe(1.0001)
    expect(roundMoney(-0.00005)).toBe(-0.0001)
    expect(roundMoney(1.005, 2)).toBe(1.01)
  })
})

describe('总成本拆分：采购成本 = 总成本 − 基线加工费', () => {
  it('正常拆开', () => {
    expect(splitTotalCost(100, 0.3)).toEqual({ purchaseCost: 99.7, processingFeeBase: 0.3, status: 'split' })
    expect(splitTotalCost(1.55, 0.3)).toEqual({ purchaseCost: 1.25, processingFeeBase: 0.3, status: 'split' })
    // 4 位小数四舍五入
    expect(splitTotalCost(1.23456789, 0.3)).toEqual({
      purchaseCost: 0.9346,
      processingFeeBase: 0.3,
      status: 'split',
    })
  })

  it('没有总成本是 none', () => {
    expect(splitTotalCost(undefined, 0.3)).toEqual({ purchaseCost: null, processingFeeBase: null, status: 'none' })
    expect(splitTotalCost(null, 0.3)).toEqual({ purchaseCost: null, processingFeeBase: null, status: 'none' })
  })

  it('对不上规则是 no-rule：采购成本先按总成本记，加工费留空', () => {
    expect(splitTotalCost(100, null)).toEqual({ purchaseCost: 100, processingFeeBase: null, status: 'no-rule' })
  })

  it('占位大数与不大于 0 的不拆，标 placeholder', () => {
    expect(splitTotalCost(1234567, 0.3)).toEqual({ purchaseCost: null, processingFeeBase: null, status: 'placeholder' })
    expect(splitTotalCost(1000000, 0.3).status).toBe('placeholder')
    expect(splitTotalCost(999999, 0.3).status).toBe('split')
    expect(splitTotalCost(0, 0.3).status).toBe('placeholder')
    expect(splitTotalCost(-5, 0.3).status).toBe('placeholder')
    // 不是数字的坏值按占位算
    expect(splitTotalCost(Number.NaN, 0.3).status).toBe('placeholder')
  })
})
