import { describe, expect, it } from 'vitest'

import {
  buildCandidateEvidence,
  classifyConfidence,
  classifyUnmatchedReason,
  compareDeterministicCandidates,
  compareRunOutputs,
  differOnlyInDigits,
  dielectricKeyOf,
  voltageKeyOf,
  voltageSpellingsOf,
  evaluateBenchmarkGate,
  fuzzyPNRelation,
  isSubstituteCandidate,
  jaroWinklerSimilarity,
  normalizePNForSimilarity,
  runStrategyPipeline,
  substituteSourceOf,
  topSubstituteSource,
  type CoreCandidate,
  type RowDiagnostics,
  type RowMatchSnapshot,
} from './index'

const cand = (override: Partial<CoreCandidate>): CoreCandidate => ({
  material: 'm1',
  rank: 1,
  score: 90,
  matchSource: 'precise',
  reasonSummary: '匹配',
  scoreBreakdown: {},
  ...override,
})

describe('@autobom/core 纯函数匹配核心（N4-01 / N4-02）', () => {
  it('PN 相似度与确定性决胜保持稳定且与输入顺序无关', () => {
    expect(normalizePNForSimilarity(' “RC-0603FR-0710KL” ')).toBe('RC0603FR0710KL')
    expect(jaroWinklerSimilarity('RC0603FR-0710KL', 'RC0603FR-0710K')).toBeGreaterThan(0.95)
    expect(compareDeterministicCandidates({ score: 90, packageExact: true }, { score: 90, packageExact: false })).toBeLessThan(0)
    expect(compareDeterministicCandidates({ score: 90, libraryOrder: 2 }, { score: 90, libraryOrder: 10 })).toBeLessThan(0)
    expect(compareDeterministicCandidates({ score: 90, materialCode: 'A001' }, { score: 90, materialCode: 'B001' })).toBeLessThan(0)
  })

  it('只差数字的料号：同系列的另一只料算，字母不同、字母与数字不同或长度不同的不算', () => {
    // 10kΩ 与 15kΩ 的电阻、F103 与 F104 的 MCU：字母的位置都对得上，不同的只有同一位上数字的取值
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0603FR-0715KL')).toBe(true)
    expect(differOnlyInDigits('STM32F103C8T6', 'STM32F104C8T6')).toBe(true)
    // 分隔符不参与比较；差两位数字仍然算
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0603FR0715KL')).toBe(true)
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0805FR-0715KL')).toBe(true)
    // 字母不同是另一类差别（精度 F 与 J、后缀版本），留给相似度去判断
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0603JR-0710KL')).toBe(false)
    // 同一位上一个是字母、一个是数字（C8 与 CB 的容量档）也不算
    expect(differOnlyInDigits('STM32F103C8T6', 'STM32F103CBT6')).toBe(false)
    expect(differOnlyInDigits('STM32F103C8T6', 'STM32F103O8T6')).toBe(false)
    // 长度不同、完全相同、有一边是空的都不算
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0603FR-0710K')).toBe(false)
    expect(differOnlyInDigits('RC0603FR-0710KL', 'RC0603FR-0710KL')).toBe(false)
    expect(differOnlyInDigits('RC0603FR-0710KL', '')).toBe(false)
    expect(differOnlyInDigits(undefined, null)).toBe(false)
  })

  it('模糊命中的两种情形：写法不同但字符一样，一边比另一边多出结尾的一段；其余相近料号都不算', () => {
    // 只差分隔符、空格、首尾的引号与波浪线，不分大小写
    expect(fuzzyPNRelation('WR08X301 JTL', 'WR08X301JTL')).toBe('spelling')
    expect(fuzzyPNRelation('YLS191/V/21/06-C', 'YLS191-V-21-06-C')).toBe('spelling')
    expect(fuzzyPNRelation('"RC0603FR-0710KL"', 'rc0603fr0710kl')).toBe('spelling')
    expect(fuzzyPNRelation('~GRM21BR71H104KA01{}~', 'GRM21BR71H104KA01')).toBe('spelling')
    // 料号后面带着的注记是汉字：字母与数字之外的字符不参与比较
    expect(fuzzyPNRelation('2350434-3', '2350434-3自然色')).toBe('spelling')
    // 包装后缀、被截断的料号：两边谁长都算
    expect(fuzzyPNRelation('PDTC123YU', 'PDTC123YU-115')).toBe('suffix')
    expect(fuzzyPNRelation('DDTA143XUA-7-F-7-F', 'DDTA143XUA-7-F')).toBe('suffix')
    expect(fuzzyPNRelation('RS-03K1002FT', 'RS-03K1002F')).toBe('suffix')
    // 只差数字、字母位不同、长度不同又不止是结尾多一段的：都不是同一只料
    expect(fuzzyPNRelation('RC0603FR-0715KL', 'RC0603FR-0710KL')).toBeUndefined()
    expect(fuzzyPNRelation('RC0603FR-0715KL', 'RC0603JR-0715KL')).toBeUndefined()
    expect(fuzzyPNRelation('CRCW060310K0FKEB', 'CRCW0603150KFKEB')).toBeUndefined()
    expect(fuzzyPNRelation('1N4148', '1N4149')).toBeUndefined()
    // 有一边是空的：与谁都不算
    expect(fuzzyPNRelation('', 'RC0603FR-0710KL')).toBeUndefined()
    expect(fuzzyPNRelation(undefined, null)).toBeUndefined()
  })

  it('置信分级准确区分 high / medium / low', () => {
    expect(classifyConfidence(cand({ matchSource: 'truth', score: 96 }))).toBe('high')
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 100, scoreBreakdown: { pn: 100 } }))).toBe('high')
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 91, scoreBreakdown: { pnFuzzy: 91 } }))).toBe('medium')
    // 料号模糊命中的置信按它自己的相似度算：封装、规则、真值的加分把分数抬到 99，也还是中置信；只有写法不同但字符一样的（100%）是高
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 99, scoreBreakdown: { pnFuzzy: 96, packageMatch: { bonus: 4 } } }))).toBe('medium')
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 99, scoreBreakdown: { pnFuzzy: 99 } }))).toBe('medium')
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 100, scoreBreakdown: { pnFuzzy: 100 } }))).toBe('high')
    // 模糊阈值调低到 0.85 以下时才会出现的低分模糊命中
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 84, scoreBreakdown: { pnFuzzy: 84 } }))).toBe('low')
    // 没有记下相似度的料号候选（早先的运行）：照旧看分数
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 97 }))).toBe('high')
    expect(classifyConfidence(cand({ matchSource: 'pn', score: 86 }))).toBe('medium')
    expect(classifyConfidence(cand({ matchSource: 'precise', score: 93, scoreBreakdown: { legacyRule: '全关参绝对精准匹配' } }))).toBe('high')
    expect(classifyConfidence(cand({ matchSource: 'precise', score: 80, scoreBreakdown: { legacyRule: '非全关参相对精准匹配' } }))).toBe('medium')
    expect(classifyConfidence(cand({ matchSource: 'gear', score: 73 }))).toBe('low')
    expect(classifyConfidence(cand({ matchSource: 'rule', score: 66 }))).toBe('low')
  })

  it('替代料判定：参数、档位、描述关键词与料号模糊算替代料，真值、PN 精确与 PN 别名不算', () => {
    expect(substituteSourceOf(cand({ matchSource: 'truth' }))).toBeNull()
    expect(substituteSourceOf(cand({ matchSource: 'pn', scoreBreakdown: { pn: 100 } }))).toBeNull()
    expect(substituteSourceOf(cand({ matchSource: 'pn', scoreBreakdown: { pnAlias: 100 } }))).toBeNull()
    expect(substituteSourceOf(cand({ matchSource: 'pn', scoreBreakdown: { pnFuzzy: 92, algorithm: 'jaro-winkler' } }))).toBe('pn_fuzzy')
    expect(substituteSourceOf(cand({ matchSource: 'precise', scoreBreakdown: { parameterMatch: 85 } }))).toBe('param_match')
    expect(substituteSourceOf(cand({ matchSource: 'gear', scoreBreakdown: { gear: { family: 'resistance' } } }))).toBe('gear')
    expect(substituteSourceOf(cand({ matchSource: 'rule', scoreBreakdown: { descriptor: { typeKeyword: 'diode' } } }))).toBe('descriptor')
    // 后置评分加的键不改变判定：参数候选被真值确认了类别，仍然是替代料
    expect(substituteSourceOf(cand({ matchSource: 'precise', scoreBreakdown: { parameterMatch: 85, truthCategoryConfirmed: true, packageMatch: { bonus: 4 } } }))).toBe('param_match')
    // 来源认不出来时只认明细；明细里也没有替代来源的键就不算（宁可漏标，不误标）
    expect(substituteSourceOf({ matchSource: '', scoreBreakdown: { pnFuzzy: 90 } })).toBe('pn_fuzzy')
    expect(substituteSourceOf({ matchSource: '', scoreBreakdown: { something: 1 } })).toBeNull()
    expect(substituteSourceOf({ matchSource: 'pn', scoreBreakdown: null })).toBeNull()
    expect(substituteSourceOf({})).toBeNull()
    expect(substituteSourceOf({ matchSource: null, scoreBreakdown: undefined })).toBeNull()
    expect(isSubstituteCandidate(cand({ matchSource: 'gear' }))).toBe(true)
    expect(isSubstituteCandidate(cand({ matchSource: 'truth' }))).toBe(false)
    // 一行的首选：只看排第一的候选
    expect(topSubstituteSource([cand({ matchSource: 'precise' }), cand({ matchSource: 'pn', scoreBreakdown: { pn: 100 } })])).toBe('param_match')
    expect(topSubstituteSource([cand({ matchSource: 'pn', scoreBreakdown: { pn: 100 } }), cand({ matchSource: 'precise' })])).toBeNull()
    expect(topSubstituteSource([])).toBeNull()
  })

  it('结构化候选依据准确抽出命中来源、封装、规则、真值与优选制造商', () => {
    const evidence = buildCandidateEvidence(
      cand({
        matchSource: 'precise',
        score: 95,
        scoreBreakdown: {
          parameterMatch: 85,
          matchedParameters: 3,
          effectiveParameters: 3,
          legacyRule: '全关参绝对精准匹配',
          packageMatch: { row: '0603', material: '0603', bonus: 4 },
          ruleHit: { rule: '电阻分类', category: '电阻', bonus: 4 },
          truthCategoryConfirmed: true,
          truthCategory: '电阻',
          truthCategoryBoost: 6,
          preferredManufacturer: { manufacturer: 'YAGEO', bonus: 3 },
        },
      }),
    )
    expect(evidence.map((e) => e.kind)).toEqual(['param_match', 'package', 'classification', 'truth', 'manufacturer'])
    expect(evidence[0].label).toBe('关参一致 3/3')
    expect(evidence[4].label).toBe('优选 YAGEO')
  })

  it('七种未匹配原因按因果顺序精准归因', () => {
    const base: RowDiagnostics = {
      hasPN: false,
      effectiveParamCount: 0,
      minParamRequired: 2,
      hasDescription: false,
      disabledStrategies: [],
      rawCandidateCount: 0,
      droppedByMaterialFilter: 0,
      droppedByMinScore: 0,
      stageHits: {},
    }
    expect(classifyUnmatchedReason(base)).toBe('no_identifiable_fields')
    expect(classifyUnmatchedReason({ ...base, rawCandidateCount: 2, droppedByMaterialFilter: 2 })).toBe('filtered_by_lifecycle')
    expect(classifyUnmatchedReason({ ...base, rawCandidateCount: 2, droppedByMinScore: 2 })).toBe('filtered_by_min_score')
    expect(classifyUnmatchedReason({ ...base, hasPN: true, disabledStrategies: ['pn'] })).toBe('strategy_disabled')
    expect(classifyUnmatchedReason({ ...base, effectiveParamCount: 3, disabledStrategies: ['parameter'] })).toBe('strategy_disabled')
    expect(classifyUnmatchedReason({ ...base, hasPN: true })).toBe('pn_not_in_library')
    expect(classifyUnmatchedReason({ ...base, hasDescription: true, effectiveParamCount: 1 })).toBe('params_insufficient')
    expect(classifyUnmatchedReason({ ...base, hasDescription: true, effectiveParamCount: 3 })).toBe('no_match_found')
  })

  it('未匹配原因：数值参数一项都没有的是「参数不足」，参数个数够也不是「库中无匹配规格」；没给数值参数个数的沿用老口径', () => {
    const base: RowDiagnostics = {
      hasPN: false,
      effectiveParamCount: 2,
      minParamRequired: 2,
      hasDescription: true,
      disabledStrategies: [],
      rawCandidateCount: 0,
      droppedByMaterialFilter: 0,
      droppedByMinScore: 0,
      stageHits: {},
    }
    // 只提取到封装与公差：参数个数到了下限，可数值参数一项都没有，参数匹配不会给候选
    expect(classifyUnmatchedReason({ ...base, valueParamCount: 0 })).toBe('params_insufficient')
    expect(classifyUnmatchedReason({ ...base, valueParamCount: 1 })).toBe('no_match_found')
    // 有料号的行先归到料号
    expect(classifyUnmatchedReason({ ...base, hasPN: true, valueParamCount: 0 })).toBe('pn_not_in_library')
    // 没给数值参数个数的调用方：只看参数个数（引入之前的口径）
    const { valueParamCount: _omitted, ...legacy } = { ...base, valueParamCount: 0 }
    expect(legacy).not.toHaveProperty('valueParamCount')
    expect(classifyUnmatchedReason(legacy)).toBe('no_match_found')
  })
  it('介质的规范写法：不分大小写、去掉分隔符；NP0、NPO、C0G、COG 归成 C0G，别的介质原样', () => {
    expect(dielectricKeyOf(undefined)).toBe('')
    expect(dielectricKeyOf('  ')).toBe('')
    expect(dielectricKeyOf(' x7r ')).toBe('X7R')
    expect(dielectricKeyOf('/X5R/')).toBe('X5R')
    for (const spelling of ['NP0', 'np0', 'NPO', 'C0G', 'c0g', 'COG']) expect(dielectricKeyOf(spelling)).toBe('C0G')
    // 库里记成「没有温度特性」的：不是介质，去掉下划线之后的写法与哪个介质都对不上，匹配器按没记处理
    expect(dielectricKeyOf('no_temp_char')).toBe('NOTEMPCHAR')
  })

  it('可插拔策略管线：主策略去重、无候选时才走回退、过滤归因与自动写入 confidence / evidence', async () => {
    // 场景 1：主策略有命中，回退策略不执行
    let fallbackCalled = false
    const hit = await runStrategyPipeline({
      context: {},
      mainStages: [
        { id: 'pn', run: () => [cand({ material: 'm1', score: 100, matchSource: 'pn', scoreBreakdown: { pn: 100, matchedPN: 'RC10K' } })] },
        { id: 'parameter', run: () => [cand({ material: 'm1', score: 85 }), cand({ material: 'm2', score: 82, scoreBreakdown: { parameterMatch: 82, matchedParameters: 2, effectiveParameters: 3 } })] },
      ],
      fallbackStages: [
        {
          id: 'gear',
          fallback: true,
          run: () => {
            fallbackCalled = true
            return [cand({ material: 'm3', score: 70, matchSource: 'gear' })]
          },
        },
      ],
      minScore: 0,
      limit: 5,
      baseDiagnostics: { hasPN: true, effectiveParamCount: 3, minParamRequired: 2, hasDescription: true, disabledStrategies: [] },
    })
    expect(fallbackCalled).toBe(false)
    expect(hit.candidates).toHaveLength(2)
    expect(hit.topConfidence).toBe('high')
    expect(hit.unmatchedReason).toBeNull()
    // 首选是 PN 精确命中：不是替代料行（第二候选是参数匹配也不算）
    expect(hit.substituteSource).toBeNull()
    expect(hit.candidates[0].scoreBreakdown.confidence).toBe('high')
    expect(Array.isArray(hit.candidates[0].scoreBreakdown.evidence)).toBe(true)

    // 场景 2：主策略召回但全被生命周期过滤掉 → 精准归因 filtered_by_lifecycle
    const filtered = await runStrategyPipeline({
      context: {},
      mainStages: [{ id: 'pn', run: () => [cand({ material: 'eol-1', score: 100, matchSource: 'pn' })] }],
      materialFilter: () => [],
      minScore: 0,
      limit: 5,
      baseDiagnostics: { hasPN: true, effectiveParamCount: 0, minParamRequired: 2, hasDescription: true, disabledStrategies: [] },
    })
    expect(filtered.candidates).toEqual([])
    expect(filtered.topConfidence).toBeNull()
    expect(filtered.unmatchedReason).toBe('filtered_by_lifecycle')
    expect(filtered.substituteSource).toBeNull()
    expect(filtered.diagnostics.droppedByMaterialFilter).toBe(1)

    // 场景 3：主策略为空时触发回退策略，低置信标注
    const fb = await runStrategyPipeline({
      context: {},
      mainStages: [{ id: 'parameter', run: () => [] }],
      fallbackStages: [{ id: 'gear', fallback: true, run: () => [cand({ material: 'g1', score: 72, matchSource: 'gear', scoreBreakdown: { gear: { family: 'resistance', original: '10.1k', snapped: ['10k'] } } })] }],
      minScore: 0,
      limit: 5,
      baseDiagnostics: { hasPN: false, effectiveParamCount: 2, minParamRequired: 2, hasDescription: true, disabledStrategies: [] },
    })
    expect(fb.candidates).toHaveLength(1)
    expect(fb.topConfidence).toBe('low')
    expect(fb.substituteSource).toBe('gear')
    expect(fb.candidates[0].evidence?.[0].kind).toBe('gear')
  })

  it('compareRunOutputs 与 evaluateBenchmarkGate 准确统计逐行差异并拦截匹配率回退', () => {
    const snap = (rowId: string, rowNo: number, topMaterialId: string | null, topScore: number | null, topConfidence: RowMatchSnapshot['topConfidence']): RowMatchSnapshot => ({
      rowId,
      rowNo,
      refdes: `R${rowNo}`,
      description: `desc-${rowNo}`,
      topMaterialId,
      topScore,
      topSource: topMaterialId ? 'precise' : null,
      topConfidence,
      unmatchedReason: topMaterialId ? null : 'no_match_found',
      candidateCount: topMaterialId ? 1 : 0,
    })
    const baseline = [
      snap('r1', 1, 'm1', 92, 'high'),
      snap('r2', 2, 'm2', 88, 'medium'),
      snap('r3', 3, 'm3', 85, 'medium'),
      snap('r4', 4, null, null, null),
    ]
    const candidate = [
      snap('r1', 1, 'm1', 96, 'high'), // score_changed
      snap('r2', 2, 'm9', 90, 'high'), // changed
      snap('r3', 3, null, null, null), // lost
      snap('r4', 4, 'm4', 80, 'medium'), // gained
    ]
    const result = compareRunOutputs(baseline, candidate)
    expect(result.summary.baselineMatched).toBe(3)
    expect(result.summary.candidateMatched).toBe(3)
    expect(result.summary.gained).toBe(1)
    expect(result.summary.lost).toBe(1)
    expect(result.summary.changed).toBe(1)
    expect(result.summary.scoreChanged).toBe(1)
    // 严重度排序：lost → changed → gained → score_changed
    expect(result.diffs.map((d) => d.kind)).toEqual(['lost', 'changed', 'gained', 'score_changed'])
    expect(evaluateBenchmarkGate(result.summary, { maxRateDrop: 0 }).passed).toBe(true)

    // 再测匹配率下降被闸门拦截
    const regressed = compareRunOutputs(baseline, [
      snap('r1', 1, 'm1', 92, 'high'),
      snap('r2', 2, null, null, null),
      snap('r3', 3, null, null, null),
      snap('r4', 4, null, null, null),
    ])
    const gate = evaluateBenchmarkGate(regressed.summary, { maxRateDrop: 0.05 })
    expect(gate.passed).toBe(false)
    expect(gate.reasons[0]).toContain('匹配率下降')
  })
})

