import { packageKeyOf } from '@autobom/core'
import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

// 参数匹配一次查询取回的记录数有上限（候选上限的 8 倍，至少 30 条）。命中的比它多时，数据库先给哪一批取决于执行计划
// （换一个索引就换一批），同分的候选会因此无故轮换。所以命中比一次取回的多时，全部取回来再排。
// 这里的替身照数据库的样子做事：带关联的查询最多给前一批（按「执行计划」的先后），不带关联的查询全给，并报 totalDocs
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

// planOrder：数据库「执行计划」给出的先后；库序 libraryOrder 按下标递增（m-000 最靠前），与执行计划的先后相反
const buildLibrary = (count: number) => {
  const materials: Doc[] = []
  const parameters: Doc[] = []
  for (let index = 0; index < count; index += 1) {
    const id = `m-${String(index).padStart(3, '0')}`
    materials.push({ id, materialCode: `C-${String(index).padStart(3, '0')}`, manufacturerPN: `PN-${index}`, category: '稳压二极管', defaultPackage: 'SOD-323', lifecycleStatus: 'active', isActive: true, libraryOrder: index + 1 })
    parameters.push({ id: `p-${index}`, material: id, category: '稳压二极管', package: 'SOD-323', packageKey: packageKeyOf('SOD-323'), voltage: '6.3V', power: '0.3W' })
  }
  return { materials, parameters }
}

const buildPayload = (parameters: Doc[], materials: Doc[], planOrder: Doc[]) => {
  const find = vi.fn(async (args: { collection: string; where?: Where; depth?: number; limit?: number }) => {
    if (args.collection === 'material-parameters') {
      const hit = parameters.filter((doc) => matches(doc, args.where))
      // 带关联的查询（第一次）：按执行计划的先后截断；不带关联的查询（全部取回）：全给
      const docs = (args.depth === 0 ? hit : planOrder.filter((doc) => hit.includes(doc))).slice(0, args.limit ?? 10)
      // 不带关联时给的是物料 ID
      return { docs: args.depth === 0 ? docs.map((doc) => ({ ...doc, material: String(doc.material) })) : docs.map((doc) => ({ ...doc, material: materials.find((item) => item.id === doc.material) })), totalDocs: hit.length }
    }
    if (args.collection === 'materials') return { docs: materials.filter((doc) => matches(doc, args.where)) }
    return { docs: [] }
  })
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, find }
}

const row = {
  manufacturerPN: '',
  packageRaw: 'SOD-323',
  description: '稳压二极管 6.3V',
  normalizedData: { parameterHints: { category: '二极管类', package: 'SOD-323', voltage: '6.3V', power: '0.3W' }, manufacturerPNs: [] },
}

describe('参数候选超过一次查询取回的条数时，全部取回来再排', () => {
  it('同分的候选按库序排在前面，而不是按数据库先给的那一批', async () => {
    const { materials, parameters } = buildLibrary(45)
    // 执行计划的先后与库序相反：先取回的 40 条里没有库序最靠前的那 5 只
    const { payload, find } = buildPayload(parameters, materials, [...parameters].reverse())
    const result = await findCandidatesWithDiagnostics(payload, row)

    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['m-000', 'm-001', 'm-002', 'm-003', 'm-004'])
    expect(result.candidates.every((candidate) => candidate.score === 93)).toBe(true)
    // 第一次带关联的查询照旧只取一批；随后不带关联地全部取回，再取这些物料
    const parameterQueries = (find.mock.calls as Array<[{ collection: string; depth?: number; limit?: number }]>).filter(([args]) => args.collection === 'material-parameters')
    expect(parameterQueries.map(([args]) => [args.depth, args.limit])).toEqual([
      [1, 40],
      [0, 45],
    ])
    expect((find.mock.calls as Array<[{ collection: string }]>).filter(([args]) => args.collection === 'materials')).toHaveLength(1)
  })

  it('命中没有超过一次取回的条数时不多查', async () => {
    const { materials, parameters } = buildLibrary(12)
    const { payload, find } = buildPayload(parameters, materials, parameters)
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['m-000', 'm-001', 'm-002', 'm-003', 'm-004'])
    expect((find.mock.calls as Array<[{ collection: string }]>).filter(([args]) => args.collection === 'material-parameters')).toHaveLength(1)
  })

  it('命中多得离谱（超过 2000 条）时不全部取回，只排先取回的那一批', async () => {
    const { materials, parameters } = buildLibrary(2005)
    const { payload, find } = buildPayload(parameters, materials, [...parameters].reverse())
    const result = await findCandidatesWithDiagnostics(payload, row)
    // 先取回的那一批是执行计划给的前 40 条（m-2004 到 m-1965），候选从这里面按库序排：库序最靠前的是 m-1965
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['m-1965', 'm-1966', 'm-1967', 'm-1968', 'm-1969'])
    const parameterQueries = (find.mock.calls as Array<[{ collection: string; depth?: number }]>).filter(([args]) => args.collection === 'material-parameters')
    expect(parameterQueries).toHaveLength(1)
    expect(parameterQueries[0][0].depth).toBe(1)
  })
})
