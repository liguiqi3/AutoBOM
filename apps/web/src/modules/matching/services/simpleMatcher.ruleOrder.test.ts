import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics, loadRuleBundle } from './simpleMatcher'

// 分类规则加分的口径：与同优先级下的先后无关（路线图第一组「分类规则同优先级的先后」）。
// 用替身 payload 走完整的 findCandidatesWithDiagnostics 与 loadRuleBundle：替身按给定的顺序返回文档，
// 模拟数据库对同优先级的规则先后不确定
type Doc = Record<string, unknown>
// 一条分类规则：顶层带着规则包里要用的那几项
type RuleDoc = Doc & { id: string; name: string; category: string; priority: number }

const matches = (doc: Doc, where?: Where): boolean => {
  if (!where) return true
  const clauses = where as Record<string, unknown>
  // 物料库的范围条件（{ library: … }，匹配引擎给每次物料查询都带上，见 services/catalog.ts）恒真：替身里的样例数据没有库这一列
  if (Object.keys(clauses).length === 1 && 'library' in clauses) return true
  if (Array.isArray(clauses.and)) return (clauses.and as Where[]).every((clause) => matches(doc, clause))
  if (Array.isArray(clauses.or)) return (clauses.or as Where[]).some((clause) => matches(doc, clause))
  const [[field, condition]] = Object.entries(clauses)
  const [[operator, value]] = Object.entries(condition as Record<string, unknown>)
  if (operator === 'equals') return String(doc[field] ?? '') === String(value)
  if (operator === 'contains') return String(doc[field] ?? '').includes(String(value ?? ''))
  if (operator === 'in') return (Array.isArray(value) ? value : [value]).map(String).includes(String(doc[field]))
  return false
}

const buildPayload = (collections: Record<string, Doc[]>) => {
  const find = vi.fn(async (args: { collection: string; where?: Where }) => ({
    docs: (collections[args.collection] || []).filter((doc) => matches(doc, args.where)),
  }))
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, calls: find.mock }
}

// 替身上查过哪些集合（按先后）
const collectionsQueried = (calls: { calls: unknown[][] }) => calls.calls.map(([args]) => String((args as { collection?: string }).collection ?? ''))

// 物料库里的物料：封装故意与行上的不同，这样只有分类规则会加分
const material = (id: string, fields: Partial<Doc> = {}): Doc => ({
  id,
  materialCode: `C-${id}`,
  normalizedName: `${id} 的名称`,
  manufacturer: '示例电子',
  manufacturerPN: `PN-${id}`,
  category: '厚膜贴片电阻器',
  defaultPackage: '0603',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: 1,
  ...fields,
})

// 物料库里的一条参数记录；material 是关联出来的物料（匹配器从它上面取物料编码与料号）
const parameter = (id: string, owner: Doc, fields: Partial<Doc> = {}): Doc => ({
  id: `p-${id}`,
  material: owner,
  category: '厚膜贴片电阻器',
  package: '0805',
  packageKey: '0805',
  resistance: '33.000000R',
  tolerance: 'F',
  power: '0.125000W',
  ...fields,
})

// 一行没有料号的电阻：类别、封装、阻值、功率，没有公差
const resistorRow = () => ({
  packageRaw: '0805',
  description: '贴片电阻 33Ω 0805',
  normalizedData: { parameterHints: { category: '电阻类', package: '0805', resistance: '33.000000R', power: '0.125000W' }, manufacturerPNs: [] },
})

// 一条分类规则。库里的文档把输出类别记在 outputs.category 里（loadRuleBundle 读它，缺省时用规则的名称）；
// 顶层再放一份 category，直接当规则包里的规则用
const rule = (id: string, name: string, priority: number, category: string = name): RuleDoc => ({
  id,
  name,
  priority,
  category,
  enabled: true,
  ruleVersion: 'version-1',
  outputs: { category },
})

// 三项关参一致加类别加分是 93 分；分类规则再加 4 分
const BASE_SCORE = 93
const RULE_BONUS = 4

// 一行电阻配上给定的分类规则，走完整的匹配
const matchWith = async (classification: RuleDoc[]) => {
  const owner = material('res')
  const payload = buildPayload({ materials: [owner], 'material-parameters': [parameter('res', owner)] }).payload
  return findCandidatesWithDiagnostics(payload, resistorRow(), { rules: { classification, packageAliases: new Map() } })
}

