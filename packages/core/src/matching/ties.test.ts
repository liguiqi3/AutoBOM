import { describe, expect, it } from 'vitest'

import { runStrategyPipeline, type CoreCandidate } from './index'
import { downgradeConfidence, isTiedCandidate, isTiedGroup, sameSpec, tiedEvidence, tieMembersOf, topScoreGroup } from './ties'

const cand = (override: Partial<CoreCandidate>): CoreCandidate => ({
  material: 'm1',
  rank: 1,
  score: 98,
  matchSource: 'precise',
  reasonSummary: '全关参绝对精准匹配：2/2 个关参一致',
  scoreBreakdown: { legacyRule: '全关参绝对精准匹配' },
  ...override,
})

// 全关参精准匹配、98 分的电阻：公差不同
const resistor = (material: string, tolerance: string, code: string) =>
  cand({
    material,
    scoreBreakdown: {
      legacyRule: '全关参绝对精准匹配',
      spec: { package: '0805', resistance: '33R0', tolerance, power: '0.125W', category: '厚膜贴片电阻器' },
      candidatePN: `X-${material}`,
      tieBreak: { materialCode: code },
    },
  })

// 料号一路的满分命中：matchedPN 是行上写的那只料号，candidatePN 是候选自己的料号；via 是本体精确命中还是别名精确命中
const pnHit = (material: string, rowPN: string, ownPN: string, via: 'pn' | 'pnAlias' = 'pn') =>
  cand({
    material,
    score: 100,
    matchSource: 'pn',
    reasonSummary: via === 'pn' ? `PN匹配结果：制造商 PN 精确匹配 ${rowPN}` : `PN匹配结果：制造商 PN 别名精确匹配 ${rowPN}`,
    scoreBreakdown: { [via]: 100, matchedPN: rowPN, candidatePN: ownPN },
  })
// 料号的模糊命中：score 是相似度，sourcePN 是行上写的那只料号，matchedPN 是库里像它的那只
const pnFuzzy = (material: string, rowPN: string, similarity: number) =>
  cand({
    material,
    score: similarity,
    matchSource: 'pn',
    reasonSummary: `PN匹配结果：制造商 PN 模糊匹配 ${rowPN} -> X，相似度 ${similarity}%`,
    scoreBreakdown: { pnFuzzy: similarity, sourcePN: rowPN, matchedPN: `X-${material}`, candidatePN: `X-${material}` },
  })

const run = (candidates: CoreCandidate[], limit = 5) =>
  runStrategyPipeline({
    context: undefined,
    mainStages: [{ id: 'parameter', run: () => candidates }],
    minScore: 0,
    limit,
    baseDiagnostics: { hasPN: false, effectiveParamCount: 2, minParamRequired: 2, hasDescription: true, disabledStrategies: [] },
  })

