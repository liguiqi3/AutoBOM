import { describe, expect, it } from 'vitest'

import { diffBomVersions, parseRefdesTokens, type BomDiffRowInput } from './diff'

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

describe('parseRefdesTokens', () => {
  it('支持多种分隔符、区间展开与自然排序', () => {
    expect(parseRefdesTokens('R10, R2; R1-R3')).toEqual(['R1', 'R2', 'R3', 'R10'])
    expect(parseRefdesTokens('C1~C3，C12')).toEqual(['C1', 'C2', 'C3', 'C12'])
    expect(parseRefdesTokens('')).toEqual([])
  })
})

describe('diffBomVersions', () => {
  it('准确识别未变化、位号移动、变更、新增与删除五类差异', () => {
    const base: BomDiffRowInput[] = [
      // 未变化（位号顺序不同但集合一致）
      row('b1', 1, { refdes: 'R2, R1', manufacturerPN: 'RC0603-10K', description: '贴片电阻 10k 0603', packageRaw: '0603', qty: 2 }),
      // 位号移动（规格与数量完全未变，C1-C2 变成 C1,C5）
      row('b2', 2, { refdes: 'C1-C2', manufacturerPN: 'GRM188-100N', description: '贴片电容 100nF 0603', packageRaw: '0603', qty: 2 }),
      // 变更（同位号 U1 换了料号与描述）
      row('b3', 3, { refdes: 'U1', manufacturerPN: 'STM32F103C8T6', description: 'MCU 64K', packageRaw: 'LQFP48', qty: 1 }),
      // 删除（仅旧版存在）
      row('b4', 4, { refdes: 'D9', manufacturerPN: '1N4148W', description: '二极管', packageRaw: 'SOD-123', qty: 1 }),
    ]
    const target: BomDiffRowInput[] = [
      row('t1', 1, { refdes: 'R1,R2', manufacturerPN: 'rc0603-10k', description: '贴片电阻  10k 0603', packageRaw: '0603', qty: 2 }),
      row('t2', 2, { refdes: 'C1, C5', manufacturerPN: 'GRM188-100N', description: '贴片电容 100nF 0603', packageRaw: '0603', qty: 2 }),
      row('t3', 3, { refdes: 'U1', manufacturerPN: 'STM32F103CBT6', description: 'MCU 128K', packageRaw: 'LQFP48', qty: 1 }),
      // 新增（仅新版存在）
      row('t4', 4, { refdes: 'L1', manufacturerPN: 'SLF7045T-100M', description: '电感 10uH', packageRaw: '7045', qty: 1 }),
    ]

    const result = diffBomVersions(base, target)
    expect(result.summary).toEqual({
      baseRowCount: 4,
      targetRowCount: 4,
      unchanged: 1,
      refdesMoved: 1,
      changed: 1,
      added: 1,
      removed: 1,
    })

    const byTarget = new Map(result.entries.filter((e) => e.target).map((e) => [e.target!.rowId, e]))
    expect(byTarget.get('t1')?.kind).toBe('unchanged')
    expect(byTarget.get('t1')?.changes).toEqual([])

    const moved = byTarget.get('t2')!
    expect(moved.kind).toBe('refdes_moved')
    expect(moved.addedRefdes).toEqual(['C5'])
    expect(moved.removedRefdes).toEqual(['C2'])
    expect(moved.changes.map((c) => c.field)).toEqual(['refdes'])

    const changed = byTarget.get('t3')!
    expect(changed.kind).toBe('changed')
    expect(changed.changes.map((c) => c.field)).toEqual(['manufacturerPN', 'description'])

    expect(byTarget.get('t4')?.kind).toBe('added')
    const removed = result.entries.find((e) => e.kind === 'removed')
    expect(removed?.base?.rowId).toBe('b4')
  })

  it('无位号行按料号对齐识别数量变化，不误报为删除+新增', () => {
    const base = [row('b1', 1, { customerPartNumber: 'CPN-001', description: '螺丝 M3', qty: 4 })]
    const target = [row('t1', 1, { customerPartNumber: 'CPN-001', description: '螺丝 M3', qty: 6 })]
    const result = diffBomVersions(base, target)
    expect(result.summary.changed).toBe(1)
    expect(result.summary.added).toBe(0)
    expect(result.summary.removed).toBe(0)
    expect(result.entries[0].changes).toEqual([{ field: 'qty', before: '4', after: '6' }])
  })

  it('两边都有位号且不相交时，同一料号不算同一行：删除一行、新增一行', () => {
    const base = [row('b1', 1, { refdes: 'R3', manufacturerPN: 'PN-A', description: '电阻', qty: 1 })]
    const target = [row('t1', 1, { refdes: 'L1', manufacturerPN: 'PN-A', description: '电感', qty: 1 })]
    const result = diffBomVersions(base, target)
    expect(result.summary).toMatchObject({ changed: 0, added: 1, removed: 1, unchanged: 0, refdesMoved: 0 })
  })
})
