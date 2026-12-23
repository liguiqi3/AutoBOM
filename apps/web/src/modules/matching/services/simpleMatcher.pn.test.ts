import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics, jaroWinklerSimilarity } from './simpleMatcher'

// 料号匹配的收口：占位符不算料号；相近的料号只认两种情形——写法不同但字符一样，一边比另一边多出结尾的一段——
// 只差数字的、字母不同的、长度不同又不止是结尾多一段的都不算模糊命中。用替身 payload 走完整的 findCandidatesWithDiagnostics，
// 替身只实现物料与别名两个集合上「一个字段、一个条件」的查询（料号精确与模糊扫描发的都是这种查询）
type Doc = Record<string, unknown>

const material = (id: string, manufacturerPN: string): Doc => ({ id, materialCode: `C-${id}`, manufacturerPN, libraryOrder: 1 })

// 匹配引擎给每次物料查询都带上了「物料库在……之内」的范围条件（见 services/catalog.ts），形如 { and: [原条件, { library: … }] }：
// 替身只认「一个字段、一个条件」的查询，判定前先把范围摘掉
const unscoped = (where?: Where): Where | undefined => {
  const conjuncts = (where as { and?: Where[] } | undefined)?.and
  const last = Array.isArray(conjuncts) ? conjuncts[conjuncts.length - 1] : undefined
  return conjuncts?.length === 2 && last && Object.keys(last).length === 1 && 'library' in last ? conjuncts[0] : where
}

const filterByWhere = (docs: Doc[], where?: Where): Doc[] => {
  where = unscoped(where)
  if (!where) return docs
  const [[field, condition]] = Object.entries(where)
  const [[operator, value]] = Object.entries(condition as Record<string, unknown>)
  return docs.filter((doc) =>
    operator === 'equals' ? String(doc[field] ?? '') === String(value) : String(doc[field] ?? '').includes(String(value ?? '')),
  )
}

const buildPayload = (materials: Doc[], aliases: Doc[] = []) => {
  const find = vi.fn(async (args: { collection: string; where?: Where }) => {
    if (args.collection === 'materials') return { docs: filterByWhere(materials, args.where) }
    if (args.collection === 'material-aliases') return { docs: filterByWhere(aliases, args.where) }
    return { docs: [] }
  })
  return { payload: { find, findByID: vi.fn(async () => ({})) } as unknown as Payload, find }
}

// 替身上收到过的料号查询：每一条是「字段名 = 查找值」
const pnQueries = (find: { mock: { calls: unknown[][] } }) =>
  find.mock.calls.flatMap(([args]) => {
    const where = unscoped((args as { where?: Where }).where) as Record<string, Record<string, unknown>> | undefined
    if (!where) return []
    return Object.entries(where).map(([field, condition]) => `${field} ${Object.keys(condition)[0]} ${Object.values(condition)[0]}`)
  })

// 这一行只有料号：没有参数提示、没有描述，结果只反映料号这一路
const pnRow = (manufacturerPN: string, manufacturerPNs: unknown[] = [manufacturerPN]) => ({
  manufacturerPN,
  normalizedData: { manufacturerPNs },
})

describe('料号占位符按没有料号处理', () => {
  it.each(['/', '//', '无', 'N/A', 'n/a', '-', 'TBD', '待定'])('料号是「%s」的行：没有料号，不去找，也不报「料号不在物料库」', async (pn) => {
    // 物料库里恰好有一只料的料号就是「/」：它不能被找出来
    const { payload, find } = buildPayload([material('slash', '/')])
    const result = await findCandidatesWithDiagnostics(payload, pnRow(pn))
    expect(result.candidates).toEqual([])
    expect(result.diagnostics).toMatchObject({ hasPN: false, stageHits: { pn: 0 } })
    expect(result.unmatchedReason).toBe('no_identifiable_fields')
    // 料号这一路没有发过任何查询
    expect(pnQueries(find)).toEqual([])
  })

  it('几个料号里夹着占位符：只用真料号去找', async () => {
    const { payload, find } = buildPayload([material('ten-k', 'RC0603FR-0710KL'), material('slash', '/')])
    const result = await findCandidatesWithDiagnostics(payload, pnRow('RC0603FR-0710KL', ['/', 'RC0603FR-0710KL', '无']))
    expect(result.candidates.map((candidate) => candidate.material)).toEqual(['ten-k'])
    expect(result.diagnostics).toMatchObject({ hasPN: true, stageHits: { pn: 1 } })
    expect(pnQueries(find)).toEqual([
      'manufacturerPN equals RC0603FR-0710KL',
      'aliasValue equals RC0603FR-0710KL',
    ])
  })
})