describe('分类规则的加分与同优先级下的先后无关', () => {
  it('与行类别相符的规则里只要有一条与物料的类别相符就加分：对不上的那条排在前面也不挡住它', async () => {
    // 「电阻类本地SMT封装库」与「电阻」同优先级，都与行类别「电阻类」相符；只有「电阻」与物料的类别「厚膜贴片电阻器」对得上
    const libraryFirst = rule('rule-a', '电阻类本地SMT封装库', 10)
    const resistor = rule('rule-b', '电阻', 10)
    for (const classification of [
      [libraryFirst, resistor],
      [resistor, libraryFirst],
    ]) {
      const result = await matchWith(classification)
      expect(result.candidates).toHaveLength(1)
      expect(result.candidates[0]?.score).toBe(BASE_SCORE + RULE_BONUS)
      expect(result.candidates[0]?.scoreBreakdown.ruleHit).toEqual({ ruleId: 'rule-b', rule: '电阻', category: '电阻', bonus: RULE_BONUS })
      expect(result.candidates[0]?.evidence).toContainEqual({ kind: 'classification', label: '规则 电阻', scoreDelta: RULE_BONUS })
    }
  })

  it('几条都对得上时依据里记的是规则包里排在最前面的那一条，与取回来的先后无关', async () => {
    // 三条规则的输出类别都是「电阻」，都对得上：优先级小的在前，同优先级按名称
    const later = rule('rule-20', 'C 规则', 20, '电阻')
    const byName = rule('rule-11', 'B 规则', 10, '电阻')
    const first = rule('rule-10', 'A 规则', 10, '电阻')
    for (const docs of [
      [later, byName, first],
      [first, byName, later],
      [byName, later, first],
    ]) {
      // 经 loadRuleBundle 取规则包：先后是它排定的
      const owner = material('res')
      const { payload } = buildPayload({ materials: [owner], 'material-parameters': [parameter('res', owner)], 'classification-rules': docs, 'package-rules': [] })
      const result = await findCandidatesWithDiagnostics(payload, resistorRow(), { rules: await loadRuleBundle(payload, 'version-1') })
      expect(result.candidates[0]?.score).toBe(BASE_SCORE + RULE_BONUS)
      expect(result.candidates[0]?.scoreBreakdown.ruleHit).toEqual({ ruleId: 'rule-10', rule: 'A 规则', category: '电阻', bonus: RULE_BONUS })
    }
  })

  it('与行类别相符的规则没有一条与物料的类别对得上时不加分', async () => {
    // 参数记录是电阻的规格，物料的类别却记成了电容：规则「电阻」与行类别相符，与物料的类别对不上
    const owner = material('cap', { category: '贴片陶瓷电容器' })
    const payload = buildPayload({ materials: [owner], 'material-parameters': [parameter('cap', owner)] }).payload
    const result = await findCandidatesWithDiagnostics(payload, resistorRow(), {
      rules: { classification: [rule('rule-b', '电阻', 10)], packageAliases: new Map() },
    })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]?.score).toBe(BASE_SCORE)
    expect(result.candidates[0]?.scoreBreakdown.ruleHit).toBeUndefined()
  })

  it('规则包里的先后是排定的：优先级小的在前，同优先级按名称、再按编号', async () => {
    // 同优先级下名称的先后与编号的先后不一样（「电阻」在「电阻类本地SMT封装库」之前，编号却是大的在前）
    const docs = [
      rule('id-9', '电阻', 10),
      rule('id-3', '电阻类本地SMT封装库', 10),
      rule('id-1', '电容', 5),
      rule('id-7', '电阻', 10),
      { id: 'id-2', name: '电感', category: '电感', priority: 10, enabled: false, ruleVersion: 'version-1' },
    ]
    const ids = async (order: Doc[]) => {
      const { payload } = buildPayload({ 'classification-rules': order, 'package-rules': [] })
      return (await loadRuleBundle(payload, 'version-1')).classification.map((item) => item.id)
    }
    // 停用的规则不进规则包；两条「电阻」同优先级、同名称，按编号
    const expected = ['id-1', 'id-7', 'id-9', 'id-3']
    expect(await ids(docs)).toEqual(expected)
    expect(await ids([...docs].reverse())).toEqual(expected)
    expect(await ids([docs[3], docs[0], docs[1], docs[2], docs[4]])).toEqual(expected)
  })

  it('行类别与哪条规则都对不上、又没有真值与封装规则时：不去查物料，分数不变', async () => {
    const owner = material('res')
    const { payload, calls } = buildPayload({ materials: [owner], 'material-parameters': [parameter('res', owner)] })
    const result = await findCandidatesWithDiagnostics(payload, resistorRow(), {
      rules: { classification: [rule('rule-c', '电容', 10)], packageAliases: new Map() },
    })
    expect(result.candidates[0]?.score).toBe(BASE_SCORE)
    expect(collectionsQueried(calls)).not.toContain('materials')
    // 有规则与行类别相符时才去查物料（加分要看物料的类别）
    await findCandidatesWithDiagnostics(payload, resistorRow(), {
      rules: { classification: [rule('rule-b', '电阻', 10)], packageAliases: new Map() },
    })
    expect(collectionsQueried(calls)).toContain('materials')
  })

  it('同样内容的两个规则版本、取回来的先后不同：候选的分数、顺序与依据完全一样', async () => {
    const owner = material('res')
    const collections = { materials: [owner], 'material-parameters': [parameter('res', owner)], 'package-rules': [] }
    // 两个版本里各有一条与物料类别对不上的规则和一条对得上的，同优先级；取回来的先后正相反
    const baseline = [rule('base-a', '电阻类本地SMT封装库', 10), rule('base-b', '电阻', 10)]
    const draft = [rule('draft-b', '电阻', 10), rule('draft-a', '电阻类本地SMT封装库', 10)]
    const run = async (version: string, classification: RuleDoc[]) => {
      const { payload } = buildPayload({ ...collections, 'classification-rules': classification.map((item) => ({ ...item, ruleVersion: version })) })
      const result = await findCandidatesWithDiagnostics(payload, resistorRow(), { rules: await loadRuleBundle(payload, version) })
      const hit = result.candidates[0]?.scoreBreakdown.ruleHit as { ruleId: string } | undefined
      return {
        candidates: result.candidates.map((candidate) => ({ material: candidate.material, score: candidate.score, confidence: candidate.confidence, evidence: candidate.evidence })),
        ruleId: hit?.ruleId,
      }
    }
    const fromBaseline = await run('baseline', baseline)
    const fromDraft = await run('draft', draft)
    expect(fromDraft.candidates).toEqual(fromBaseline.candidates)
    expect(fromBaseline.candidates[0]?.score).toBe(BASE_SCORE + RULE_BONUS)
    // 规则编号各是各的：依据里记下的命中规则指向各自版本里的那一条
    expect(fromBaseline.ruleId).toBe('base-b')
    expect(fromDraft.ruleId).toBe('draft-b')
  })
})
