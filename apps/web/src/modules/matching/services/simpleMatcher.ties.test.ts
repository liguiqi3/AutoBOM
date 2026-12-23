import { packageKeyOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

// 并列候选在匹配器这一侧的口径：候选的得分明细里带上规格（物料库参数记录的全部字段）与它自己的料号，
// 管线据此判断「同分的候选是不是同一个规格」。用替身 payload 走完整的 findCandidatesWithDiagnostics，
// 替身实现物料、物料参数、别名三个集合上的查询（等于、包含、在……之内，and / or 组合）
type Doc = Record<string, unknown>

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
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload }
}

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

// 物料库里的一条参数记录；material 是关联出来物料（匹配器从它上面取物料编码与料号）。
// 封装键照库里的样子另存一份（packageKey），没有特意指定时按封装算出来
const parameter = (id: string, owner: Doc, fields: Partial<Doc>): Doc => {
  const doc: Doc = {
    id: `p-${id}`,
    material: owner,
    category: '厚膜贴片电阻器',
    package: '0805',
    resistance: '33.000000R',
    tolerance: 'F',
    power: '0.125000W',
    ...fields,
  }
  return { packageKey: packageKeyOf(doc.package), ...doc }
}

// 一行没有料号的电阻：类别、封装、阻值、功率，没有公差——公差不同的料都能匹配上
const resistorHints = { category: '电阻类', package: '0805', resistance: '33.000000R', power: '0.125000W' }
const paramRow = (hints: Record<string, string>, manufacturerPN = '') => ({
  manufacturerPN,
  packageRaw: hints.package,
  description: '贴片电阻 33Ω 0805',
  normalizedData: { parameterHints: hints, manufacturerPNs: manufacturerPN ? [manufacturerPN] : [] },
})
const pnRow = (manufacturerPN: string) => ({ manufacturerPN, normalizedData: { manufacturerPNs: [manufacturerPN] } })

