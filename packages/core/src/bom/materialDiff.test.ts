import { describe, expect, it } from 'vitest'

import { diffBomVersions, type BomDiffRowInput } from './diff'
import { summarizeBomMaterials, type BomRowMaterial } from './materialDiff'

const row = (rowId: string, rowNo: number, patch: Partial<BomDiffRowInput>): BomDiffRowInput => ({
  rowId,
  rowNo,
  refdes: '',
  customerPartNumber: '',
  manufacturerPN: '',
  description: '电阻 10k 0603',
  packageRaw: '0603',
  qty: null,
  layer: '',
  ...patch,
})

const mat = (code: string, source: BomRowMaterial['source'] = 'review'): BomRowMaterial => ({ code, name: `物料 ${code}`, source })

const materials = (base: Record<string, BomRowMaterial | undefined> = {}, target: Record<string, BomRowMaterial | undefined> = {}) => ({
  base: new Map(Object.entries(base).filter((pair): pair is [string, BomRowMaterial] => Boolean(pair[1]))),
  target: new Map(Object.entries(target).filter((pair): pair is [string, BomRowMaterial] => Boolean(pair[1]))),
})

const byKey = (result: ReturnType<typeof summarizeBomMaterials>, key: string) => {
  const entry = result.entries.find((item) => item.key === key)
  if (!entry) throw new Error(`没有 ${key} 这一组`)
  return entry
}

