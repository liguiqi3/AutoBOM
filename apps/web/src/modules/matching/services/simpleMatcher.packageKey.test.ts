import { packageKeyOf, voltageSpellingsOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

// 参数匹配按键比封装：行上的封装与物料库的封装只差大小写、分隔符，或者行上写的是「尺寸码 + 厚度码」，算同一个封装；
// 脚数不同、尺寸码不同的是不同的封装。库里的参数记录另存着封装键 packageKey，查询、命中数、并列决胜都按键算。
// 用替身 payload 走完整的 findCandidatesWithDiagnostics，替身实现等于、包含、在……之内与 and / or 组合
type Doc = Record<string, unknown>
type Find = ReturnType<typeof vi.fn>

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
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, find }
}

const material = (id: string, fields: Partial<Doc> = {}): Doc => ({
  id,
  materialCode: `C-${id}`,
  normalizedName: `${id} 的名称`,
  manufacturer: '示例电子',
  manufacturerPN: `PN-${id}`,
  category: '稳压二极管',
  defaultPackage: 'SOD-323',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: 1,
  ...fields,
})

// 物料库里的一条参数记录：封装原样保留，封装键另存一份（导入时与集合钩子写入），这里按封装算出来
const parameter = (id: string, owner: Doc, fields: Partial<Doc> = {}): Doc => {
  const doc: Doc = {
    id: `p-${id}`,
    material: owner,
    category: '稳压二极管',
    package: 'SOD-323',
    voltage: '5.6000VDC',
    power: '0.300000W',
    ...fields,
  }
  return { ...doc, packageKey: packageKeyOf(doc.package) }
}

// 一行没有料号的稳压管：类别、封装、电压、功率
const diodeRow = (pack: string) => ({
  manufacturerPN: '',
  packageRaw: pack,
  description: '稳压二极管 5.6V',
  normalizedData: { parameterHints: { category: '二极管类', package: pack, voltage: '5.6000VDC', power: '0.300000W' }, manufacturerPNs: [] },
})

const parameterQueries = (find: Find) =>
  (find.mock.calls as Array<[{ collection: string; where?: Where }]>)
    .filter(([args]) => args.collection === 'material-parameters')
    .map(([args]) => args.where)

// 一次查询里的封装条件（没有封装条件时是空数组）
const packageConditions = (where?: Where): unknown[] =>
  ((where as { and?: Where[] } | undefined)?.and ?? [])
    .map((clause) => (clause as Record<string, unknown>).packageKey)
    .filter((condition) => condition !== undefined)

const packageExactOf = (candidate: { scoreBreakdown?: Record<string, unknown> }) =>
  (candidate.scoreBreakdown?.tieBreak as { packageExact?: boolean } | undefined)?.packageExact

// 全关参命中：58 + 封装、电压、功率三个关参 × 9 + 类别 8
const FULL = 58 + 3 * 9 + 8

