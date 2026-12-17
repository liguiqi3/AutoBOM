import { beforeAll, describe, expect, it } from 'vitest'

import { GOLDEN_BASELINE_RATE, GOLDEN_BENCHMARK_CASES, runGoldenBenchmark, type GoldenBenchmarkReport } from './benchmarkBaseline'
import { compareRunOutputs, evaluateBenchmarkGate, type RowMatchSnapshot } from '@autobom/core'

// 匹配基准闸门（蓝图阶段 4 N4-03 / N4-05）：12 条锁定黄金样本走真实的 findCandidatesWithDiagnostics 管线，
// 匹配率不得低于锁定基线、每个锚点（首选物料 / 置信分级 / 未匹配原因）逐一核对。
// 这条用例在 verify:fixtures、CI 的 test:ci 里都会跑——任何匹配质量回退在这里立刻失败，并写明是哪一行、差在哪
describe('黄金基准：匹配质量不回退', () => {
  let report: GoldenBenchmarkReport
  beforeAll(async () => {
    report = await runGoldenBenchmark()
  })

  it('锁定样本数量与基线常量一致', () => {
    expect(GOLDEN_BENCHMARK_CASES).toHaveLength(12)
    expect(GOLDEN_BASELINE_RATE).toBeCloseTo(10 / 12, 10)
    expect(report.totalCases).toBe(12)
  })

  it('每个锚点（首选物料 / 置信分级 / 未匹配原因 / 是否命中）都与锁定值一致', () => {
    // 与匹配率分开断言，而且不信被测对象自己报的 passed——按锁定值在这里独立重算，
    // 否则把 passed 改成恒 true 的回退抓不到（反向验证 D 抓出来的盲区）
    const broken = GOLDEN_BENCHMARK_CASES.map((spec) => {
      const actual = report.cases.find((item) => item.id === spec.id)
      if (!actual) return `${spec.id}: 没有结果`
      const problems: string[] = []
      if (actual.actualMatched !== spec.expectMatched) problems.push(`是否命中 期望 ${spec.expectMatched} 实际 ${actual.actualMatched}`)
      if (spec.expectedMaterialId && actual.actualMaterialId !== spec.expectedMaterialId) problems.push(`首选物料 期望 ${spec.expectedMaterialId} 实际 ${actual.actualMaterialId}`)
      if (spec.expectedConfidence && actual.confidence !== spec.expectedConfidence) problems.push(`置信 期望 ${spec.expectedConfidence} 实际 ${actual.confidence}`)
      if (spec.expectedUnmatchedReason && actual.unmatchedReason !== spec.expectedUnmatchedReason) problems.push(`未匹配原因 期望 ${spec.expectedUnmatchedReason} 实际 ${actual.unmatchedReason}`)
      return problems.length > 0 ? `${spec.id}: ${problems.join("；")}` : ""
    }).filter(Boolean)
    expect(broken).toEqual([])
  })

  it('被测对象自报的 passed 与独立重算一致', () => {
    const broken = report.cases
      .filter((item) => !item.passed)
      .map((item) => `${item.id}: 期望 ${item.expectMatched ? item.expectedMaterialId : item.unmatchedReason}/${item.confidence ?? '-'}，实际 ${item.actualMaterialId || '无候选'}/${item.confidence ?? '-'}/${item.unmatchedReason ?? '-'}`)
    expect(broken).toEqual([])
    expect(report.cases.every((item) => item.passed)).toBe(true)
  })

  it('匹配率不低于锁定基线（闸门通过）', () => {
    expect(report.gate.passed, report.gate.reasons.join('；')).toBe(true)
    expect(report.matchRate).toBeGreaterThanOrEqual(GOLDEN_BASELINE_RATE)
    expect(report.matchedCases).toBe(10)
  })

  it('负向：匹配率跌破基线时闸门必须判失败，并写明下降幅度', () => {
    // 用确定的输入直接驱动闸门：12 行里只有 9 行命中（75%），低于锁定基线 83.33%
    const snap = (rowNo: number, hit: boolean): RowMatchSnapshot => ({
      rowId: `neg-${rowNo}`,
      rowNo,
      refdes: `R${rowNo}`,
      description: "",
      topMaterialId: hit ? 'gm-x' : null,
      topScore: hit ? 90 : null,
      topSource: hit ? 'pn' : null,
      topConfidence: hit ? 'high' : null,
      unmatchedReason: hit ? null : 'no_match_found',
      candidateCount: hit ? 1 : 0,
    })
    const baseline = Array.from({ length: 12 }, (_, index) => snap(index + 1, index < 10))
    const regressed = Array.from({ length: 12 }, (_, index) => snap(index + 1, index < 9))
    const { summary } = compareRunOutputs(baseline, regressed)
    const gate = evaluateBenchmarkGate(summary, { maxRateDrop: 0, minMatchRate: GOLDEN_BASELINE_RATE })
    expect(gate.passed).toBe(false)
    expect(gate.reasons.some((reason) => reason.includes('匹配率下降'))).toBe(true)
    expect(summary.lost).toBe(1)
    // 对照：同样的基线、不退步的候选必须通过，证明闸门不是「永远失败」
    expect(evaluateBenchmarkGate(compareRunOutputs(baseline, baseline).summary, { maxRateDrop: 0, minMatchRate: GOLDEN_BASELINE_RATE }).passed).toBe(true)
  })

  it('覆盖声明：精确 / 清洗 / 模糊 PN、全关参、封装与分类规则加分、真值期望物料、两类未匹配归因', () => {
    expect(report.cases.find((item) => item.id === 'pn-exact-mcu')?.source).toBe('pn')
    expect(report.cases.find((item) => item.id === 'param-resistor-full')?.source).toBe('precise')
    expect(report.cases.find((item) => item.id === 'unmatched-pn-missing')?.unmatchedReason).toBe('pn_not_in_library')
    expect(report.cases.find((item) => item.id === 'unmatched-no-fields')?.unmatchedReason).toBe('no_identifiable_fields')
  })
})
