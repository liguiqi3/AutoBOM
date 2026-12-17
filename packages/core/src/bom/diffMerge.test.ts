import { describe, expect, it } from 'vitest'

import { diffBomVersions, type BomDiffRowInput } from './diff'
import { conversionStateOf, diffEntryKey, entryNeedsChoice, isSamePart, mergeBomDiff, resolutionOf } from './diffMerge'

const row = (id: string, rowNo: number, fields: Partial<BomDiffRowInput> = {}): BomDiffRowInput => ({
  rowId: id,
  rowNo,
  refdes: '',
  customerPartNumber: '',
  manufacturerPN: '',
  description: '',
  packageRaw: '',
  qty: null,
  layer: '',
  ...fields,
})

// 两个文件：旧文件 5 行（R1 未变化、R2 位号移动、R3 换了料、R4 数量变了、R5 新文件里删了），新文件另有新增行 L1
const base = [
  row('L1', 1, { refdes: 'R1', manufacturerPN: 'PN-A', qty: 1 }),
  row('L2', 2, { refdes: 'R2, R3', manufacturerPN: 'PN-A', qty: 2 }),
  row('L3', 3, { refdes: 'R4', manufacturerPN: 'PN-B', qty: 1 }),
  row('L4', 4, { refdes: 'R5', manufacturerPN: 'PN-C', qty: 5 }),
  row('L5', 5, { refdes: 'R6', manufacturerPN: 'PN-D', qty: 1 }),
]
const target = [
  row('R1', 1, { refdes: 'R1', manufacturerPN: 'PN-A', qty: 1 }),
  row('R2', 2, { refdes: 'R2, R9', manufacturerPN: 'PN-A', qty: 2 }),
  row('R3', 3, { refdes: 'R4', manufacturerPN: 'PN-X', qty: 1 }),
  row('R4', 4, { refdes: 'R5', manufacturerPN: 'PN-C', qty: 8 }),
  row('R5', 5, { refdes: 'L1', manufacturerPN: 'PN-L', qty: 1 }),
]

