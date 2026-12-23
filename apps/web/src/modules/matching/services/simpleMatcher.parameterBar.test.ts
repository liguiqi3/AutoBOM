import { packageKeyOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

// 参数匹配的门槛（路线图第一组「参数匹配的门槛」）：至少对上一项数值参数才算参数候选；行上写了介质的，温度特性参与比较。
// 用替身 payload 走完整的 findCandidatesWithDiagnostics：替身按查询条件筛文档，与数据库同一口径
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
  // 空值：库里没记的字段存成 null
  if (operator === 'exists') return Boolean(value) === (doc[field] !== null && doc[field] !== undefined)
  return false
}

const buildPayload = (collections: Record<string, Doc[]>) => {
  const find = vi.fn(async (args: { collection: string; where?: Where }) => ({
    docs: (collections[args.collection] || []).filter((doc) => matches(doc, args.where)),
  }))
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, find }
}

// 参数查询的条件（只看物料库参数表的查询）
const parameterWheres = (find: { mock: { calls: unknown[][] } }) =>
  (find.mock.calls as Array<[{ collection: string; where?: Where }]>).filter(([args]) => args.collection === 'material-parameters').map(([args]) => args.where) as Where[]

const material = (id: string, order: number, fields: Partial<Doc> = {}): Doc => ({
  id,
  materialCode: `C-${id}`,
  normalizedName: `${id} 的名称`,
  manufacturer: '示例电子',
  manufacturerPN: `PN-${id}`,
  category: '贴片陶瓷电容器',
  defaultPackage: '0603',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: order,
  ...fields,
})

// 一行没有料号的电容：封装、容值、耐压，可选公差与介质
const capacitorRow = (hints: Record<string, string>, description = '贴片电容 100nF 50V') => ({
  packageRaw: hints.package ?? '',
  description,
  normalizedData: { parameterHints: hints, manufacturerPNs: [] },
})

const CAPACITOR = { category: '贴片陶瓷电容器', package: '0603', packageKey: packageKeyOf('0603'), capacitance: '100.000000nF', voltage: '50.0000VDC' }

