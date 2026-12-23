import { packageKeyOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics, pickTruthMatch } from './simpleMatcher'

// 封装提示过导入器的同一道关：早先导入的行里存的提示可能是整段描述，或者封装格里的一句描述。
// 认得出封装名的用封装名去查，其余不带封装去查；导入器没给提示的行（接口直接传来的）拿封装格原文，同样过关；
// 都没有时再从存着的参数签名里认一次封装名（与现在的导入器一致）。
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

// 全关参命中：58 + 关参数 × 9 + 类别 8
const scoreOf = (matched: number) => 58 + matched * 9 + 8

// 封装格里的一句描述，早先的导入器把它原样留在了封装提示与封装格里
const PROSE = 'SMD, SOD-123, UNIDIRECTIONAL TRANSIENT VOLTAGE SUPPRESSOR'

const oldRow = (pack: string, description: string, hints: Record<string, string>) => ({
  manufacturerPN: '',
  packageRaw: pack,
  description,
  normalizedData: { parameterHints: { category: '二极管类', package: pack, ...hints }, manufacturerPNs: [] },
})

describe('封装提示把关', () => {
  it('存着整段描述的行不带封装去查：一次就查到，有效提示里不再算上封装，算全关参一致', async () => {
    const owner = material('zener')
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('zener', owner)] })
    // 封装格空着，早先的导入器把描述留在了封装格里
    const row = oldRow('稳压二极管 5.6V 0.3W', '稳压二极管 5.6V 0.3W', { voltage: '5.6000VDC', power: '0.300000W' })
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['zener'])
    // 电压、功率两个关参命中，有效提示也是两个：原来带着整段描述去查要查三档，还算成 2/3 的「非全关参」
    expect(result.candidates[0]?.score).toBe(scoreOf(2))
    expect(result.candidates[0]?.reasonSummary).toContain('2/2')
    expect(result.candidates[0]?.scoreBreakdown?.matchedParameters).toBe(2)
    expect(result.candidates[0]?.scoreBreakdown?.effectiveParameters).toBe(2)
    expect(packageExactOf(result.candidates[0]!)).toBe(false)
    const queries = parameterQueries(find)
    expect(queries).toHaveLength(1)
    expect(packageConditions(queries[0])).toEqual([])
    // 得分明细里的提示不带封装
    expect((result.candidates[0]?.scoreBreakdown?.hints as Record<string, unknown>).package).toBeUndefined()
  })

  it('封装格里是一句话、认得出封装名的，用封装名带着查：封装算命中', async () => {
    const owner = material('tvs', { defaultPackage: 'SOD-123' })
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('tvs', owner, { package: 'SOD-123', voltage: '14.0000VDC' })] })
    const row = oldRow(PROSE, 'TVS 14V', { voltage: '14.0000VDC' })
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['tvs'])
    // 封装、电压两个关参命中
    expect(result.candidates[0]?.score).toBe(scoreOf(2))
    expect(result.candidates[0]?.reasonSummary).toContain('2/2')
    expect(result.candidates[0]?.scoreBreakdown?.matchedParameters).toBe(2)
    expect(result.candidates[0]?.scoreBreakdown?.effectiveParameters).toBe(2)
    expect(packageExactOf(result.candidates[0]!)).toBe(true)
    const queries = parameterQueries(find)
    expect(queries).toHaveLength(1)
    expect(packageConditions(queries[0])).toEqual([{ equals: 'SOD123' }])
    expect((result.candidates[0]?.scoreBreakdown?.hints as Record<string, unknown>).package).toBe('SOD-123')
  })

  it('封装格里是一句话、认不出封装名的，不带封装去查', async () => {
    const owner = material('zener')
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('zener', owner)] })
    const prose = 'PTH, Wire-to-Board DIP HEADER, MALE, 0°, Pitch=2.54mm, Single Row'
    const row = oldRow(prose, '稳压二极管 5.6V', { voltage: '5.6000VDC', power: '0.300000W' })
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['zener'])
    expect(result.candidates[0]?.score).toBe(scoreOf(2))
    expect(parameterQueries(find)).toHaveLength(1)
  })

  it('存的那一份就是描述本身时按描述处理：短短的描述（容量值）不再当成封装', async () => {
    const owner = material('cap', { category: '贴片陶瓷电容器', defaultPackage: '0805' })
    const { payload, find } = buildPayload({
      'material-parameters': [
        parameter('cap', owner, {
          category: '贴片陶瓷电容器',
          package: '0805',
          power: undefined,
          voltage: '16.0000VDC',
          capacitance: '2.200000000uf',
        }),
      ],
    })
    const row = {
      manufacturerPN: '',
      packageRaw: '2.2UF',
      description: '2.2UF',
      normalizedData: {
        parameterHints: { category: '电容类', package: '2.2UF', capacitance: '2.200000000uf', voltage: '16.0000VDC' },
        manufacturerPNs: [],
      },
    }
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['cap'])
    expect(result.candidates[0]?.score).toBe(scoreOf(2))
    expect(result.candidates[0]?.reasonSummary).toContain('2/2')
    expect(result.candidates[0]?.scoreBreakdown?.effectiveParameters).toBe(2)
    expect(packageConditions(parameterQueries(find)[0])).toEqual([])
  })

  it('早先导入的行从存着的参数签名里认封装名：封装名只写在料号里的，与重新导入的结果一致', async () => {
    const owner = material('cap', { category: '贴片陶瓷电容器', defaultPackage: '0603' })
    const { payload, find } = buildPayload({
      'material-parameters': [
        parameter('cap', owner, {
          category: '贴片陶瓷电容器',
          package: '0603',
          power: undefined,
          voltage: '25.0000VDC',
          capacitance: '1.000000000uf',
        }),
      ],
    })
    // 那时的导入器把描述顶上来当封装，不去料号里认封装名：封装格与封装提示存的都是描述，封装名只出现在参数签名的料号里
    const row = {
      manufacturerPN: '',
      packageRaw: '1.0UF',
      description: '1.0UF',
      normalizedData: {
        parameterSignature: '1.0UF 厂商PN: CT41G-0603-X7R-25V-1.0UF-K(N)',
        parameterHints: { category: '电容类', package: '1.0UF', capacitance: '1.000000000uf', voltage: '25.0000VDC' },
        manufacturerPNs: [],
      },
    }
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['cap'])
    // 封装、容值、耐压三个关参命中
    expect(result.candidates[0]?.score).toBe(scoreOf(3))
    expect(packageExactOf(result.candidates[0]!)).toBe(true)
    expect(packageConditions(parameterQueries(find)[0])).toEqual([{ equals: '0603' }])
    expect((result.candidates[0]?.scoreBreakdown?.hints as Record<string, unknown>).package).toBe('0603')
    // 签名里认不出封装名的照旧不带封装去查
    const bare = await findCandidatesWithDiagnostics(payload, { ...row, normalizedData: { ...row.normalizedData, parameterSignature: '1.0UF' } })
    expect(bare.candidates[0]?.score).toBe(scoreOf(2))
    expect(packageConditions(parameterQueries(find)[1])).toEqual([])
  })

  it('不带数字的封装名认得出：描述里写着 SMA 的行带着封装去查，封装算命中', async () => {
    const owner = material('diode', { category: '整流二极管', defaultPackage: 'SMA' })
    const rules = { classification: [], packageAliases: new Map([['SMA', 'SMA']]) }
    const { payload, find } = buildPayload({
      materials: [owner],
      'material-parameters': [parameter('diode', owner, { category: '整流二极管', package: 'SMA', voltage: '100.0000VDC' })],
    })
    // 封装格空着、导入器也没给出封装提示：从参数签名里认出 SMA（规则里的封装名词表并进了内置的认法）
    const row = {
      manufacturerPN: '',
      packageRaw: '',
      description: 'SBD SMA 2A/100V SK210A',
      normalizedData: { parameterSignature: 'SBD SMA 2A/100V SK210A', parameterHints: { category: '二极管类', voltage: '100.0000VDC', power: '0.300000W' }, manufacturerPNs: [] },
    }
    const result = await findCandidatesWithDiagnostics(payload, row, { rules })
    // 封装、耐压、功率三个关参命中，再加封装分
    expect(result.candidates[0]?.score).toBe(scoreOf(3) + 4)
    expect(packageExactOf(result.candidates[0]!)).toBe(true)
    expect(packageConditions(parameterQueries(find)[0])).toEqual([{ equals: 'SMA' }])
    expect((result.candidates[0]?.scoreBreakdown?.hints as Record<string, unknown>).package).toBe('SMA')
    // 封装名粘在别的字母、数字上的不算：不带封装去查
    const glued = await findCandidatesWithDiagnostics(payload, { ...row, description: 'DIOT\\RECTSMA1A/1000VS1M', normalizedData: { ...row.normalizedData, parameterSignature: 'DIOT\\RECTSMA1A/1000VS1M' } }, { rules })
    expect(glued.candidates[0]?.score).toBe(scoreOf(2))
    expect(packageConditions(parameterQueries(find)[1])).toEqual([])
  })

  it('导入器没给封装提示的行拿封装格原文：短短的写法照用，一句话不用', async () => {
    const owner = material('zener')
    const { payload, find } = buildPayload({ 'material-parameters': [parameter('zener', owner)] })
    const hints = { category: '二极管类', voltage: '5.6000VDC', power: '0.300000W' }
    const short = await findCandidatesWithDiagnostics(payload, { manufacturerPN: '', packageRaw: 'sod-323', description: '稳压二极管', normalizedData: { parameterHints: hints, manufacturerPNs: [] } })
    expect(short.candidates[0]?.score).toBe(scoreOf(3))
    expect(packageExactOf(short.candidates[0]!)).toBe(true)
    expect(packageConditions(parameterQueries(find)[0])).toEqual([{ equals: 'SOD323' }])

    const prose = 'PTH, RADIAL, D=9mm, H=13mm, W=5mm, PITCH=10mm, SAFETY CERAMIC'
    const long = await findCandidatesWithDiagnostics(payload, { manufacturerPN: '', packageRaw: prose, description: '稳压二极管 5.6V', normalizedData: { parameterHints: hints, manufacturerPNs: [] } })
    expect(long.candidates[0]?.score).toBe(scoreOf(2))
    expect(long.candidates[0]?.scoreBreakdown?.effectiveParameters).toBe(2)
    expect(packageConditions(parameterQueries(find)[1])).toEqual([])
  })

  it('事后加分的封装也用把关之后的封装：一句话里认出的封装名照样给封装分', async () => {
    const owner = material('tvs', { defaultPackage: 'SOD-123' })
    const rules = { classification: [], packageAliases: new Map([['SOD-123', 'SOD-123']]) }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [parameter('tvs', owner, { package: 'SOD-123', voltage: '14.0000VDC' })] })
    const result = await findCandidatesWithDiagnostics(payload, oldRow(PROSE, 'TVS 14V', { voltage: '14.0000VDC' }), { rules })
    expect(result.candidates[0]?.score).toBe(scoreOf(2) + 4)
    expect(result.candidates[0]?.scoreBreakdown?.packageMatch).toEqual({ row: 'SOD-123', material: 'SOD-123', bonus: 4 })
  })

  it('真值表按把关之后的封装比：封装只出现在整段描述里、又认不出封装名的，不算对上真值的封装', () => {
    const docs = [
      { id: 'truth-r0603', inputSignature: '示例客户|^R\\d+$|电阻类|R0603', expectedMaterial: 'm-expected' },
      { id: 'truth-0603', inputSignature: '示例客户|^C\\d+$|电容类|0603', expectedMaterial: 'c-expected' },
    ]
    const row = {
      refdes: 'R1',
      packageRaw: '贴片电阻 R0603 10K',
      description: '贴片电阻 R0603 10K',
      normalizedData: { parameterHints: { category: '电阻类', package: '贴片电阻 R0603 10K', resistance: '10000.000000R' }, manufacturerPNs: [] },
    }
    // 原来按「整段文字里含有真值的封装」算对上；现在行上没有可用的封装，这条真值记录不对上
    expect(pickTruthMatch(docs as never, row as never)).toBeNull()
    // 认得出封装名的照旧对上
    const capacitor = { ...row, refdes: 'C1', packageRaw: '贴片电容 0603 10uF', normalizedData: { parameterHints: { category: '电容类', package: '贴片电容 0603 10uF', capacitance: '10.000000000uf' }, manufacturerPNs: [] } }
    expect(pickTruthMatch(docs as never, capacitor as never)).toMatchObject({ expectedMaterialId: 'c-expected' })
  })
})
