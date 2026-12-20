import { describe, expect, it } from 'vitest'

import { boardRowsFromPcbdata, EMPTY_SOLDER_FILTER, filterSolderRows, rowFullyDone, refsOfPcbdata, type PcbdataLike } from './rows'
import { diffProgress, progressWhere, sanitizeDoneRefs } from './progress'
import { canSeeBoard } from './../collections/SolderBoards'
import type { Actor } from '@/lib/access/policy'

// 左表的行提取、搜索与筛选，进度回传的清洗与对比，进度行定位、板子归属判断——都是纯函数的守护。
// 反向验证的锚点也在这里：进度定位漏了 user（progressWhere）、归属判断漏了权限点（canSeeBoard）时，对应的用例要红

const pcbdata: PcbdataLike = {
  footprints: [
    { ref: 'R1', center: [10, 10], layer: 'F' },
    { ref: 'R2', center: [20, 10], layer: 'F' },
    { ref: 'C1', center: [30, 10], layer: 'B' },
    { ref: 'U1', center: [40, 20], layer: 'F' },
  ],
  bom: {
    both: [
      [
        ['R1', 0],
        ['R2', 1],
      ],
      [['C1', 2]],
      [['U1', 3]],
    ],
    skipped: [],
    fields: {
      '0': ['10kΩ', 'R0603'],
      '1': ['10kΩ', 'R0603'],
      '2': ['100nF', 'C0402'],
      '3': ['运放', 'SOIC-8'],
    },
  },
}

describe('板子的 BOM 行', () => {
  it('按 pcbdata 的分组还原左表：值、封装、位号、数量、面与 footprints 下标', () => {
    const rows = boardRowsFromPcbdata(pcbdata)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ value: '10kΩ', footprint: 'R0603', refs: ['R1', 'R2'], ids: [0, 1], qty: 2, layer: 'F' })
    expect(rows[1]).toMatchObject({ value: '100nF', footprint: 'C0402', refs: ['C1'], layer: 'B' })
  })

  it('BOM 独有的位号（skippedRefs）单独一行，没有 footprints 下标、标成虚拟行', () => {
    const withSkipped: PcbdataLike = { ...pcbdata, bom: { ...pcbdata.bom, skippedRefs: ['X1', 'X2'] } }
    const rows = boardRowsFromPcbdata(withSkipped)
    const skipped = rows.at(-1)
    expect(skipped).toMatchObject({ key: 'skipped-refs', refs: ['X1', 'X2'], ids: [], qty: 2, virtual: true })
    // 其余行不受影响
    expect(rows).toHaveLength(4)
  })

  it('板子上全部位号按 footprints 的顺序取（进度回传时拿它取交集）', () => {
    expect(refsOfPcbdata(pcbdata)).toEqual(['R1', 'R2', 'C1', 'U1'])
  })
})

describe('搜索与筛选', () => {
  const rows = boardRowsFromPcbdata(pcbdata)
  const done = new Set(['R1'])

  it('搜索命中值、封装或位号（不分大小写）', () => {
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, query: '10k' }).map((row) => row.refs)).toEqual([['R1', 'R2']])
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, query: 'r0603' })).toHaveLength(1)
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, query: 'c1' })).toHaveLength(1)
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, query: '没有' })).toHaveLength(0)
  })

  it('按面筛选', () => {
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, layer: 'F' })).toHaveLength(2)
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, layer: 'B' })).toHaveLength(1)
  })

  it('按已焊状态筛选：行里全部位号都焊了才算已焊，部分焊的行两边都出现', () => {
    // 只焊了 R1：没有任何一行是「全部焊完」
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, done: 'done' })).toHaveLength(0)
    expect(filterSolderRows(rows, done, { ...EMPTY_SOLDER_FILTER, done: 'todo' })).toHaveLength(3)
    // R1、R2 都焊了：第一行进「已焊」，其余进「未焊」
    const allDone = new Set(['R1', 'R2'])
    expect(filterSolderRows(rows, allDone, { ...EMPTY_SOLDER_FILTER, done: 'done' }).map((row) => row.key)).toEqual([rows[0].key])
    expect(filterSolderRows(rows, allDone, { ...EMPTY_SOLDER_FILTER, done: 'todo' })).toHaveLength(2)
  })

  it('rowFullyDone：全部位号都在进度里才算已焊', () => {
    expect(rowFullyDone(rows[0], done)).toBe(false)
    expect(rowFullyDone(rows[0], new Set(['R1', 'R2']))).toBe(true)
  })
})

describe('进度回传的清洗', () => {
  const known = new Set(['R1', 'R2', 'C1'])

  it('只留板子上认识的位号：未知位号、空串、超长条目与非字符串都丢掉，重复项合并', () => {
    expect(sanitizeDoneRefs(['R1', 'X99', '', 5, ' R2 ', 'R2', 'x'.repeat(65)], known)).toEqual(['R1', 'R2'])
    expect(sanitizeDoneRefs('不是数组', known)).toEqual([])
    expect(sanitizeDoneRefs(undefined, known)).toEqual([])
  })

  it('异常的超大提交按上限截断（板子位号数的 5 倍）', () => {
    const huge = Array.from({ length: 50 }, () => 'C1')
    // 去重之后只有 1 个：截断口径按去重后的清单走
    expect(sanitizeDoneRefs(huge, known)).toEqual(['C1'])
  })

  it('diffProgress：数出这次加了几处、去了几处', () => {
    expect(diffProgress(['R1', 'R2'], ['R1', 'C1'])).toEqual({ added: 1, removed: 1 })
    expect(diffProgress([], ['R1'])).toEqual({ added: 1, removed: 0 })
  })
})

describe('进度行的定位', () => {
  it('一行一个人一块板：board 与 user 都要命中（漏了 user 就会看到别人的进度）', () => {
    expect(progressWhere('board-1', 'user-1')).toEqual({
      and: [
        { board: { equals: 'board-1' } },
        { user: { equals: 'user-1' } },
      ],
    })
  })
})

describe('焊接板的归属判断', () => {
  const actor = (permissions: string[], dataScope = 'all', id: string | number = 1): Actor => ({ id, roleCode: 'tester', permissions, dataScope })

  it('没有「BOM焊接：查看」权限点的人一块板也看不到（权限点漏判时这里要红）', () => {
    expect(canSeeBoard(actor(['bom.read']), { createdBy: 1 })).toBe(false)
    expect(canSeeBoard(null, { createdBy: 1 })).toBe(false)
  })

  it('范围「全部」的都看得到；按客户的看得到自己客户名下的；没有客户归属的只有建立人自己看得到', () => {
    expect(canSeeBoard(actor(['solder.read']), { createdBy: 99 })).toBe(true)
    expect(canSeeBoard(actor(['solder.read'], 'customers'), { customer: 'c1', createdBy: 99, })).toBe(false)
    const scoped = actor(['solder.read'], 'customers')
    ;(scoped as { accessibleCustomers?: unknown }).accessibleCustomers = [{ id: 'c1' }]
    expect(canSeeBoard(scoped, { customer: 'c1', createdBy: 99 })).toBe(true)
    expect(canSeeBoard(actor(['solder.read'], 'customers'), { createdBy: 99 })).toBe(false)
    expect(canSeeBoard(actor(['solder.read'], 'customers', 7), { createdBy: 7 })).toBe(true)
  })
})
