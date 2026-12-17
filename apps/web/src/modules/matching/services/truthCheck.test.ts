import { describe, expect, it } from 'vitest'

import { checkRowsAgainstTruth, truthCheckKindOf, truthCheckStateOf } from './truthCheck'
import { truthCategoryRelation } from './simpleMatcher'

// 拿真值表核对匹配结果的口径：只有真值表里有东西可以核对的行才计数；对得上的行不列出来；
// 三种对不上按严重程度排（期望物料不一致、类别冲突、没有候选），同一种里按行号
// 默认是一条带类别「电阻」的真值命中；显式写 category: undefined 表示这条记录没有类别
const truth = (fields: { inputSignature?: string; category?: string; expectedMaterialId?: string } = {}) => ({
  inputSignature: fields.inputSignature ?? '示例客户|^R\\d+|电阻|0603',
  category: 'category' in fields ? fields.category : '电阻',
  ...('expectedMaterialId' in fields ? { expectedMaterialId: fields.expectedMaterialId } : {}),
})

describe('真值类别与物料类别的关系', () => {
  it('两边都有且算相等是一致；物料有类别、对不上是冲突；物料没有类别算不出来', () => {
    expect(truthCategoryRelation('电阻', '厚膜贴片电阻器')).toBe('confirmed')
    expect(truthCategoryRelation('电阻', '电容')).toBe('conflict')
    expect(truthCategoryRelation('电阻', '')).toBe('unknown')
    expect(truthCategoryRelation(undefined, '电容')).toBe('unknown')
  })
})

describe('一行在一份结果里对不对得上', () => {
  it('没有真值命中，或者真值既没有类别也没有期望物料：无从核对', () => {
    expect(truthCheckKindOf(null, { topMaterialId: 'm1', topMaterialCategory: '电容' })).toBeNull()
    expect(truthCheckKindOf(truth({ category: undefined }), { topMaterialId: 'm1', topMaterialCategory: '电容' })).toBeNull()
  })

  it('绑了期望物料：首选是它就对得上，不是它（包括没有候选）就是期望物料不一致', () => {
    const bound = truth({ category: undefined, expectedMaterialId: 'm9' })
    expect(truthCheckKindOf(bound, { topMaterialId: 'm9', topMaterialCategory: '' })).toBeNull()
    expect(truthCheckKindOf(bound, { topMaterialId: 'm1', topMaterialCategory: '' })).toBe('expected_mismatch')
    expect(truthCheckKindOf(bound, { topMaterialId: null, topMaterialCategory: null })).toBe('expected_mismatch')
  })

  it('真值给了类别：首选的物料类别冲突、这一行没有候选各算一种；一致算对得上，物料没有类别算核对不了', () => {
    const withCategory = truth()
    expect(truthCheckKindOf(withCategory, { topMaterialId: 'm1', topMaterialCategory: '电容' })).toBe('category_conflict')
    expect(truthCheckKindOf(withCategory, { topMaterialId: null, topMaterialCategory: null })).toBe('no_candidate')
    expect(truthCheckStateOf(withCategory, { topMaterialId: 'm1', topMaterialCategory: '厚膜贴片电阻器' })).toEqual({ kind: null, uncertain: false })
    expect(truthCheckStateOf(withCategory, { topMaterialId: 'm1', topMaterialCategory: null })).toEqual({ kind: null, uncertain: true })
  })

  it('期望物料与类别都有：首选就是期望物料时，即使物料类别与真值类别对不上也算对得上', () => {
    expect(truthCheckKindOf(truth({ category: '电阻', expectedMaterialId: 'm9' }), { topMaterialId: 'm9', topMaterialCategory: '电容' })).toBeNull()
  })
})