describe('两个文件对比的取舍与合并', () => {
  it('未变化的行不用定，其余四类都要定；键按新版行、没有新版行时按旧版行', () => {
    const diff = diffBomVersions(base, target)
    expect(diff.summary).toMatchObject({ unchanged: 1, refdesMoved: 1, changed: 2, added: 1, removed: 1 })
    const byKind = Object.fromEntries(diff.entries.map((entry) => [entry.kind, entry]))
    expect(entryNeedsChoice(byKind.unchanged)).toBe(false)
    for (const kind of ['refdes_moved', 'changed', 'added', 'removed'] as const) expect(entryNeedsChoice(byKind[kind])).toBe(true)
    expect(diffEntryKey(diff.entries.find((entry) => entry.kind === 'changed' && entry.target?.rowId === 'R3')!)).toBe('R3')
    expect(diffEntryKey(byKind.removed)).toBe('L5')
    expect(diffEntryKey(byKind.added)).toBe('R5')
  })

  it('没有给取舍的差异算没定，给了就按取舍', () => {
    const diff = diffBomVersions(base, target)
    const changed = diff.entries.find((entry) => entry.kind === 'changed' && entry.target?.rowId === 'R3')!
    expect(resolutionOf(changed, {})).toBe('undecided')
    expect(resolutionOf(changed, { R3: 'base' })).toBe('base')
    expect(resolutionOf(changed, { R3: 'target' })).toBe('target')
    const unchanged = diff.entries.find((entry) => entry.kind === 'unchanged')!
    expect(resolutionOf(unchanged, {})).toBe('unchanged')
  })

  it('全部采用右侧：结果就是新文件的行，按新版行号排', () => {
    const diff = diffBomVersions(base, target)
    const { rows, summary } = mergeBomDiff(diff, {})
    expect(summary).toMatchObject({ total: 1, unchanged: 1, taken: 0, kept: 0, undecided: 5 })
    expect(rows.map((item) => item.rowId)).toEqual(['R1'])
    const all = mergeBomDiff(diff, { R2: 'target', R3: 'target', R4: 'target', R5: 'target', L5: 'target' })
    expect(all.summary).toEqual({ total: 5, unchanged: 1, taken: 4, kept: 0, undecided: 0 })
    expect(all.rows.map((item) => item.rowId)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5'])
    expect(all.rows.every((item) => item.resolution !== 'undecided')).toBe(true)
  })

  it('保留左侧的行取旧文件的值；保留一条被删除的行时它按原来的行号插回结果；新增的行保留左侧就是不要它', () => {
    const diff = diffBomVersions(base, target)
    const { rows, summary } = mergeBomDiff(diff, { R2: 'target', R3: 'base', R4: 'base', R5: 'base', L5: 'base' })
    expect(summary).toEqual({ total: 5, unchanged: 1, taken: 1, kept: 3, undecided: 0 })
    expect(rows.map((item) => `${item.rowId}:${item.manufacturerPN}:${item.qty ?? ''}:${item.resolution}`)).toEqual([
      'R1:PN-A:1:unchanged',
      'R2:PN-A:2:target',
      'L3:PN-B:1:base',
      'L4:PN-C:5:base',
      'L5:PN-D:1:base',
    ])
    expect(rows.some((item) => item.rowId === 'R5')).toBe(false)
  })

  it('键对不上的取舍不改变任何一条差异', () => {
    const diff = diffBomVersions(base, target)
    const withNoise = mergeBomDiff(diff, { 'no-such-row': 'base' })
    expect(withNoise.summary.undecided).toBe(5)
  })

  it('保留下来的被删除行插回原来的位置：排在旧文件里它后面第一行还在新文件里的那一行之前；后面都没有了就排在最后', () => {
    const lines = ['A', 'B', 'C', 'D', 'E']
    const old = lines.map((refdes, index) => row(`L${index + 1}`, index + 1, { refdes, manufacturerPN: `PN-${refdes}` }))
    const next = ['A', 'D', 'E'].map((refdes, index) => row(`R${index + 1}`, index + 1, { refdes, manufacturerPN: `PN-${refdes}` }))
    // 新文件删掉了 B、C：两行都保留下来，回到 A 与 D 之间（新行号比旧行号小，不能拿旧行号直接去比）
    const both = mergeBomDiff(diffBomVersions(old, next), { L2: 'base', L3: 'base' })
    expect(both.summary).toEqual({ total: 5, unchanged: 3, taken: 0, kept: 2, undecided: 0 })
    expect(both.rows.map((item) => item.refdes)).toEqual(['A', 'B', 'C', 'D', 'E'])
    // 只保留末尾被删除的 B、C 之后没有还在新文件里的行：排在最后
    const tail = mergeBomDiff(diffBomVersions(old, next.slice(0, 1)), { L2: 'base', L3: 'base' })
    expect(tail.rows.map((item) => item.refdes)).toEqual(['A', 'B', 'C'])
    // 只保留 B（C 不要）：C 的位置空出来，B 仍在 D 之前
    const onlyB = mergeBomDiff(diffBomVersions(old, next), { L2: 'base', L3: 'target' })
    expect(onlyB.rows.map((item) => item.refdes)).toEqual(['A', 'B', 'D', 'E'])
    // 只保留 C：它的旧行号（3）不比 E 的新行号（3）小，拿两种行号直接比会排到 E 前后不分，甚至排到 D 后面
    const onlyC = mergeBomDiff(diffBomVersions(old, next), { L2: 'target', L3: 'base' })
    expect(onlyC.rows.map((item) => item.refdes)).toEqual(['A', 'C', 'D', 'E'])
  })
})

describe('转换对比里一行的状态', () => {
  it('没有人工结论时：有候选是待定，没有候选是未匹配，还没匹配的是等待', () => {
    expect(conversionStateOf({ currentStatus: 'matched', candidateCount: 2 })).toBe('pending')
    expect(conversionStateOf({ currentStatus: 'needs_review', candidateCount: 0 })).toBe('unmatched')
    expect(conversionStateOf({ currentStatus: 'unprocessed', candidateCount: 0 })).toBe('waiting')
    expect(conversionStateOf({ currentStatus: 'parsed', candidateCount: 0 })).toBe('waiting')
  })

  it('人工确认的物料与原始料号相同是保留原厂，不同是已替代；原始文件没给料号时算已替代', () => {
    expect(conversionStateOf({ currentStatus: 'confirmed', originalManufacturerPN: 'rc0603fr-0710kl', decidedManufacturerPN: 'RC0603FR-0710KL', candidateCount: 1 })).toBe('kept')
    expect(conversionStateOf({ currentStatus: 'confirmed', originalManufacturerPN: 'RC0603FR-0710KL', decidedManufacturerPN: 'RC0603FR-0715KL', candidateCount: 1 })).toBe('substituted')
    expect(conversionStateOf({ currentStatus: 'confirmed', originalManufacturerPN: '', decidedManufacturerPN: 'RC0603FR-0710KL', candidateCount: 1 })).toBe('substituted')
  })

  it('驳回全部候选是保留原厂，忽略是已忽略；结论里的动作与行状态不一致时以动作为准', () => {
    expect(conversionStateOf({ currentStatus: 'rejected', candidateCount: 3 })).toBe('kept')
    expect(conversionStateOf({ currentStatus: 'needs_review', action: 'reject_all', candidateCount: 3 })).toBe('kept')
    expect(conversionStateOf({ currentStatus: 'ignored', candidateCount: 0 })).toBe('ignored')
    expect(conversionStateOf({ currentStatus: 'matched', action: 'ignore_row', candidateCount: 1 })).toBe('ignored')
  })

  it('isSamePart 忽略大小写与空白，任一边没有料号就不算同一只', () => {
    expect(isSamePart(' pn-a ', 'PN-A')).toBe(true)
    expect(isSamePart('RC0603FR  0710KL', 'RC0603FR 0710KL')).toBe(true)
    expect(isSamePart('', '')).toBe(false)
    expect(isSamePart(null, 'PN-A')).toBe(false)
    expect(isSamePart('PN-A', 'PN-B')).toBe(false)
  })
})