describe('耐压的规范写法（voltageKeyOf）', () => {
  it('数值相同就是同一个参数：VDC、VRRM、不带字母的 V 归成一种写法，不分大小写、去掉多余的零', () => {
    for (const spelling of ['100.0000VDC', '100.0000VRRM', '100V', '100.00V', ' 100vdc ', '100 vrrm']) expect(voltageKeyOf(spelling)).toBe('100V')
    expect(voltageKeyOf('3.3000VDC')).toBe('3.3V')
    expect(voltageKeyOf('0500.0000VDC')).toBe('500V')
  })
  it('交流耐压是另一个量：数值相同也不与直流相等', () => {
    for (const spelling of ['275.0000VAC', '275VAC', ' 275vac ']) expect(voltageKeyOf(spelling)).toBe('275VAC')
    expect(voltageKeyOf('275.0000VDC')).not.toBe(voltageKeyOf('275.0000VAC'))
  })
  it('认不出的写法是空串：空值、没记的记号、带词头的写法、不是耐压的文字', () => {
    for (const spelling of [undefined, null, '', '  ', 'no_voltage', 'NO_VOLTAGE', '1.2kV', '100V DC', 'AC220', 'V100', '10.5.1V']) expect(voltageKeyOf(spelling)).toBe('')
  })
  it('与行上的耐压同一种参数的库里写法：两种数字写法 × 直流三种单位；交流只有 VAC；认不出时是空数组', () => {
    expect(voltageSpellingsOf('100.0000VDC')).toEqual(['100.0000VDC', '100VDC', '100.0000VRRM', '100VRRM', '100.0000V', '100V'])
    expect(voltageSpellingsOf('3.3000VRRM')).toEqual(['3.3000VDC', '3.3VDC', '3.3000VRRM', '3.3VRRM', '3.3000V', '3.3V'])
    expect(voltageSpellingsOf('275.0000VAC')).toEqual(['275.0000VAC', '275VAC'])
    expect(voltageSpellingsOf('no_voltage')).toEqual([])
    // 每一种写法算出来的规范写法都与行上的相同
    for (const spelling of voltageSpellingsOf('50.0000VDC')) expect(voltageKeyOf(spelling)).toBe(voltageKeyOf('50.0000VDC'))
  })
})