describe('相近的料号只认两种情形：写法不同但字符一样，一边比另一边多出结尾的一段', () => {
  // 10kΩ 与 15kΩ：Jaro-Winkler 给出 98%，不做区分的话是一只高分候选
  const row = pnRow('RC0603FR-0715KL')

  it('物料库里的同系列另一只料不再成为候选，这一行照旧报「料号不在物料库」', async () => {
    expect(jaroWinklerSimilarity('RC0603FR-0715KL', 'RC0603FR-0710KL')).toBeGreaterThanOrEqual(0.95)
    const { payload } = buildPayload([material('ten-k', 'RC0603FR-0710KL')])
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(result.candidates).toEqual([])
    expect(result.diagnostics).toMatchObject({ hasPN: true, rawCandidateCount: 0, stageHits: { pn: 0 } })
    expect(result.unmatchedReason).toBe('pn_not_in_library')
  })

  it('别名上的同系列另一只料同样跳过', async () => {
    const aliases = [{ id: 'a1', aliasValue: 'RC0603FR-0710KL', material: { id: 'ten-k', materialCode: 'C-ten-k' } }]
    const result = await findCandidatesWithDiagnostics(buildPayload([], aliases).payload, row)
    expect(result.candidates).toEqual([])
  })

  it('字母不同的相近料号（精度 F 对 J）是另一只料：相似度够也不进候选', async () => {
    const { payload } = buildPayload([material('five-percent', 'RC0603JR-0715KL')])
    const result = await findCandidatesWithDiagnostics(payload, row)
    expect(jaroWinklerSimilarity('RC0603FR-0715KL', 'RC0603JR-0715KL')).toBeGreaterThanOrEqual(0.9)
    expect(result.candidates).toEqual([])
    expect(result.unmatchedReason).toBe('pn_not_in_library')
  })

  it('长度不同、又不止是结尾多出一段的相近料号也是另一只料：不进候选', async () => {
    // 10K0 与 150K：数字一样、字母 K 的位置不同
    const { payload } = buildPayload([material('hundred-fifty-k', 'CRCW0603150KFKEB')])
    const result = await findCandidatesWithDiagnostics(payload, pnRow('CRCW060310K0FKEB'))
    expect(jaroWinklerSimilarity('CRCW060310K0FKEB', 'CRCW0603150KFKEB')).toBeGreaterThanOrEqual(0.95)
    expect(result.candidates).toEqual([])
  })

  it('一边比另一边多出结尾的一段（包装后缀、料号被截断）：仍是模糊命中，理由里写明', async () => {
    const { payload } = buildPayload([material('suffixed', 'RC0603FR-0715KL-115'), material('full', 'RS-03K1002F')])
    const result = await findCandidatesWithDiagnostics(payload, row)
    const score = Math.round(jaroWinklerSimilarity('RC0603FR-0715KL', 'RC0603FR-0715KL-115') * 100)
    expect(score).toBeGreaterThanOrEqual(90)
    expect(result.candidates).toHaveLength(1)
    const [candidate] = result.candidates
    expect(candidate).toMatchObject({ material: 'suffixed', matchSource: 'pn', score, confidence: 'medium' })
    expect(candidate?.scoreBreakdown).toMatchObject({ pnFuzzy: score, matchedPN: 'RC0603FR-0715KL-115', matchedSource: 'materialPN' })
    expect(candidate?.reasonSummary).toContain('模糊匹配 RC0603FR-0715KL -> RC0603FR-0715KL-115')
    expect(candidate?.evidence?.map((item) => item.kind)).toContain('pn_fuzzy')
    // 行上的料号比库里的长（库里是去掉结尾一段的写法）：同样是模糊命中
    const truncated = await findCandidatesWithDiagnostics(buildPayload([material('full', 'RS-03K1002F')]).payload, pnRow('RS-03K1002FT'))
    expect(truncated.candidates).toHaveLength(1)
    expect(truncated.candidates[0]).toMatchObject({ material: 'full', matchSource: 'pn' })
    expect(truncated.candidates[0]?.reasonSummary).toContain('模糊匹配')
  })

  it('写法不同但字符一样（只差分隔符、空格）：相似度 100%，当作同一只料', async () => {
    const result = await findCandidatesWithDiagnostics(buildPayload([material('spaced', 'WR08X301JTL')]).payload, pnRow('WR08X301 JTL'))
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({ material: 'spaced', matchSource: 'pn', score: 100, confidence: 'high' })
    expect(result.candidates[0]?.scoreBreakdown).toMatchObject({ pnFuzzy: 100 })
    // 别名上只差连字符
    const aliases = [{ id: 'a1', aliasValue: 'RC0603FR0715KL', material: { id: 'spaced', materialCode: 'C-spaced' } }]
    const aliased = await findCandidatesWithDiagnostics(buildPayload([], aliases).payload, pnRow('RC0603FR-0715KL'))
    expect(aliased.candidates).toHaveLength(1)
    expect(aliased.candidates[0]).toMatchObject({ material: 'spaced', score: 100, confidence: 'high' })
  })
})
