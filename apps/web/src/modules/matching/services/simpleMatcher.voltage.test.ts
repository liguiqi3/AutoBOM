// 第 178 节：耐压的单位——匹配器的用例。行上的耐压与库里的耐压按规范写法比（@autobom/core 的 voltageKeyOf）：
// 库里电容的耐压记 VDC、半导体的记 VRRM，行上的提示多半归成了 VDC；交流耐压（VAC）是另一个量。
// 用替身 payload 走完整的 findCandidatesWithDiagnostics：替身按查询条件筛文档，与数据库同一口径
import { packageKeyOf, voltageSpellingsOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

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
  if (operator === 'exists') return Boolean(value) === (doc[field] !== null && doc[field] !== undefined)
  return false
}

const buildPayload = (collections: Record<string, Doc[]>) => {
  const find = vi.fn(async (args: { collection: string; where?: Where }) => ({
    docs: (collections[args.collection] || []).filter((doc) => matches(doc, args.where)),
  }))
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, find }
}

// 每一次参数查询里的耐压条件（按先后；一次查询里至多一个）
const voltageConditionsOf = (find: { mock: { calls: Array<[{ collection: string; where?: Where }]> } }) =>
  parameterWheres(find)
    .map((where) => (where as { and?: Array<Record<string, unknown>> }).and?.filter((clause) => clause.voltage !== undefined).map((clause) => clause.voltage) ?? [])
    .filter((conditions) => conditions.length > 0)

// 物料库参数表的查询条件（按先后）
const parameterWheres = (find: { mock: { calls: Array<[{ collection: string; where?: Where }]> } }) =>
  find.mock.calls.filter(([args]) => args.collection === 'material-parameters').map(([args]) => args.where) as Where[]

const material = (id: string, order: number, fields: Partial<Doc> = {}): Doc => ({
  id,
  materialCode: `C-${id}`,
  normalizedName: `${id} 的名称`,
  manufacturer: '示例电子',
  manufacturerPN: `PN-${id}`,
  category: '整流二极管',
  defaultPackage: 'DO-41',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: order,
  ...fields,
})

// 整流二极管的一条参数记录：库里半导体的耐压记 VRRM
const rectifier = (id: string, owner: Doc, fields: Partial<Doc> = {}): Doc => ({
  id: `p-${id}`,
  material: owner,
  category: '整流二极管',
  package: 'DO-41',
  packageKey: packageKeyOf('DO-41'),
  voltage: '100.0000VRRM',
  ...fields,
})

// 一行没有料号的二极管：类别、封装、耐压
const diodeRow = (voltage: string, description = '整流二极管 100V DO-41') => ({
  manufacturerPN: '',
  packageRaw: 'DO-41',
  description,
  normalizedData: { parameterHints: { category: '二极管类', package: 'DO41', voltage }, manufacturerPNs: [] },
})

// 全关参命中：58 + 封装、耐压两个关参 × 9 + 类别 8
const FULL = 58 + 2 * 9 + 8