describe('参数匹配按键比封装', () => {
  it('只差大小写或分隔符的写法是同一个封装：带封装的第一档就查到，封装算命中，并列决胜排在前面', async () => {
    const owner = material('zener')
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('zener', owner)] })
    for (const spelling of ['sod323', 'SOD323', 'sod-323', 'sod 323', '_SOD-323']) {
      const result = await findCandidatesWithDiagnostics(payload, diodeRow(spelling))
      expect(result.candidates, spelling).toHaveLength(1)
      expect(result.candidates[0]?.score, spelling).toBe(FULL)
      expect(result.candidates[0]?.reasonSummary, spelling).toContain('3/3')
      expect(result.candidates[0]?.scoreBreakdown?.matchedParameters, spelling).toBe(3)
      expect(packageExactOf(result.candidates[0]!), spelling).toBe(true)
      expect(result.candidates[0]?.scoreBreakdown?.spec, spelling).toMatchObject({ package: 'SOD323' })
    }
    // 查询按键，不再按封装原文；封装原样留在候选的参数里
    const queries = parameterQueries(find)
    // 清单末尾是匹配引擎带上的物料库范围（见 modules/materials 的 services/catalog.ts），这里只看业务条件
    expect(queries[0]).toMatchObject({
      and: [{ packageKey: { equals: 'SOD323' } }, { voltage: { in: voltageSpellingsOf('5.6000VDC') } }, { power: { equals: '0.300000W' } }, { category: { contains: '二极管' } }, { library: expect.any(Object) }],
    })
    expect(JSON.stringify(queries)).not.toContain('"package":')
  })

  it('「尺寸码 + 厚度码」按尺寸码算：行上的 0603_06 与库里的 0603 是同一个封装，与 0805 不是', async () => {
    const small = material('res-0603', { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    const large = material('res-0805', { category: '厚膜贴片电阻器', defaultPackage: '0805', libraryOrder: 2 })
    const fields = { category: '厚膜贴片电阻器', voltage: undefined, power: undefined, resistance: '100000.000000R' }
    const { payload, find } = buildPayload({
      'material-parameters': [parameter('small', small, { ...fields, package: '0603' }), parameter('large', large, { ...fields, package: '0805' })],
    })
    const row = {
      manufacturerPN: '',
      packageRaw: '0603_06',
      description: '贴片电阻 100k',
      normalizedData: { parameterHints: { category: '电阻类', package: '0603_06', resistance: '100000.000000R' }, manufacturerPNs: [] },
    }
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['res-0603'])
    // 封装与阻值两个关参命中
    expect(result.candidates[0]?.score).toBe(58 + 2 * 9 + 8)
    expect(packageExactOf(result.candidates[0]!)).toBe(true)
    expect(packageConditions(parameterQueries(find)[0])).toEqual([{ equals: '0603' }])
  })

  it('脚数不同的是不同的封装：带封装的查询查不到，去掉封装才查到，封装不算命中', async () => {
    const owner = material('three-pin')
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('three-pin', owner, { package: 'SOT-23' })] })
    const result = await findCandidatesWithDiagnostics(payload, diodeRow('SOT-23-5'))
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['three-pin'])
    // 封装没有算进去：只有电压与功率命中
    expect(result.candidates[0]?.score).toBe(58 + 2 * 9 + 8)
    expect(result.candidates[0]?.reasonSummary).toContain('2/3')
    expect(packageExactOf(result.candidates[0]!)).toBe(false)
    const queries = parameterQueries(find)
    // 第一档带着封装键 SOT235 与全部关参，第二档去掉公差与功率，第三档去掉封装
    expect(packageConditions(queries[0])).toEqual([{ equals: 'SOT235' }])
    expect(packageConditions(queries[1])).toEqual([{ equals: 'SOT235' }])
    expect(packageConditions(queries[2])).toEqual([])
    expect(queries).toHaveLength(3)
  })

  it('没有封装的写法（只有符号、no_package、数据缺失）不带封装条件，也不算命中', async () => {
    const owner = material('zener')
    const same = material('same-placeholder', { materialCode: 'C-same-placeholder', libraryOrder: 2 })
    const other = material('other-placeholder', { materialCode: 'C-other-placeholder', libraryOrder: 3 })
    const { payload, find } = buildPayload({
      'material-parameters': [parameter('zener', owner), parameter('same', same, { package: '/' }), parameter('other', other, { package: '数据缺失' })],
    })
    for (const placeholder of ['/', 'no_package', '数据缺失', '-']) {
      const result = await findCandidatesWithDiagnostics(payload, diodeRow(placeholder))
      // 三只都按电压、功率与类别查到；封装谁都不算命中，分数一样
      expect(result.candidates, placeholder).toHaveLength(3)
      expect(result.candidates.every((candidate) => candidate.score === 58 + 2 * 9 + 8), placeholder).toBe(true)
      expect(result.candidates.every((candidate) => packageExactOf(candidate) === false), placeholder).toBe(true)
    }
    // 每一行只查了一次（不带封装的第一档就查到了），查询里没有封装条件
    const queries = parameterQueries(find)
    expect(queries).toHaveLength(4)
    expect(queries.every((where) => packageConditions(where).length === 0)).toBe(true)
  })

  it('规则里的封装别名按键生效：行上的 sot-23 连库里写成 TO-236AB 的也一起查到', async () => {
    const plain = material('plain')
    const alias = material('alias', { materialCode: 'C-alias', libraryOrder: 2 })
    const parameters = () => [parameter('plain', plain, { package: 'SOT23' }), parameter('alias', alias, { package: 'TO-236AB' })]
    const row = diodeRow('sot-23')
    // 没有规则：只查到写成 SOT23 的那一只
    const withoutRules = await findCandidatesWithDiagnostics(buildPayload({ 'material-parameters': parameters() }).payload, row)
    expect(withoutRules.candidates.map((candidate) => candidate.material)).toEqual(['plain'])
    // 规则把 TO-236AB 归成 SOT-23：两只都是同一个封装，不算并列
    const { payload, find } = buildPayload({ 'material-parameters': parameters() })
    const withRules = await findCandidatesWithDiagnostics(payload, row, {
      rules: { classification: [], packageAliases: new Map([['SOT-23', 'SOT-23'], ['TO-236AB', 'SOT-23']]) },
    })
    expect(withRules.candidates.map((candidate) => [candidate.material, candidate.score])).toEqual([
      ['plain', FULL],
      ['alias', FULL],
    ])
    expect(withRules.topTied).toBe(false)
    expect(packageExactOf(withRules.candidates[0]!)).toBe(true)
    // 行上的写法 sot-23 的键是 SOT23，规则里的规范写法 SOT-23 的键也是 SOT23：不要求与规则里写的一模一样
    expect(packageConditions(parameterQueries(find)[0])).toEqual([{ in: ['SOT23', 'TO236AB'] }])
    expect(withRules.candidates.map((candidate) => (candidate.scoreBreakdown?.spec as { package?: string } | undefined)?.package)).toEqual(['SOT23', 'SOT23'])
  })

  it('封装加分也按键算：行上的 SOD-323 与物料的默认封装 SOD323 是同一个封装，给封装分', async () => {
    const owner = material('zener', { defaultPackage: 'SOD323' })
    const rules = { classification: [], packageAliases: new Map([['SOD323', 'SOD323']]) }
    const same = await findCandidatesWithDiagnostics(
      buildPayload({ materials: [owner], 'material-parameters': [parameter('zener', owner)] }).payload,
      diodeRow('SOD-323'),
      { rules },
    )
    expect(same.candidates[0]?.score).toBe(FULL + 4)
    expect(same.candidates[0]?.scoreBreakdown?.packageMatch).toEqual({ row: 'SOD-323', material: 'SOD323', bonus: 4 })
    // 封装确实不同时不给
    const other = await findCandidatesWithDiagnostics(
      buildPayload({ materials: [owner], 'material-parameters': [parameter('zener', owner, { package: 'SOD-123' })] }).payload,
      diodeRow('SOD-123'),
      { rules },
    )
    expect(other.candidates[0]?.score).toBe(FULL)
    expect(other.candidates[0]?.scoreBreakdown?.packageMatch).toBeUndefined()
  })

  it('档位回退也按键带封装：行上的 0603_06 只在库里的 0603 里找邻近档位', async () => {
    const small = material('res-0603', { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    const large = material('res-0805', { category: '厚膜贴片电阻器', defaultPackage: '0805', libraryOrder: 2 })
    const { payload, find } = buildPayload({
      'material-parameters': [
        parameter('small', small, { category: '厚膜贴片电阻器', voltage: undefined, power: undefined, package: '0603', resistance: '10.000000R' }),
        parameter('large', large, { category: '厚膜贴片电阻器', voltage: undefined, power: undefined, package: '0805', resistance: '10.000000R' }),
      ],
    })
    const row = {
      manufacturerPN: '',
      packageRaw: '0603_06',
      description: '贴片电阻 10.2Ω',
      normalizedData: { parameterHints: { category: '电阻类', package: '0603_06', resistance: '10.200000R' }, manufacturerPNs: [] },
    }
    const result = await findCandidatesWithDiagnostics(payload, row, { needGearQuery: true, policy: { version: 1, gearEnabled: true } })
    // 档位基础分 70 + 封装 3
    expect(result.candidates.map((candidate) => [candidate.material, candidate.matchSource, candidate.score])).toEqual([['res-0603', 'gear', 73]])
    // 档位查询带着封装键 0603：写成 0805 的那只不在结果里
    expect(packageConditions(parameterQueries(find).at(-1))).toEqual([{ equals: '0603' }])
  })
})