describe('并列候选：同分的候选规格不同才算并列', () => {
  it('公差不同的两只电阻同分：算并列，置信降一级，依据里写明并列的是哪一只', async () => {
    const a = material('res-f')
    const b = material('res-j')
    const { payload } = buildPayload({
      'material-parameters': [parameter('f', a, { tolerance: 'F' }), parameter('j', b, { tolerance: 'J', temperature: 'X7R' })],
    })
    const result = await findCandidatesWithDiagnostics(payload, paramRow(resistorHints))
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('medium')
    expect(result.candidates.map((candidate) => [candidate.material, candidate.confidence])).toEqual([
      ['res-f', 'medium'],
      ['res-j', 'medium'],
    ])
    // 候选的规格是参数记录的全部字段（空的不要），另带它自己的料号
    expect(result.candidates[0]?.scoreBreakdown.spec).toEqual({
      category: '厚膜贴片电阻器',
      package: '0805',
      resistance: '33.000000R',
      tolerance: 'F',
      power: '0.125000W',
    })
    expect(result.candidates[0]?.scoreBreakdown.candidatePN).toBe('PN-res-f')
    expect(result.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-res-j' })
    expect(result.candidates[0]?.scoreBreakdown.tiedWith).toEqual([
      expect.objectContaining({ material: 'res-j', rank: 2, score: 93, code: 'C-res-j', candidatePN: 'PN-res-j', sameSpec: false }),
    ])
    // 另一只同分的候选同样标成并列
    expect(result.candidates[1]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-res-f' })
  })

  it('同规格、不同厂家的两只料同分：可以互换，不算并列，置信不变', async () => {
    const a = material('res-a', { manufacturer: '甲' })
    const b = material('res-b', { manufacturer: '乙', materialCode: 'C-res-b' })
    const { payload } = buildPayload({
      'material-parameters': [parameter('a', a, {}), parameter('b', b, { temperature: ' ' })],
    })
    const result = await findCandidatesWithDiagnostics(payload, paramRow(resistorHints))
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['high', 'high'])
    expect(result.candidates.every((candidate) => !candidate.evidence?.some((item) => item.kind === 'tied'))).toBe(true)
  })

  it('封装只差写法的不算并列：规则里的封装别名归一后是同一个封装，或者只差连字符；封装确实不同才算', async () => {
    const a = material('res-a')
    const b = material('res-b')
    // 行上的封装写法库里没有（认不出、整格照留的写法，键里带着注记）：精确与放宽的查询都查不到，去掉封装再查
    const hints = { category: '电阻类', package: 'SOT-323（行上的写法）', resistance: '33.000000R', tolerance: 'F' }
    const run = (left: string, right: string, aliases?: [string, string][]) => {
      const collections = {
        'material-parameters': [parameter('a', a, { package: left, power: undefined }), parameter('b', b, { package: right, power: undefined })],
      }
      return findCandidatesWithDiagnostics(buildPayload(collections).payload, paramRow(hints), {
        rules: { classification: [], packageAliases: new Map(aliases ?? []) },
      })
    }
    const specPackage = (candidate: (typeof spelling.candidates)[number]) =>
      (candidate.scoreBreakdown.spec as { package?: string } | undefined)?.package
    // 只差一个连字符：封装键相同，是同一个封装
    const spelling = await run('SOT-235', 'SOT235')
    expect(spelling.candidates).toHaveLength(2)
    expect(spelling.topTied).toBe(false)
    expect(spelling.candidates.map(specPackage)).toEqual(['SOT235', 'SOT235'])
    // 两个词、规则里用别名归成一个封装：规格里的封装取规范键，不算并列
    const aliased = await run('SOT-23', 'TO-236AB', [['SOT-23', 'SOT-23'], ['TO-236AB', 'SOT-23']])
    expect(aliased.topTied).toBe(false)
    expect(aliased.candidates.map(specPackage)).toEqual(['SOT23', 'SOT23'])
    // 同样两只、没有别名：封装确实不同，算并列
    const plain = await run('SOT-23', 'TO-236AB')
    expect(plain.candidates).toHaveLength(2)
    expect(plain.topTied).toBe(true)
    // 封装不同的两只（SOT-23 与 SOT-89）：算并列
    const different = await run('SOT-23', 'SOT-89')
    expect(different.topTied).toBe(true)
  })

  it('同一只料号重复建档、同分：是同一只料，不算并列', async () => {
    const { payload } = buildPayload({
      materials: [material('one', { manufacturerPN: 'BC847C' }), material('two', { manufacturerPN: 'BC847C', materialCode: 'C-two', libraryOrder: 2 })],
    })
    const result = await findCandidatesWithDiagnostics(payload, pnRow('BC847C'))
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['one', 'two'])
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
  })

  it('本体的料号与别名指向的另一只料同分：不是同一只料，算并列', async () => {
    const own = material('own', { manufacturerPN: 'CC0603KRX7R9BB104' })
    // 别名指向的物料：库里没有它的库序（决胜时排在后面）
    const alternate = material('alt', { manufacturerPN: '0603B104K500CT', materialCode: 'C-alt', libraryOrder: undefined })
    const { payload } = buildPayload({
      materials: [own],
      'material-aliases': [{ id: 'alias-1', aliasValue: 'CC0603KRX7R9BB104', material: alternate }],
    })
    const result = await findCandidatesWithDiagnostics(payload, pnRow('CC0603KRX7R9BB104'))
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['own', 'alt'])
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('medium')
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ candidatePN: 'CC0603KRX7R9BB104', materialCode: 'C-own' })
    expect(result.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-alt' })
  })

  it('行上写了两只料号、各自都精确命中（客户在表里列了可以互换的两只料）：不算并列，置信不变，行上先写的排前面', async () => {
    // 第二只的库序与物料编码都更靠前：料号命中的候选同分时不比它们，保持并入的先后（行上料号的先后、本体的料号在别名之前）
    const first = material('first', { manufacturerPN: 'RC0603FR-0710KL', materialCode: 'C-zz-first', libraryOrder: 9 })
    const second = material('second', { manufacturerPN: 'WR06X103JTL', materialCode: 'C-aa-second', libraryOrder: 1 })
    const { payload } = buildPayload({ materials: [first, second] })
    const result = await findCandidatesWithDiagnostics(payload, { manufacturerPN: 'RC0603FR-0710KL', normalizedData: { manufacturerPNs: ['RC0603FR-0710KL', 'WR06X103JTL'] } })
    expect(result.candidates.map((candidate) => [candidate.material, candidate.score])).toEqual([
      ['first', 100],
      ['second', 100],
    ])
    // 两只各是行上一只料号的精确命中：得分明细里记着命中的是行上的哪一只料号
    expect(result.candidates.map((candidate) => candidate.scoreBreakdown.matchedPN)).toEqual(['RC0603FR-0710KL', 'WR06X103JTL'])
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
    expect(result.candidates.every((candidate) => !candidate.evidence?.some((item) => item.kind === 'tied'))).toBe(true)
  })

  it('参数匹配的候选与料号精确命中的是同一只料（另一条建档）时同分：比料号，不算并列', async () => {
    const own = material('own', { manufacturerPN: 'RC0603FR-0710KL' })
    const twin = material('twin', { manufacturerPN: 'RC0603FR-0710KL', materialCode: 'C-twin', libraryOrder: 2 })
    const hints = { category: '电阻类', package: '0603', resistance: '10.000000R', tolerance: 'F' }
    const parameters = [parameter('own', own, { package: '0603', resistance: '10.000000R', power: undefined })]
    // 参数匹配的基准分与上限调高，让参数候选与料号精确命中的候选同分；方案把参数匹配排在料号匹配前面
    const order: Array<'truth' | 'pn' | 'parameter'> = ['truth', 'parameter', 'pn']
    const options = { policy: { version: 1 as const, order, parameterBaseScore: 70, parameterMaxScore: 100 } }
    const result = await findCandidatesWithDiagnostics(
      buildPayload({ materials: [own, twin], 'material-parameters': parameters }).payload,
      paramRow(hints, 'RC0603FR-0710KL'),
      options,
    )
    expect(result.candidates.map((candidate) => [candidate.material, candidate.matchSource, candidate.score])).toEqual([
      ['own', 'precise', 100],
      ['twin', 'pn', 100],
    ])
    expect(result.topTied).toBe(false)
    expect(result.topConfidence).toBe('high')
    // 把另一条建档换成别名指向的另一只料：规格不同，算并列
    const other = material('other', { manufacturerPN: 'RC0603JR-0710KL', materialCode: 'C-other', libraryOrder: undefined })
    const tied = await findCandidatesWithDiagnostics(
      buildPayload({
        materials: [own],
        'material-parameters': parameters,
        'material-aliases': [{ id: 'alias-1', aliasValue: 'RC0603FR-0710KL', material: other }],
      }).payload,
      paramRow(hints, 'RC0603FR-0710KL'),
      options,
    )
    expect(tied.candidates.map((candidate) => candidate.matchSource)).toEqual(['precise', 'pn'])
    expect(tied.topTied).toBe(true)
    expect(tied.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-other' })
  })

  it('描述关键词找到的几只同分：没有可比的规格，算并列；本来就是低置信，降不降都是低', async () => {
    const a = material('npn-a', { category: 'NPN三极管', defaultPackage: 'SOT23', manufacturerPN: 'A-NPN' })
    const b = material('npn-b', { category: 'NPN三极管', defaultPackage: 'SOT23', manufacturerPN: 'B-NPN', materialCode: 'C-npn-b' })
    const { payload } = buildPayload({ materials: [a, b] })
    const result = await findCandidatesWithDiagnostics(payload, {
      description: 'NPN transistor SOT-23',
      normalizedData: { manufacturerPNs: [], parameterHints: {} },
    })
    expect(result.candidates.map((candidate) => candidate.matchSource)).toEqual(['rule', 'rule'])
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('low')
    expect(result.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-npn-b' })
  })

  it('封装的加分改了分数之后按最终分数重排：排第一的是分数最高的那一只，并列按重排之后的第一名算', async () => {
    // 行上的料号库里没有（封装 0603）。三只相近的料都是行上料号去掉结尾一段的写法：a 最像（97 分），但封装是 1206，不得封装分；
    // b、c 没那么像（96 分、94 分），封装对得上，各加 6 分、封顶 99 分。料号一路按相似度交上来时 a 排第一；
    // 加分之后不重排的话，排在第一的是 97 分的 a
    const a = material('most-alike', { manufacturerPN: 'RC0603FR-0710', defaultPackage: '1206' })
    const b = material('package-hit', { manufacturerPN: 'RC0603FR-071', defaultPackage: '0603' })
    const c = material('package-hit-2', { manufacturerPN: 'RC0603FR-07', defaultPackage: '0603' })
    const row = { manufacturerPN: 'RC0603FR-0710KL', packageRaw: '0603', normalizedData: { manufacturerPNs: ['RC0603FR-0710KL'] } }
    // 规则里带着封装别名，后置评分才会去做（没有规则、真值与分类规则命中时它原样返回候选）
    const result = await findCandidatesWithDiagnostics(buildPayload({ materials: [a, b, c] }).payload, row, {
      rules: { classification: [], packageAliases: new Map([['R0603', '0603']]) },
      policy: { version: 1, packageBonus: 6 },
    })
    expect(result.candidates.map((candidate) => [candidate.material, candidate.scoreBreakdown.pnFuzzy, candidate.score, candidate.rank])).toEqual([
      ['package-hit', 96, 99, 1],
      ['package-hit-2', 94, 99, 2],
      ['most-alike', 97, 97, 3],
    ])
    expect(result.candidates[0]?.scoreBreakdown.packageMatch).toEqual({ row: '0603', material: '0603', bonus: 6 })
    expect(result.candidates[2]?.scoreBreakdown.packageMatch).toBeUndefined()
    // 排第一的两只同分、料号不同，都只是像：算并列。料号模糊命中的置信按它自己的相似度算，加分不抬它：
    // 三只都是中置信，并列的两只再各降一级；分数低的 a 不降
    expect(result.topTied).toBe(true)
    expect(result.topConfidence).toBe('low')
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['low', 'low', 'medium'])
    expect(result.candidates[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: 'C-package-hit-2' })
    expect(result.candidates[2]?.scoreBreakdown.tiedWith).toBeUndefined()
  })
})