describe('并列候选：同分且规格不同的才降置信（ties）', () => {
  it('两只候选是不是同一个规格：参数记录逐项比，没有参数记录时比料号', () => {
    const base = { package: '0603 ', resistance: '10k', category: '厚膜贴片电阻器' }
    // 键的顺序、值两头的空白与大小写都不影响
    expect(sameSpec(cand({ scoreBreakdown: { spec: base } }), cand({ scoreBreakdown: { spec: { resistance: '10K', category: ' 厚膜贴片电阻器', package: '0603' } } }))).toBe(true)
    // 只差一项就不是同一个规格
    expect(sameSpec(cand({ scoreBreakdown: { spec: base } }), cand({ scoreBreakdown: { spec: { ...base, tolerance: 'F' } } }))).toBe(false)
    expect(
      sameSpec(
        cand({ scoreBreakdown: { spec: base } }),
        cand({ scoreBreakdown: { spec: { ...base, temperature: 'x7r' } } }),
      ),
    ).toBe(false)
    // NP0 与 C0G 是同一种介质：只是这两种写法不同的两只电容算同一个规格；X7R 与 X5R 不是
    const capacitor = { package: '0402', capacitance: '100nF', voltage: '50V', tolerance: 'J', category: '贴片陶瓷电容器' }
    expect(sameSpec(cand({ scoreBreakdown: { spec: { ...capacitor, temperature: 'NP0' } } }), cand({ scoreBreakdown: { spec: { ...capacitor, temperature: ' c0g ' } } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { spec: { ...capacitor, temperature: 'X7R' } } }), cand({ scoreBreakdown: { spec: { ...capacitor, temperature: 'X5R' } } }))).toBe(false)
    // 耐压按规范写法比：库里记 VDC 与记 VRRM 是同一种耐压；交流与直流数值相同也不是同一种
    const diode = { category: '整流二极管', package: 'DO-41', voltage: '100.0000VDC' }
    expect(sameSpec(cand({ scoreBreakdown: { spec: diode } }), cand({ scoreBreakdown: { spec: { ...diode, voltage: '100.0000VRRM' } } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { spec: diode } }), cand({ scoreBreakdown: { spec: { ...diode, voltage: '100V' } } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { spec: diode } }), cand({ scoreBreakdown: { spec: { ...diode, voltage: '100.0000VAC' } } }))).toBe(false)
    expect(sameSpec(cand({ scoreBreakdown: { spec: diode } }), cand({ scoreBreakdown: { spec: { ...diode, voltage: '200.0000VRRM' } } }))).toBe(false)
    // 认不出的写法（no_voltage 这类「没记」的记号）照原文比：记了「没记」的与没写这一项的不是同一个规格（与引入耐压规范写法之前一致）
    expect(sameSpec(cand({ scoreBreakdown: { spec: { ...diode, voltage: 'no_voltage' } } }), cand({ scoreBreakdown: { spec: { ...diode, voltage: 'NO_VOLTAGE' } } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { spec: { ...diode, voltage: 'no_voltage' } } }), cand({ scoreBreakdown: { spec: { package: 'DO-41', category: '整流二极管' } } }))).toBe(false)
    // 一边有参数记录、另一边只有料号（料号命中的候选不带参数记录）：比料号。分隔符与大小写不算差别
    expect(sameSpec(cand({ scoreBreakdown: { spec: base, candidatePN: 'RC0603FR-0710KL' } }), cand({ scoreBreakdown: { candidatePN: 'rc0603fr0710kl' } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { spec: base, candidatePN: 'RC0603FR-0710KL' } }), cand({ scoreBreakdown: { candidatePN: 'RC0603JR-0710KL' } }))).toBe(false)
    // 两边都没有参数记录：同一只料号（重复建档）是同一个规格，本体的料号与别名指向的另一只料不是
    expect(sameSpec(cand({ scoreBreakdown: { candidatePN: 'BC847C' } }), cand({ scoreBreakdown: { candidatePN: 'BC847 C' } }))).toBe(true)
    expect(sameSpec(cand({ scoreBreakdown: { candidatePN: 'CC0603KRX7R9BB104' } }), cand({ scoreBreakdown: { candidatePN: '0603B104K500CT' } }))).toBe(false)
    // 一边的料号是空的、两样都比不了：按不是同一个规格处理（宁可多让人看一眼）
    expect(sameSpec(cand({ scoreBreakdown: { spec: base } }), cand({ scoreBreakdown: {} }))).toBe(false)
    expect(sameSpec(cand({ scoreBreakdown: {} }), cand({ scoreBreakdown: {} }))).toBe(false)
  })

  it('一组同分的候选算不算并列：不止一只、首选不是真值表指定的物料、组里有规格不同的', () => {
    const a = resistor('a', 'F', 'RES-F')
    const b = resistor('b', 'F', 'RES-F2')
    const c = resistor('c', 'J', 'RES-J')
    // 只有一只候选
    expect(isTiedGroup(topScoreGroup([a]))).toBe(false)
    // 同规格（不同厂家的同规格料、重复建档）：可以互换，不算并列
    expect(isTiedGroup(topScoreGroup([a, b]))).toBe(false)
    // 组里有一只规格不同就算
    expect(isTiedGroup(topScoreGroup([a, b, c]))).toBe(true)
    expect(isTiedGroup(topScoreGroup([a, c]))).toBe(true)
    // 分数不同的不进这一组：首选高一分就不是并列
    expect(isTiedGroup(topScoreGroup([a, { ...c, score: 97 }]))).toBe(false)
    // 首选是真值表指定的物料：客户历史确认过的结论，别的候选同分也不算并列
    const truth = cand({ material: 'truth', score: 96, matchSource: 'truth', scoreBreakdown: { truth: 96, signature: '客户|^R1$|电阻|0603' } })
    expect(isTiedGroup(topScoreGroup([truth, { ...c, score: 96 }]))).toBe(false)
    // 真值表指定的物料排在后面、与别的候选同分：那一只首选照常并列
    expect(isTiedGroup(topScoreGroup([{ ...c, score: 96 }, truth]))).toBe(true)
    // 行上写了多只料号、各自都满分命中（客户在表里列了可以互换的几只料）：不算并列，谁排前面照既定顺序
    const ownA = pnHit('a', 'PN-A', 'PART-A')
    const ownB = pnHit('b', 'PN-B', 'PART-B')
    expect(isTiedGroup(topScoreGroup([ownA, ownB]))).toBe(false)
    expect(isTiedGroup(topScoreGroup([ownA, ownB, pnHit('c', 'PN-C', 'PART-C')]))).toBe(false)
    expect(isTiedGroup(topScoreGroup([ownA, pnHit('b', 'PN-B', 'PART-B', 'pnAlias')]))).toBe(false)
    // 写法不同、去掉之后一模一样的模糊命中（库里的料号多一段后缀）也是行上那只料号的命中
    expect(isTiedGroup(topScoreGroup([ownA, pnFuzzy('b', 'PN-B', 100)]))).toBe(false)
    // 同一只料号被两只物料认领（本体与别名）：行上只写了这一只料，哪只是对的说不好，照样算并列
    expect(isTiedGroup(topScoreGroup([ownA, pnHit('d', 'PN-A', 'PART-D', 'pnAlias')]))).toBe(true)
    // 同分的一组里除了别的料号的命中，还有认领首选那只料号的：照样算并列
    expect(isTiedGroup(topScoreGroup([ownA, ownB, pnHit('d', 'PN-A', 'PART-D', 'pnAlias')]))).toBe(true)
    // 两只都只是像（相似度不到满分）：行上写了两只料也说不好库里哪只是对的，算并列
    expect(isTiedGroup(topScoreGroup([pnFuzzy('a', 'PN-A', 98), pnFuzzy('b', 'PN-B', 98)]))).toBe(true)
    // 首选不是料号的满分命中（参数匹配得了满分），另一只是行上料号的精确命中：说不好哪个对，算并列
    expect(isTiedGroup(topScoreGroup([{ ...resistor('a', 'F', 'RES-F'), score: 100 }, ownB]))).toBe(true)
    // 首选是行上料号的命中、另一只是参数匹配的满分候选：同样算并列
    expect(isTiedGroup(topScoreGroup([ownA, { ...resistor('a', 'F', 'RES-F'), score: 100 }]))).toBe(true)
    // 没有候选
    expect(isTiedGroup(topScoreGroup([]))).toBe(false)
  })

  it('置信降一级：高 → 中，中 → 低，低还是低', () => {
    expect(downgradeConfidence('high')).toBe('medium')
    expect(downgradeConfidence('medium')).toBe('low')
    expect(downgradeConfidence('low')).toBe('low')
  })

  it('并列的依据：文字是「并列」，补充信息只列规格不同的那几只的物料编码', () => {
    const a = resistor('a', 'F', 'RES-F')
    const b = resistor('b', 'F', 'RES-F2')
    const c = resistor('c', 'J', 'RES-J')
    const members = tieMembersOf(a, [a, b, c])
    expect(members.map((member) => [member.material, member.sameSpec])).toEqual([
      ['b', true],
      ['c', false],
    ])
    expect(members[1]).toMatchObject({ rank: 1, score: 98, code: 'RES-J', candidatePN: 'X-c' })
    expect(tiedEvidence(members)).toEqual({ kind: 'tied', label: '并列', detail: 'RES-J' })
    // 同分的那一组规格都一样时没有规格不同的候选可列（这一组本来也不会被标成并列）
    expect(tiedEvidence(tieMembersOf(a, [a, b]))).toEqual({ kind: 'tied', label: '并列' })
  })
})