describe('summarizeBomMaterials：按物料归组', () => {
  it('新版还没对上物料时，按原厂料号接到旧版确认过的物料上，算出用量增减与位号变化', () => {
    const diff = diffBomVersions(
      [row('b1', 1, { refdes: 'R1 R2', manufacturerPN: 'ABC', qty: 2 }), row('b2', 2, { refdes: 'C1', manufacturerPN: 'XYZ', qty: 1 })],
      [row('t1', 1, { refdes: 'R1 R2 R3', manufacturerPN: 'ABC', qty: 3 }), row('t2', 2, { refdes: 'C1', manufacturerPN: 'XYZ', qty: 1 })],
    )
    const result = summarizeBomMaterials(diff, materials({ b1: mat('M-100'), b2: mat('M-200') }))

    expect(result.summary).toEqual({
      baseMaterials: 2,
      targetMaterials: 2,
      added: 0,
      removed: 0,
      qtyIncreased: 1,
      qtyDecreased: 0,
      refdesChanged: 0,
      unchanged: 1,
      swaps: 0,
    })
    const increased = byKey(result, 'mat:M-100')
    expect(increased).toMatchObject({ matched: true, materialCode: 'M-100', materialName: '物料 M-100', manufacturerPN: 'ABC', kind: 'qty_increased', qtyDelta: 1 })
    expect(increased.base).toMatchObject({ qty: 2, rowCount: 1, rowNos: [1], refdes: ['R1', 'R2'], source: 'review', decidedRows: 1 })
    expect(increased.target).toMatchObject({ qty: 3, rowCount: 1, refdes: ['R1', 'R2', 'R3'], source: '', decidedRows: 0, incompleteQty: false })
    expect(increased.addedRefdes).toEqual(['R3'])
    expect(increased.removedRefdes).toEqual([])
    expect(byKey(result, 'mat:M-200')).toMatchObject({ kind: 'unchanged', qtyDelta: 0 })
  })

  it('同一个位号换了物料：旧物料记「被替代」，新物料记「替代了」，换料按对计', () => {
    const diff = diffBomVersions([row('b5', 5, { refdes: 'U1', manufacturerPN: 'OLD' })], [row('t5', 5, { refdes: 'U1', manufacturerPN: 'NEW' })])
    const result = summarizeBomMaterials(diff, materials({ b5: mat('M-001') }, { t5: mat('M-009') }))

    expect(result.summary).toMatchObject({ added: 1, removed: 1, swaps: 1 })
    expect(byKey(result, 'mat:M-001')).toMatchObject({
      kind: 'removed',
      target: null,
      replacedBy: [{ key: 'mat:M-009', code: 'M-009', name: '物料 M-009', manufacturerPN: 'NEW', refdes: 'U1', rowNos: [5] }],
      replaces: [],
    })
    expect(byKey(result, 'mat:M-009')).toMatchObject({
      kind: 'added',
      base: null,
      replaces: [{ key: 'mat:M-001', code: 'M-001', name: '物料 M-001', manufacturerPN: 'OLD', refdes: 'U1', rowNos: [5] }],
    })
  })

  it('都没对上物料时按原厂料号归组（不算对上了物料）；用量缺失的行照常计入位号', () => {
    const diff = diffBomVersions(
      [row('b7', 7, { refdes: 'D1 D2', manufacturerPN: 'CAP-10U', qty: 2 }), row('b8', 8, { refdes: 'D9', manufacturerPN: 'CAP-10U', qty: null })],
      [row('t7', 7, { refdes: 'D1 D2 D3 D4', manufacturerPN: 'CAP-10U', qty: 4 }), row('t8', 8, { refdes: 'D9', manufacturerPN: 'CAP-10U', qty: null })],
    )
    const result = summarizeBomMaterials(diff, materials())

    const group = byKey(result, 'mpn:CAP-10U')
    expect(group).toMatchObject({ matched: false, materialCode: '', manufacturerPN: 'CAP-10U', kind: 'qty_increased', qtyDelta: 2 })
    expect(group.base).toMatchObject({ qty: 2, rowCount: 2, incompleteQty: true, rowNos: [7, 8] })
    expect(group.addedRefdes).toEqual(['D3', 'D4'])
    expect(group.removedRefdes).toEqual([])
    expect(result.entries).toHaveLength(1)
  })

  it('只有一边出现的物料：删掉的排在新增加的前面', () => {
    const diff = diffBomVersions([row('b9', 9, { refdes: 'E1', manufacturerPN: 'GONE' })], [row('t10', 10, { refdes: 'F1', manufacturerPN: 'NEWP' })])
    const result = summarizeBomMaterials(diff, materials())

    expect(result.summary).toMatchObject({ added: 1, removed: 1, swaps: 0 })
    expect(result.entries.map((entry) => [entry.kind, entry.key])).toEqual([
      ['removed', 'mpn:GONE'],
      ['added', 'mpn:NEWP'],
    ])
    expect(result.entries[0].removedRefdes).toEqual(['E1'])
    expect(result.entries[1].addedRefdes).toEqual(['F1'])
  })

  it('同一个料号对上过两个物料时，原厂料号的对照取有人工结论的那个', () => {
    const diff = diffBomVersions(
      [row('b1', 1, { refdes: 'H1', manufacturerPN: 'SHARED' }), row('b2', 2, { refdes: 'H2', manufacturerPN: 'SHARED' })],
      [row('t1', 1, { refdes: 'H1 H2', manufacturerPN: 'SHARED' })],
    )
    const result = summarizeBomMaterials(diff, materials({ b1: mat('M-300', 'review'), b2: mat('M-301', 'auto') }))

    // 没对上物料的那一行按对照并进 M-300；b2 自己对上的是自动匹配的 M-301，按它自己的编码归组
    expect(result.entries.map((entry) => [entry.key, entry.kind])).toEqual([
      ['mat:M-301', 'removed'],
      ['mat:M-300', 'refdes_changed'],
    ])
    expect(result.entries[1]).toMatchObject({ base: { rowCount: 1, decidedRows: 1 }, target: { rowCount: 1, source: '' } })
  })

  it('总用量没变、位号变了：只报位号变化', () => {
    const diff = diffBomVersions([row('b1', 1, { refdes: 'G1 G2', manufacturerPN: 'RES-1K', qty: 2 })], [
      row('t1', 1, { refdes: 'G1', manufacturerPN: 'RES-1K', qty: 1 }),
      row('t2', 2, { refdes: 'G3', manufacturerPN: 'RES-1K', qty: 1 }),
    ])
    const group = byKey(summarizeBomMaterials(diff, materials()), 'mpn:RES-1K')

    expect(group).toMatchObject({ kind: 'refdes_changed', qtyDelta: 0 })
    expect(group.addedRefdes).toEqual(['G3'])
    expect(group.removedRefdes).toEqual(['G2'])
  })

  it('用量全部缺失的物料不比用量：位号相同就算没变', () => {
    const diff = diffBomVersions([row('b1', 1, { refdes: 'K1', manufacturerPN: 'NP-1', qty: null })], [row('t1', 1, { refdes: 'K1', manufacturerPN: 'NP-1', qty: null })])
    const group = byKey(summarizeBomMaterials(diff, materials()), 'mpn:NP-1')

    expect(group).toMatchObject({ kind: 'unchanged', qtyDelta: null, base: { qty: null, incompleteQty: true }, target: { qty: null, incompleteQty: true } })
  })

  it('料号、描述都没有的行各自成一组', () => {
    const diff = diffBomVersions([row('b1', 1, { description: '' })], [row('t1', 1, { description: '' })])
    const result = summarizeBomMaterials(diff, materials())

    expect(result.entries.map((entry) => entry.key).sort()).toEqual(['row:b1', 'row:t1'])
  })

  it('同样的输入永远得到同样的结果', () => {
    const diff = diffBomVersions(
      [row('b1', 1, { refdes: 'R1', manufacturerPN: 'A', qty: 1 }), row('b2', 2, { refdes: 'R2', manufacturerPN: 'B', qty: 4 })],
      [row('t1', 1, { refdes: 'R1', manufacturerPN: 'C', qty: 1 }), row('t2', 2, { refdes: 'R2 R5', manufacturerPN: 'B', qty: 4 })],
    )
    const input = materials({ b1: mat('M-1'), b2: mat('M-2', 'auto') }, { t1: mat('M-3', 'auto') })
    const again = materials({ b1: mat('M-1'), b2: mat('M-2', 'auto') }, { t1: mat('M-3', 'auto') })

    expect(JSON.stringify(summarizeBomMaterials(diff, input))).toBe(JSON.stringify(summarizeBomMaterials(diff, again)))
    expect(summarizeBomMaterials(diff, input).summary.swaps).toBe(1)
  })

  it('被全部驳回的行不按原厂料号接到确认过的物料上：自成一组，不进那个物料的用量', () => {
    // 旧版 R1 确认成 M-100；R3 的料号与 R1 相同，但人把候选全部驳回了；新版没有 R3
    const diff = diffBomVersions(
      [row('b1', 1, { refdes: 'R1', manufacturerPN: 'ABC', qty: 2 }), row('b3', 3, { refdes: 'R3', manufacturerPN: 'ABC', qty: 1 })],
      [row('t1', 1, { refdes: 'R1', manufacturerPN: 'ABC', qty: 2 })],
    )
    const result = summarizeBomMaterials(diff, materials({ b1: mat('M-100'), b3: { code: '', name: '', source: '', rejected: true } }, { t1: mat('M-100') }))

    const confirmed = byKey(result, 'mat:M-100')
    expect(confirmed).toMatchObject({ kind: 'unchanged', qtyDelta: 0, base: { qty: 2, rowNos: [1], refdes: ['R1'] }, target: { qty: 2 } })
    // 驳回的那一行按料号单独列出来：旧版有、新版没有 → 删掉的一组（没对上物料）
    expect(byKey(result, 'mpn:ABC')).toMatchObject({ matched: false, kind: 'removed', base: { qty: 1, rowNos: [3], refdes: ['R3'], decidedRows: 0 }, target: null })
    expect(result.summary).toMatchObject({ baseMaterials: 2, targetMaterials: 1, removed: 1, unchanged: 1 })
  })
})