describe('参数候选至少对上一项数值参数', () => {
  it('只对上封装与公差的记录不成候选：行类别是英文、认不出类别关键词的结构件行不再配上电阻', async () => {
    const owners = ['a', 'b', 'c', 'd'].map((id) => material(id, 1, { category: '厚膜贴片电阻器', defaultPackage: '0402' }))
    const resistors = owners.map((owner, index) => ({
      id: `p-${index}`,
      material: owner,
      category: '厚膜贴片电阻器',
      package: '0402',
      packageKey: packageKeyOf('0402'),
      tolerance: 'K',
      power: '0.062500W',
    }))
    // 导线的行：封装格里是 0402，描述里一个孤立的字母被规则算子读成了公差
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': resistors })
    const result = await findCandidatesWithDiagnostics(payload, {
      packageRaw: '0402',
      description: 'Wire 0.4mm K',
      normalizedData: { parameterHints: { category: 'Wire', package: '0402', tolerance: 'K' }, manufacturerPNs: [] },
    })

    expect(result.candidates).toEqual([])
    expect(result.unmatchedReason).toBe('params_insufficient')
    // 数值参数一项都没有，不去查参数表
    expect(parameterWheres(find)).toHaveLength(0)
  })

  it('行上的类别认得出关键词也一样：类别对得上、数值参数一项都没有的，不给候选', async () => {
    const owner = material('res', 1, { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    const resistor = { id: 'p-res', material: owner, category: '厚膜贴片电阻器', package: '0603', packageKey: packageKeyOf('0603'), tolerance: 'J', power: '0.125000W' }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [resistor] })
    const result = await findCandidatesWithDiagnostics(payload, {
      packageRaw: '0603',
      description: '贴片电阻 0603 5%',
      normalizedData: { parameterHints: { category: '电阻类', package: '0603', tolerance: 'J' }, manufacturerPNs: [] },
    })

    expect(result.candidates).toEqual([])
    expect(result.unmatchedReason).toBe('params_insufficient')
  })

  it('行上只有封装与介质、没有容值的，同样不给候选', async () => {
    const owner = material('cap', 1)
    const capacitor = { id: 'p-cap', material: owner, ...CAPACITOR, temperature: 'X7R' }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [capacitor] })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ category: '电容类', package: '0603', temperatureCharacteristic: 'X7R' }, '贴片电容 0603 X7R'))

    expect(result.candidates).toEqual([])
    expect(result.unmatchedReason).toBe('params_insufficient')
  })

  it('对上一项数值参数就成候选，行类别是英文的不影响：封装与阻值对上的 76 分', async () => {
    const owner = material('res', 1, { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    const resistor = { id: 'p-res', material: owner, category: '厚膜贴片电阻器', package: '0603', packageKey: packageKeyOf('0603'), resistance: '10.000000R', tolerance: 'F', power: '0.125000W' }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [resistor] })
    const result = await findCandidatesWithDiagnostics(payload, {
      packageRaw: '0603',
      description: 'Chip Resistor 10R 0603',
      normalizedData: { parameterHints: { category: 'Resistor', package: '0603', resistance: '10.000000R' }, manufacturerPNs: [] },
    })

    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]?.score).toBe(58 + 2 * 9)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 2, effectiveParameters: 2 })
  })

  it('有数值参数、库里没有对得上的：未匹配原因照旧是「库中无匹配规格」', async () => {
    const owner = material('res', 1, { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    const resistor = { id: 'p-res', material: owner, category: '厚膜贴片电阻器', package: '0603', packageKey: packageKeyOf('0603'), resistance: '10.000000R' }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [resistor] })
    const result = await findCandidatesWithDiagnostics(payload, {
      packageRaw: '0603',
      description: '贴片电阻 33Ω 0603',
      normalizedData: { parameterHints: { category: '电阻类', package: '0603', resistance: '33.000000R' }, manufacturerPNs: [] },
    })

    expect(result.candidates).toEqual([])
    expect(result.unmatchedReason).toBe('no_match_found')
  })

  it('匹配方案把下限调成 1 项时也只认对上数值参数的：放宽公差与功率的那一档里只对上封装的不算', async () => {
    const owner = material('res', 1, { category: '厚膜贴片电阻器', defaultPackage: '0603' })
    // 库里这只的功率与行上不同：带功率的两档都查不到，去掉公差与功率的那一档只剩封装对得上
    const resistor = { id: 'p-res', material: owner, category: '厚膜贴片电阻器', package: '0603', packageKey: packageKeyOf('0603'), tolerance: 'J', power: '0.250000W' }
    const row = {
      packageRaw: '0603',
      description: '贴片电阻 0603 1/8W',
      normalizedData: { parameterHints: { category: '电阻类', package: '0603', power: '0.125000W' }, manufacturerPNs: [] },
    }
    const policy = { version: 1 as const, parameterMinMatched: 1 }
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [resistor] })
    const result = await findCandidatesWithDiagnostics(payload, row, { policy })

    expect(result.candidates).toEqual([])
    // 同一行，功率对得上的就成候选
    const same = buildPayload({ materials: [owner], 'material-parameters': [{ ...resistor, power: '0.125000W' }] })
    const found = await findCandidatesWithDiagnostics(same.payload, row, { policy })
    expect(found.candidates.map((candidate) => candidate.material)).toEqual(['res'])
    expect(found.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 2, effectiveParameters: 2 })
  })
})