describe('策略管线里的并列：置信、依据与得分明细', () => {
  it('首选与规格不同的候选同分：这一组都降一级，依据里写明并列，得分明细记下同分的其它候选', async () => {
    const a = resistor('a', 'F', 'RES-F')
    const b = resistor('b', 'F', 'RES-F2')
    const c = resistor('c', 'J', 'RES-J')
    const d = cand({ material: 'd', score: 95 })
    const result = await run([a, b, c, d])
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('medium')
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['medium', 'medium', 'medium', 'high'])
    // 同分的三只都带并列的依据与同分的其它候选；分数不同那只不带
    for (const candidate of result.candidates.slice(0, 3)) {
      expect(candidate.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: candidate.material === 'c' ? 'RES-F, RES-F2' : 'RES-J' })
      expect(candidate.scoreBreakdown.confidence).toBe('medium')
      expect(isTiedCandidate(candidate)).toBe(true)
      expect((candidate.scoreBreakdown.tiedWith as unknown[]).map((member) => (member as { material: string }).material).sort()).toEqual(['a', 'b', 'c'].filter((material) => material !== candidate.material).sort())
    }
    const top = result.candidates[0]
    expect((top.scoreBreakdown.tiedWith as Array<{ material: string; sameSpec: boolean; rank: number; score: number }>)).toEqual([
      { material: 'b', rank: 2, score: 98, code: 'RES-F2', candidatePN: 'X-b', sameSpec: true },
      { material: 'c', rank: 3, score: 98, code: 'RES-J', candidatePN: 'X-c', sameSpec: false },
    ])
    expect(result.candidates[3].evidence?.some((item) => item.kind === 'tied')).toBe(false)
    expect(result.candidates[3].scoreBreakdown.tiedWith).toBeUndefined()
  })

  it('同分的候选规格都一样（不同厂家的同规格料）：不算并列，置信与依据不变', async () => {
    const result = await run([resistor('a', 'F', 'RES-F'), resistor('b', 'F', 'RES-F2'), resistor('c', 'F', 'RES-F3')])
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['high', 'high', 'high'])
    expect(result.candidates.every((candidate) => !isTiedCandidate(candidate) && candidate.scoreBreakdown.tiedWith === undefined)).toBe(true)
    // 并列的依据一项都不加
    expect(result.candidates[0].evidence?.some((item) => item.kind === 'tied')).toBe(false)
  })

  it('与首选同分、规格不同的候选被数量上限截掉时，这一行照样算并列', async () => {
    const result = await run([resistor('a', 'F', 'RES-F'), resistor('c', 'J', 'RES-J')], 1)
    expect(result.candidates).toHaveLength(1)
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('medium')
    // 依据里指明是哪一只，哪怕它不在这一行的候选列表里
    expect(result.candidates[0].evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'RES-J' })
    expect((result.candidates[0].scoreBreakdown.tiedWith as Array<{ material: string; rank: number }>)[0]).toMatchObject({ material: 'c', rank: 2 })
  })

  it('行上写了多只料号、各自都精确命中：不算并列，置信不降，不加并列的依据', async () => {
    const result = await run([pnHit('a', 'PN-A', 'PART-A'), pnHit('b', 'PN-B', 'PART-B'), resistor('c', 'J', 'RES-J')])
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['high', 'high', 'high'])
    expect(result.candidates.every((candidate) => !isTiedCandidate(candidate) && candidate.evidence?.every((item) => item.kind !== 'tied'))).toBe(true)
    // 同一只料号被两只物料认领（本体与别名）：降置信
    const claimed = await run([pnHit('a', 'PN-A', 'PART-A'), pnHit('d', 'PN-A', 'PART-D', 'pnAlias')])
    expect(claimed.topTied).toBe(true)
    expect(claimed.topConfidence).toBe('medium')
    expect(claimed.candidates[0].evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'PART-D' })
  })

  it('中置信降到低置信，低置信还是低置信；首选是真值表指定的物料时不降', async () => {
    // 相对精准匹配 80 分：中置信
    const partial = (material: string, resistance: string) =>
      cand({ material, score: 80, scoreBreakdown: { legacyRule: '非全关参相对精准匹配', spec: { package: '0402', resistance } } })
    const lowered = await run([partial('a', '1k'), partial('b', '2k')])
    expect(lowered.topConfidence).toBe('low')
    expect(lowered.candidates.map((candidate) => candidate.confidence)).toEqual(['low', 'low'])
    // 描述关键词匹配 66 分：低置信
    const rule = (material: string) => cand({ material, score: 66, matchSource: 'rule', scoreBreakdown: {} })
    const kept = await run([rule('a'), rule('b')])
    expect(kept.topConfidence).toBe('low')
    expect(kept.topTied).toBe(true)
    // 真值表指定的物料排第一：不降
    const truth = cand({ material: 'truth', score: 96, matchSource: 'truth', scoreBreakdown: { truth: 96 } })
    const exempt = await run([truth, cand({ material: 'x', score: 96, matchSource: 'pn', scoreBreakdown: { pnAlias: 96, candidatePN: 'X' } })])
    expect(exempt.topTied).toBe(false)
    expect(exempt.topConfidence).toBe('high')
    expect(exempt.candidates.every((candidate) => !isTiedCandidate(candidate))).toBe(true)
    // 只有一只候选
    const single = await run([resistor('a', 'F', 'RES-F')])
    expect(single.topTied).toBe(false)
    expect(single.topConfidence).toBe('high')
  })

  it('加分改了分数之后按最终分数重排：排第一的是分数最高的那一只，并列按重排之后的第一名算，同分的保持交上来的先后', async () => {
    // 料号一路按相似度交上来：a 97 分、b 95 分、c 93 分；封装的加分只给 b、c
    const fuzzy = (material: string, similarity: number) =>
      cand({ material, score: similarity, matchSource: 'pn', reasonSummary: `PN匹配结果：制造商 PN 模糊匹配 X -> X-${material}`, scoreBreakdown: { pnFuzzy: similarity, candidatePN: `X-${material}` } })
    const runWithBonus = (candidates: CoreCandidate[], bonus: Record<string, number>, limit = 5) =>
      runStrategyPipeline({
        context: undefined,
        mainStages: [{ id: 'pn', run: () => candidates }],
        postScore: (list) => list.map((candidate) => (bonus[candidate.material] === undefined ? candidate : { ...candidate, score: Math.min(99, candidate.score + (bonus[candidate.material] as number)) })),
        minScore: 0,
        limit,
        baseDiagnostics: { hasPN: true, effectiveParamCount: 0, minParamRequired: 2, hasDescription: false, disabledStrategies: [] },
      })
    // 加分之后 b、c 都是 99 分（封顶），a 还是 97 分：排在第一的是 b，它与 c 同分、料号不同，算并列
    const capped = await runWithBonus([fuzzy('a', 97), fuzzy('b', 95), fuzzy('c', 93)], { b: 6, c: 6 })
    expect(capped.candidates.map((candidate) => [candidate.material, candidate.score, candidate.rank])).toEqual([
      ['b', 99, 1],
      ['c', 99, 2],
      ['a', 97, 3],
    ])
    // 料号模糊命中的置信按它自己的相似度算，封装的加分不抬它：不到 100% 的都是中置信；b、c 并列，再各降一级
    expect(capped.topTied).toBe(true)
    expect(capped.topConfidence).toBe('low')
    expect(capped.candidates.map((candidate) => candidate.confidence)).toEqual(['low', 'low', 'medium'])
    expect(capped.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'X-c' })
    // 只有 b 加了分：排在第一的是 b，后面两只同分但不是第一名那一组，这一行不算并列
    const single = await runWithBonus([fuzzy('a', 97), fuzzy('b', 95), fuzzy('c', 93)], { b: 6 })
    expect(single.candidates.map((candidate) => [candidate.material, candidate.score, candidate.rank])).toEqual([
      ['b', 99, 1],
      ['a', 97, 2],
      ['c', 93, 3],
    ])
    expect(single.topTied).toBe(false)
    // 加分之后是 99 分，置信还是按相似度 95% 算：中置信
    expect(single.topConfidence).toBe('medium')
    // 最终分数相同的保持交上来的先后
    const kept = await runWithBonus([fuzzy('a', 97), fuzzy('b', 97), fuzzy('c', 97)], { c: 0 })
    expect(kept.candidates.map((candidate) => candidate.material)).toEqual(['a', 'b', 'c'])
    // 最低得分门槛与数量上限都在重排之后算
    const limited = await runWithBonus([fuzzy('a', 97), fuzzy('b', 95), fuzzy('c', 93)], { b: 6, c: 6 }, 1)
    expect(limited.candidates.map((candidate) => candidate.material)).toEqual(['b'])
    expect(limited.topTied).toBe(true)
  })
})
