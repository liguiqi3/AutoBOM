import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesForRow } from './simpleMatcher'
import { resolveMatchingPolicy } from './matchingPolicy'

// 匹配方案注入匹配器（v0.19.0）：用替身 payload 走完整的 findCandidatesForRow。
// 核心承诺：默认方案下的结果与引入方案之前完全一致；方案能改分值、数量、开关，并做物料过滤与优选制造商加分
const material = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  materialCode: `C-${id}`,
  manufacturerPN: `PN-${id}`,
  manufacturer: 'YAGEO',
  category: '电阻',
  defaultPackage: '0603',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: 1,
  ...extra,
})

// 一行的参数：封装 0603、阻值 10k、精度 1%，物料库里有两个全关参一致的料
const row = {
  manufacturerPN: '',
  packageRaw: '0603',
  refdes: 'R1',
  description: '贴片电阻 10kΩ ±1% 0603',
  normalizedData: { parameterHints: { category: '电阻', package: '0603', resistance: '10kΩ', tolerance: '±1%' } },
}
// 物料库里的一条参数记录：库里另存着封装键 packageKey（导入时与集合钩子写入），匹配按键比封装
const parameterDoc = (id: string) => ({
  id: `p-${id}`,
  package: '0603',
  packageKey: '0603',
  resistance: '10kΩ',
  tolerance: '±1%',
  category: '电阻',
  material: { ...material(id), id },
})

const buildPayload = (options: { parameters?: ReturnType<typeof parameterDoc>[]; materials?: ReturnType<typeof material>[]; truth?: unknown[] } = {}) => {
  const parameters = options.parameters ?? [parameterDoc('a'), parameterDoc('b')]
  const materials = options.materials ?? [material('a'), material('b')]
  const payload = {
    find: vi.fn(async (args: { collection: string; where?: Record<string, unknown> }) => {
      if (args.collection === 'material-parameters') return { docs: parameters }
      if (args.collection === 'materials') return { docs: materials }
      if (args.collection === 'truth-records') return { docs: options.truth ?? [] }
      return { docs: [] }
    }),
    findByID: vi.fn(async () => ({})),
  } as unknown as Payload
  return payload
}

const scores = (candidates: Array<{ score: number }>) => candidates.map((candidate) => candidate.score)
const ids = (candidates: Array<{ material: string }>) => candidates.map((candidate) => candidate.material)