describe('温度特性参与参数匹配', () => {
  // 四只容值、耐压、封装都一样的电容：X7R、X5R、没记（null）、库里记成「没有温度特性」
  const buildLibrary = () => {
    const owners = ['x7r', 'x5r', 'blank', 'none'].map((id, index) => material(id, index + 1))
    const parameters = ['X7R', 'X5R', null, 'no_temp_char'].map((temperature, index) => ({
      id: `p-${index}`,
      material: owners[index],
      ...CAPACITOR,
      tolerance: 'J',
      temperature,
    }))
    return { owners, parameters }
  }
  const hints = { category: '电容类', package: '0603', capacitance: '100.000000nF', voltage: '50.0000VDC', tolerance: 'J' }
  // 封装、容值、耐压、公差四项加类别加分：102 分，封顶 95。行上写明了介质而库里没记的少一档：86 分
  const FULL = 95
  const UNKNOWN_DIELECTRIC = 95 - 9

  it('行上写了 X7R：X5R 的不进候选，X7R 的算对上一项，库里没记的少一档', async () => {
    const { owners, parameters } = buildLibrary()
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'X7R' }, '贴片电容 100nF 50V X7R'))

    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['x7r', 'blank', 'none'])
    expect(result.candidates.map((candidate) => candidate.score)).toEqual([FULL, UNKNOWN_DIELECTRIC, UNKNOWN_DIELECTRIC])
    // 依据里写明行上的介质与库里的介质
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({
      matchedParameters: 5,
      effectiveParameters: 5,
      hints: { temperatureCharacteristic: 'X7R' },
      params: { temperature: 'X7R' },
    })
    expect(result.candidates[0]?.reasonSummary).toBe('全关参绝对精准匹配：5/5 个关参一致')
    expect(result.candidates[1]?.reasonSummary).toBe('非全关参相对精准匹配：4/5 个有效关参一致')
    // 查询条件带着介质：同一个介质的，加上没记的
    const clause = parameterWheres(find)[0] as { and: Where[] }
    expect(clause.and).toContainEqual({
      or: [
        { temperature: { exists: false } },
        { temperature: { equals: '' } },
        { temperature: { equals: 'no_temp_char' } },
        { temperature: { in: ['X7R'] } },
      ],
    })
  })

  it('行上没写介质：四只都是候选，分数相同', async () => {
    const { owners, parameters } = buildLibrary()
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow(hints))

    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['x7r', 'x5r', 'blank', 'none'])
    expect(result.candidates.every((candidate) => candidate.score === FULL)).toBe(true)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 4, effectiveParameters: 4 })
    expect(JSON.stringify(parameterWheres(find))).not.toContain('temperature')
  })

  it('NP0 与 C0G 算同一种介质：行上写 NP0，C0G 的算对上，X7R 的不进候选', async () => {
    const owner = material('c0g', 1)
    const other = material('x7r', 2)
    const { payload, find } = buildPayload({
      materials: [owner, other],
      'material-parameters': [
        { id: 'p-1', material: owner, ...CAPACITOR, tolerance: 'J', temperature: 'C0G' },
        { id: 'p-2', material: other, ...CAPACITOR, tolerance: 'J', temperature: 'X7R' },
      ],
    })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'NP0' }, '贴片电容 100nF 50V NP0'))

    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['c0g'])
    expect(result.candidates[0]?.score).toBe(FULL)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 5, effectiveParameters: 5 })
    // 查询条件把这种介质的几种写法都列上
    const clause = parameterWheres(find)[0] as { and: Where[] }
    expect(clause.and).toContainEqual({
      or: [
        { temperature: { exists: false } },
        { temperature: { equals: '' } },
        { temperature: { equals: 'no_temp_char' } },
        { temperature: { in: ['NP0', 'NPO', 'C0G', 'COG'] } },
      ],
    })
  })

  it('库里一只写 NP0、一只写 C0G：同一种介质，同分也不算并列；存下来的规格照旧是库里的写法', async () => {
    const owners = [material('np0', 1), material('c0g', 2)]
    const parameters = [
      { id: 'p-1', material: owners[0], ...CAPACITOR, tolerance: 'J', temperature: 'NP0' },
      { id: 'p-2', material: owners[1], ...CAPACITOR, tolerance: 'J', temperature: 'C0G' },
    ]
    const { payload } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'NP0' }, '贴片电容 100nF 50V NP0'))

    expect(result.candidates.map((candidate) => [candidate.material, candidate.score])).toEqual([
      ['np0', FULL],
      ['c0g', FULL],
    ])
    expect(result.topTied).toBe(false)
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['high', 'high'])
    expect(result.candidates[1]?.scoreBreakdown).toMatchObject({ spec: { temperature: 'C0G' }, params: { temperature: 'C0G' } })
  })

  it('行上的介质带着两侧的分隔符、大小写不同也算：片段「 x7r 」与库里的 X7R 对得上', async () => {
    const { owners, parameters } = buildLibrary()
    const { payload } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: ' x7r ' }, '贴片电容 100nF 50V x7r'))

    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['x7r', 'blank', 'none'])
    expect(result.candidates[0]?.score).toBe(FULL)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 5, effectiveParameters: 5 })
  })

  it('单个字母的提示不算介质：公差码、描述里孤立的字母被规则算子读成温度特性，不影响候选', async () => {
    const { owners, parameters } = buildLibrary()
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'F' }, '贴片电容 100nF 50V F'))

    // 四只都在、分数相同，与行上没写介质一样；查询条件里没有介质
    expect(result.candidates.map((candidate) => [candidate.material, candidate.score, candidate.scoreBreakdown.matchedParameters])).toEqual([
      ['x7r', FULL, 4],
      ['x5r', FULL, 4],
      ['blank', FULL, 4],
      ['none', FULL, 4],
    ])
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ effectiveParameters: 4 })
    expect(JSON.stringify(parameterWheres(find))).not.toContain('temperature')
  })

  it('介质对得上时分数排在库里没记介质的前面：首选不算并列', async () => {
    const { owners, parameters } = buildLibrary()
    const { payload } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'X7R' }, '贴片电容 100nF 50V X7R'))

    expect(result.candidates.map((candidate) => candidate.score)).toEqual([FULL, UNKNOWN_DIELECTRIC, UNKNOWN_DIELECTRIC])
    expect(result.topTied).toBe(false)
    expect(result.candidates[0]?.confidence).toBe('high')
  })

  it('放宽公差的那一档还带着介质：公差不同的 X7R 进了候选，公差相同的 X5R 不进', async () => {
    const owner = material('x7r', 1)
    const other = material('x5r', 2)
    const { payload, find } = buildPayload({
      materials: [owner, other],
      'material-parameters': [
        { id: 'p-1', material: owner, ...CAPACITOR, tolerance: 'K', temperature: 'X7R' },
        { id: 'p-2', material: other, ...CAPACITOR, tolerance: 'J', temperature: 'X5R' },
      ],
    })
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...hints, temperatureCharacteristic: 'X7R' }, '贴片电容 100nF 50V 1% X7R'))

    // 第一档（带公差）没查到，第二档（去掉公差）查到了，两档都带着介质
    const wheres = parameterWheres(find)
    expect(wheres).toHaveLength(2)
    for (const where of wheres) expect(JSON.stringify(where)).toContain('"temperature"')
    // X7R 的那一只：封装、容值、耐压、介质四项对上，公差没对上
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['x7r'])
    expect(result.candidates[0]?.score).toBe(58 + 3 * 9 + 8)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 4, effectiveParameters: 5 })
  })

  it('去掉封装的第三档还带着介质：封装对不上的 X7R 进了候选，封装相同的 X5R 不进', async () => {
    const owner = material('x7r', 1)
    const other = material('x5r', 2)
    const { payload, find } = buildPayload({
      materials: [owner, other],
      'material-parameters': [
        { id: 'p-1', material: owner, ...CAPACITOR, package: '0402', packageKey: packageKeyOf('0402'), temperature: 'X7R' },
        { id: 'p-2', material: other, ...CAPACITOR, temperature: 'X5R' },
      ],
    })
    const { tolerance: _tolerance, ...withoutTolerance } = hints
    const result = await findCandidatesWithDiagnostics(payload, capacitorRow({ ...withoutTolerance, temperatureCharacteristic: 'X7R' }, '贴片电容 100nF 50V X7R'))

    // 带封装的两档都没查到，去掉封装的第三档查到了，三档都带着介质
    const wheres = parameterWheres(find)
    expect(wheres).toHaveLength(3)
    for (const where of wheres) expect(JSON.stringify(where)).toContain('"temperature"')
    // X7R 的那一只：容值、耐压、介质三项对上，封装没对上
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['x7r'])
    expect(result.candidates[0]?.score).toBe(58 + 2 * 9 + 8)
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 3, effectiveParameters: 4 })
  })
})