describe('耐压按规范写法比', () => {
  it('库里记 VRRM 的半导体，行上的提示归成了 VDC：对得上，带封装的第一档就查到，耐压算命中的关参', async () => {
    const owners = [material('vrrm', 1), material('vdc', 2)]
    const parameters = [rectifier('vrrm', owners[0]!), rectifier('vdc', owners[1]!, { voltage: '100.0000VDC' })]
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, diodeRow('100.0000VDC'))

    expect(result.candidates.map((candidate) => [candidate.material, candidate.score, candidate.matchSource])).toEqual([
      ['vrrm', FULL, 'precise'],
      ['vdc', FULL, 'precise'],
    ])
    for (const candidate of result.candidates) {
      expect(candidate.reasonSummary).toContain('2/2')
      expect(candidate.scoreBreakdown).toMatchObject({ matchedParameters: 2, effectiveParameters: 2 })
    }
    // 只查了一次（第一档就查到），耐压的条件列出了直流这一边的全部写法；规格照旧存库里的写法
    expect(parameterWheres(find)).toHaveLength(1)
    // 清单末尾是匹配引擎带上的物料库范围（见 services/catalog.ts），这里只看业务条件
    expect(parameterWheres(find)[0]).toMatchObject({
      and: [{ packageKey: { equals: 'DO41' } }, { voltage: { in: voltageSpellingsOf('100.0000VDC') } }, { category: { contains: '二极管' } }, { library: expect.any(Object) }],
    })
    expect(voltageConditionsOf(find)).toEqual([[{ in: ['100.0000VDC', '100VDC', '100.0000VRRM', '100VRRM', '100.0000V', '100V'] }]])
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ spec: { voltage: '100.0000VRRM' }, params: { voltage: '100.0000VRRM' } })
  })

  it('行上写了 VRRM 的照留，与库里的 VDC 当同一种参数', async () => {
    const owner = material('vdc', 1)
    const { payload } = buildPayload({ materials: [owner], 'material-parameters': [rectifier('vdc', owner, { voltage: '100.0000VDC' })] })
    const result = await findCandidatesWithDiagnostics(payload, diodeRow('100.0000VRRM'))

    expect(result.candidates.map((candidate) => [candidate.material, candidate.score])).toEqual([['vdc', FULL]])
  })

  it('库里不带小数、不带字母的写法（25V）也是直流：对得上', async () => {
    const owners = [material('plain', 1, { category: '贴片陶瓷电容器', defaultPackage: '0603' })]
    const parameters = [
      {
        id: 'p-plain',
        material: owners[0],
        category: '贴片陶瓷电容器',
        package: '0603',
        packageKey: packageKeyOf('0603'),
        capacitance: '0.100000000uf',
        voltage: '25V',
      },
    ]
    const { payload } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, {
      manufacturerPN: '',
      packageRaw: '0603',
      description: '贴片电容 100nF 25V 0603',
      normalizedData: { parameterHints: { category: '电容类', package: '0603', capacitance: '0.100000000uf', voltage: '25.0000VDC' }, manufacturerPNs: [] },
    })

    expect(result.candidates.map((candidate) => [candidate.material, candidate.scoreBreakdown?.matchedParameters])).toEqual([['plain', 3]])
  })

  it('交流耐压不与直流互相折算：行上 275VAC 只查得到库里的 VAC，行上 275VDC 也查不到 VAC', async () => {
    const ownerOf = (id: string, order: number) => ({ ...material(id, order), category: 'X2安规薄膜电容器', defaultPackage: 'RADB15' })
    const owners = [ownerOf('ac', 1), ownerOf('dc', 2)]
    const base = { category: 'X2安规薄膜电容器', package: 'RADB15', packageKey: packageKeyOf('RADB15'), capacitance: '0.470000000uf' }
    const parameters = [
      { id: 'p-ac', material: owners[0], ...base, voltage: '275.0000VAC' },
      { id: 'p-dc', material: owners[1], ...base, voltage: '275.0000VDC' },
    ]
    const row = (voltage: string, description: string) => ({
      manufacturerPN: '',
      packageRaw: 'RADB15',
      description,
      normalizedData: { parameterHints: { category: '电容类', package: 'RADB15', capacitance: '0.470000000uf', voltage }, manufacturerPNs: [] },
    })
    const { payload, find } = buildPayload({ materials: owners, 'material-parameters': parameters })

    const alternating = await findCandidatesWithDiagnostics(payload, row('275.0000VAC', '安规电容 0.47uF 275VAC X2 RADB15'))
    expect(alternating.candidates.map((candidate) => candidate.material)).toEqual(['ac'])
    expect(alternating.candidates[0]?.scoreBreakdown).toMatchObject({ matchedParameters: 3, effectiveParameters: 3 })

    const direct = await findCandidatesWithDiagnostics(payload, row('275.0000VDC', '安规电容 0.47uF 275VDC X2 RADB15'))
    expect(direct.candidates.map((candidate) => candidate.material)).toEqual(['dc'])

    // 交流的条件里只有 VAC；行上写 VAC 时查不到库里的 VDC，所以直流的写法不出现在任何一次查询里
    expect(voltageConditionsOf(find)[0]).toEqual([{ in: ['275.0000VAC', '275VAC'] }])
    expect(JSON.stringify(voltageConditionsOf(find)[0])).not.toContain('275.0000VDC')
  })

  it('行上的写法认不出时按原文查：查不到不算对上', async () => {
    const owner = material('vrrm', 1)
    const { payload, find } = buildPayload({ materials: [owner], 'material-parameters': [rectifier('vrrm', owner)] })
    const result = await findCandidatesWithDiagnostics(payload, diodeRow('100V DC'))

    expect(result.candidates).toEqual([])
    // 三档各查了一次，耐压的条件都是按原文
    expect(voltageConditionsOf(find)).toEqual([[{ equals: '100V DC' }], [{ equals: '100V DC' }], [{ equals: '100V DC' }]])
  })

  it('并列判断按规范写法比规格：一只记 VDC、一只记 VRRM，同分不算并列，置信不降', async () => {
    const owners = [material('vrrm', 1), material('vdc', 2)]
    const parameters = [rectifier('vrrm', owners[0]!), rectifier('vdc', owners[1]!, { voltage: '100.0000VDC' })]
    const { payload } = buildPayload({ materials: owners, 'material-parameters': parameters })
    const result = await findCandidatesWithDiagnostics(payload, diodeRow('100.0000VDC'))

    expect(result.topTied).toBe(false)
    // 两只同分，规格按规范写法相同：都不降置信（84 分是中置信，两只都是）
    expect(result.candidates.map((candidate) => candidate.confidence)).toEqual(['medium', 'medium'])
  })
})