describe('匹配方案注入匹配器', () => {
  it('默认方案：分值公式与引入方案之前一致（58 + 3 个关参 × 9 + 类别 8 = 93），两个候选都保留', async () => {
    const candidates = await findCandidatesForRow(buildPayload(), row)
    expect(ids(candidates)).toEqual(['a', 'b'])
    expect(scores(candidates)).toEqual([93, 93])
    expect(candidates[0].matchSource).toBe('precise')
    expect(candidates[0].reasonSummary).toContain('全关参绝对精准匹配')
  })

  it('方案改分值与数量：每个关参的分值、类别加分、候选上限都按方案来', async () => {
    const payload = buildPayload()
    const tuned = await findCandidatesForRow(payload, row, { policy: { version: 1, parameterPerMatch: 5, parameterCategoryBonus: 0, candidateLimit: 1 } })
    expect(tuned).toHaveLength(1)
    expect(tuned[0].score).toBe(58 + 3 * 5)
    const minMatched = await findCandidatesForRow(payload, row, { policy: { version: 1, parameterMinMatched: 5 } })
    expect(minMatched).toEqual([])
    // 最低得分门槛：高到把 93 分也挡掉
    expect(await findCandidatesForRow(payload, row, { policy: { version: 1, minScore: 95 } })).toEqual([])
  })

  it('禁用策略：关掉参数匹配后该行无候选；真值表的期望物料默认不参与匹配，方案里给了分数才当候选', async () => {
    expect(await findCandidatesForRow(buildPayload(), row, { policy: { version: 1, disabled: ['parameter'] } })).toEqual([])
    // 期望物料 t1 也要在物料库里：后置评分要读它的类别来确认真值
    const truthPayload = buildPayload({
      truth: [{ inputSignature: 'ACME|R\\d+|电阻|0603', expectedMaterial: 't1' }],
      materials: [material('a'), material('b'), material('t1')],
    })
    // 默认（分数 0）：期望物料不当候选，候选还是算法算出来的那两只——它是拿来核对结果的（清单第 180 节）
    const byDefault = await findCandidatesForRow(truthPayload, row, { customerName: 'ACME', policy: { version: 1 } })
    expect(ids(byDefault)).toEqual(['a', 'b'])
    expect(byDefault.some((candidate) => candidate.matchSource === 'truth')).toBe(false)
    // 方案里显式给了分数才当候选：基线 96 + 真值类别确认 6 = 102，被后置评分封顶到 99
    const withTruth = await findCandidatesForRow(truthPayload, row, { customerName: 'ACME', policy: { version: 1, truthExpectedScore: 96 } })
    expect(withTruth[0]).toMatchObject({ material: 't1', score: 99, matchSource: 'truth' })
    // 这个策略仍然可以单独关掉
    const withoutTruth = await findCandidatesForRow(truthPayload, row, { customerName: 'ACME', policy: { version: 1, truthExpectedScore: 96, disabled: ['truth'] } })
    expect(ids(withoutTruth)).not.toContain('t1')
    // 真值期望物料的基础分可调：把真值类别确认加分与封装加分都归零后，剩下的就是基线分本身
    const customScore = await findCandidatesForRow(truthPayload, row, {
      customerName: 'ACME',
      policy: { version: 1, truthExpectedScore: 80, truthBoost: 0, packageBonus: 0 },
    })
    expect(customScore.find((candidate) => candidate.material === 't1')?.score).toBe(80)
    // 方案能调后置加分的每一项：只留封装加分时 96 + 4 = 100，仍被后置评分封顶到 99
    const packageOnly = await findCandidatesForRow(truthPayload, row, { customerName: 'ACME', policy: { version: 1, truthExpectedScore: 96, truthBoost: 0 } })
    expect(packageOnly.find((candidate) => candidate.material === 't1')?.score).toBe(99)
    const lowerBase = await findCandidatesForRow(truthPayload, row, { customerName: 'ACME', policy: { version: 1, truthExpectedScore: 90, truthBoost: 0 } })
    expect(lowerBase.find((candidate) => candidate.material === 't1')?.score).toBe(90 + 4)
  })

  it('物料过滤：排除停产 / 未知生命周期、只推荐有效物料；默认方案不过滤', async () => {
    const mixed = [material('a'), material('b', { lifecycleStatus: 'eol' }), material('c', { lifecycleStatus: 'unknown' }), material('d', { isActive: false })]
    const parameters = [parameterDoc('a'), parameterDoc('b'), parameterDoc('c'), parameterDoc('d')]
    const payload = buildPayload({ parameters, materials: mixed })
    // 默认：四个都在（行为与之前一致——物料过滤是新能力，默认关闭）
    expect((await findCandidatesForRow(payload, row, { policy: { version: 1 } })).length).toBe(4)
    expect(ids(await findCandidatesForRow(payload, row, { policy: { version: 1, excludeLifecycle: ['eol', 'unknown'] } }))).toEqual(['a', 'd'])
    expect(ids(await findCandidatesForRow(payload, row, { policy: { version: 1, onlyActiveMaterials: true } }))).toEqual(['a', 'b', 'c'])
    expect(ids(await findCandidatesForRow(payload, row, { policy: { version: 1, excludeLifecycle: ['eol', 'unknown'], onlyActiveMaterials: true } }))).toEqual(['a'])
  })

  it('优选制造商：命中的候选加分并排到前面，理由里注明；不命中的不变', async () => {
    const materials = [material('a', { manufacturer: 'YAGEO' }), material('b', { manufacturer: 'UNI-ROYAL' }), material('c', { manufacturer: 'Samsung' })]
    const payload = buildPayload({ parameters: [parameterDoc('a'), parameterDoc('b'), parameterDoc('c')], materials })
    const preferred = await findCandidatesForRow(payload, row, { policy: { version: 1, preferredManufacturers: ['uni-royal'], preferredManufacturerBonus: 4 } })
    expect(ids(preferred)[0]).toBe('b')
    expect(preferred.find((candidate) => candidate.material === 'b')?.score).toBe(97)
    expect(preferred.find((candidate) => candidate.material === 'b')?.reasonSummary).toContain('优选制造商 UNI-ROYAL')
    expect(scores(preferred.filter((candidate) => candidate.material !== 'b'))).toEqual([93, 93])
    // 加分不超过 99
    const capped = await findCandidatesForRow(payload, row, { policy: { version: 1, preferredManufacturers: ['yageo'], preferredManufacturerBonus: 20 } })
    expect(capped.find((candidate) => candidate.material === 'a')?.score).toBe(99)
  })

  it('MPN 优先且禁用 PN 时只剩参数候选；方案的 order 在性能优先下生效', async () => {
    const payload = buildPayload()
    expect((await findCandidatesForRow(payload, row, { matchMode: 'MPN优先', policy: { version: 1, disabled: ['pn'] } })).length).toBe(2)
    const reordered = await findCandidatesForRow(payload, row, { policy: { version: 1, order: ['truth', 'parameter', 'pn'] } })
    expect(ids(reordered)).toEqual(['a', 'b'])
    expect(resolveMatchingPolicy({ version: 1 }).order).toEqual(['truth', 'pn', 'parameter'])
  })
})