describe('一批行的真值核对', () => {
  const side = (topMaterialId: string | null, topMaterialCategory: string | null = topMaterialId ? '厚膜贴片电阻器' : null) => ({ topMaterialId, topMaterialCategory })
  const row = (rowNo: number, truthValue: ReturnType<typeof truth> | null, sides: Record<string, ReturnType<typeof side>> = { result: side('m1') }) => ({
    rowId: `r${rowNo}`,
    rowNo,
    refdes: `R${rowNo}`,
    description: `行 ${rowNo}`,
    truth: truthValue,
    sides,
  })

  it('只计真值表里有东西可以核对的行；对得上的行数与三种对不上的行数相加等于它', () => {
    const result = checkRowsAgainstTruth(
      [
        row(1, null),
        row(2, truth({ category: undefined })),
        row(3, truth()),
        row(4, truth({ category: '电容' }), { result: side('m1', '电容') }),
      ],
      ['result'],
    )
    expect(result).toMatchObject({
      expected: 2,
      withCategory: 2,
      withExpectedMaterial: 0,
      uncheckable: 1,
      consistent: { result: 2 },
      uncertain: { result: 0 },
      counts: { result: { expected_mismatch: 0, category_conflict: 0, no_candidate: 0 } },
    })
    expect(result.rows).toEqual([])
  })

  it('首选物料没有类别（或者物料已经不在库里）的行核对不了：不计入对得上，也不列出来', () => {
    const result = checkRowsAgainstTruth([row(1, truth(), { result: side('m1', '') }), row(2, truth(), { result: side('m1') })], ['result'])
    expect(result.expected).toBe(2)
    expect(result.consistent.result).toBe(1)
    expect(result.uncertain.result).toBe(1)
    expect(result.rows).toEqual([])
  })

  it('列出对不上的行：先按严重程度、再按行号；每一份结果里对不上的那一种记在行上', () => {
    const result = checkRowsAgainstTruth(
      [
        row(7, truth(), { result: side(null) }),
        row(3, truth({ category: undefined, expectedMaterialId: 'm9' }), { result: side('m1', '') }),
        row(5, truth({ category: '电容' }), { result: side('m1', '二极管') }),
        row(4, truth({ category: '电容' }), { result: side('m1', '二极管') }),
        row(6, truth(), { result: side('m1') }),
      ],
      ['result'],
    )
    expect(result.rows.map((item) => item.rowNo)).toEqual([3, 4, 5, 7])
    expect(result.rows.map((item) => item.sides.result.kind)).toEqual(['expected_mismatch', 'category_conflict', 'category_conflict', 'no_candidate'])
    expect(result.rows[0]).toMatchObject({ truthCategory: null, expectedMaterialId: 'm9', sides: { result: { topMaterialId: 'm1' } } })
    expect(result.rows[1]).toMatchObject({ truthCategory: '电容', expectedMaterialId: null })
    expect(result.consistent.result).toBe(1)
  })

  it('两份结果（基线与草稿）：任一份对不上就列出来，两边各自计数', () => {
    const result = checkRowsAgainstTruth(
      [
        row(1, truth(), { baseline: side(null), candidate: side('m1') }),
        row(2, truth({ category: '电容' }), { baseline: side('m1', '电容'), candidate: side('m1', '二极管') }),
        row(3, truth(), { baseline: side('m1'), candidate: side('m1') }),
      ],
      ['baseline', 'candidate'],
    )
    expect(result.expected).toBe(3)
    expect(result.consistent).toEqual({ baseline: 2, candidate: 2 })
    expect(result.counts).toEqual({
      baseline: { expected_mismatch: 0, category_conflict: 0, no_candidate: 1 },
      candidate: { expected_mismatch: 0, category_conflict: 1, no_candidate: 0 },
    })
    expect(result.rows.map((item) => [item.rowNo, item.sides.baseline.kind, item.sides.candidate.kind])).toEqual([
      [2, null, 'category_conflict'],
      [1, 'no_candidate', null],
    ])
  })

  it('某一行缺了某一份结果时，按没有候选核对', () => {
    const result = checkRowsAgainstTruth([row(1, truth(), {})], ['result'])
    expect(result.counts.result.no_candidate).toBe(1)
    expect(result.rows[0].sides.result).toMatchObject({ topMaterialId: null, topMaterialCategory: null, kind: 'no_candidate', uncertain: false })
  })
})
