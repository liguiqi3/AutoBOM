import type { CollectionBeforeChangeHook, Payload } from 'payload'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { guardRowSubBom, likeLiteral, pairRowsForReparse, rowNoOfKeyword, subBomRowWhere, subBomTargetWhere } from './subBom'

type HookArgs = Parameters<CollectionBeforeChangeHook>

const LOCK_SQL = 'SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))'
const FROZEN = '这份 BOM 已冻结，不能修改；请先解冻后再操作。'

// 替身：数据库适配器登记的事务里有一条连接（记下执行过的语句）；BOM 文件与子 BOM 都是同一个客户的
const fake = (bomFile: Record<string, unknown> = { id: 'bom-1', customer: 'c-1', lifecycleStatus: 'active', frozen: false }) => {
  const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [] }))
  const findByID = vi.fn(async (args: { collection: string }) => (args.collection === 'bom-files' ? bomFile : { id: 'sub-1', customer: 'c-1' }))
  const find = vi.fn(async () => ({ docs: [], hasNextPage: false }))
  const logger = { warn: vi.fn() }
  const payload = {
    findByID,
    find,
    logger,
    db: { sessions: { 'tx-1': { db: { session: { client: { query } } } } } },
  } as unknown as Payload
  return { payload, query, findByID, find, logger }
}

const save = (
  payload: Payload,
  args: { data: Record<string, unknown>; operation: 'create' | 'update'; originalDoc?: Record<string, unknown> },
  inTransaction = true,
) =>
  guardRowSubBom({
    ...args,
    req: { payload, transactionID: inTransaction ? 'tx-1' : undefined },
  } as unknown as HookArgs[0])

describe('guardRowSubBom：引用这一列只在取锁并核对之后才写得进去', () => {
  it('引用没变的保存：从保存的数据里去掉这一列，不去读 BOM、不取锁', async () => {
    const { payload, query, findByID } = fake()
    const data = { qty: 2, subBom: 'sub-1' }
    const saved = await save(payload, { data, operation: 'update', originalDoc: { subBom: 'sub-1' } })
    expect(saved).not.toHaveProperty('subBom')
    expect(saved).toEqual({ qty: 2 })
    expect(query).not.toHaveBeenCalled()
    expect(findByID).not.toHaveBeenCalled()
  })

  it('新建的行没有带引用：同样去掉', async () => {
    const { payload, query, findByID } = fake()
    const saved = await save(payload, { data: { qty: 1, subBom: null }, operation: 'create' })
    expect(saved).toEqual({ qty: 1 })
    expect(query).not.toHaveBeenCalled()
    expect(findByID).not.toHaveBeenCalled()
  })

  it('没有提交引用这个字段：原样交回', async () => {
    const { payload, query, findByID } = fake()
    const data = { qty: 1 }
    expect(await save(payload, { data, operation: 'update', originalDoc: { subBom: 'sub-1' } })).toBe(data)
    expect(query).not.toHaveBeenCalled()
    expect(findByID).not.toHaveBeenCalled()
  })

  it('设置引用：先在请求的事务上取引用图上的锁，再核对引用本身', async () => {
    const { payload, query, findByID, find, logger } = fake()
    const data = { bomFile: 'bom-1', subBom: 'sub-1' }
    expect(await save(payload, { data, operation: 'update', originalDoc: { subBom: null } })).toBe(data)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[0]).toBe(LOCK_SQL)
    expect(query.mock.calls[0]?.[1]).toEqual([1094864720, 'graph'])
    expect(findByID.mock.calls.map((call) => call[0].collection)).toEqual(['bom-files', 'bom-files'])
    // 从这份子 BOM 往下查引用
    expect(find).toHaveBeenCalledTimes(1)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('请求没有事务时取不到锁：告警一次，核对照做', async () => {
    const { payload, query, find, logger } = fake()
    const data = { bomFile: 'bom-1', subBom: 'sub-1' }
    expect(await save(payload, { data, operation: 'update', originalDoc: { subBom: null } }, false)).toBe(data)
    expect(query).not.toHaveBeenCalled()
    expect(find).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('取消引用：不取锁，也不核对引用本身', async () => {
    const { payload, query, find } = fake()
    const data = { bomFile: 'bom-1', subBom: null }
    expect(await save(payload, { data, operation: 'update', originalDoc: { subBom: 'sub-1' } })).toBe(data)
    expect(query).not.toHaveBeenCalled()
    expect(find).not.toHaveBeenCalled()
  })

  it('冻结的 BOM 不改引用：在取锁之前就拒绝', async () => {
    const { payload, query, find } = fake({ id: 'bom-1', customer: 'c-1', lifecycleStatus: 'active', frozen: true })
    await expect(save(payload, { data: { bomFile: 'bom-1', subBom: 'sub-1' }, operation: 'update', originalDoc: { subBom: null } })).rejects.toMatchObject({
      status: 422,
      message: FROZEN,
    })
    expect(query).not.toHaveBeenCalled()
    expect(find).not.toHaveBeenCalled()
  })

  it('工作台那一路不再取会话锁：同一请求里先取会话锁、再在事务上取同一把锁，会自己等自己', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/modules/bom/services/subBom.ts'), 'utf8')
    expect(source).not.toContain('withAdvisoryLock(')
  })
})

describe('pairRowsForReparse：重新解析时按「工作表 + 行号」认同一行', () => {
  const rowOf = (id: string, rowNo: unknown, sheet?: unknown) => ({ id, rowNo, normalizedData: { sourceSheet: sheet } })

  it('两边都恰好一行的配对；来源是 JSON 时没有工作表，只看行号', () => {
    const base = [rowOf('b1', 1), rowOf('b2', 3), rowOf('b3', 4)]
    const target = [rowOf('t1', 1), rowOf('t2', 2), rowOf('t3', 4)]
    expect(pairRowsForReparse(base, target)).toEqual({
      pairs: [
        { baseRowId: 'b1', targetRowId: 't1' },
        { baseRowId: 'b3', targetRowId: 't3' },
      ],
      unmatched: [{ baseRowId: 'b2', reason: 'noRow' }],
    })
  })

  it('多工作表：行号相同、工作表不同的两行不是同一行', () => {
    const base = [rowOf('b1', 2, '电源'), rowOf('b2', 2, '接口')]
    expect(pairRowsForReparse(base, [rowOf('t1', 2, '电源'), rowOf('t2', 2, '接口')]).pairs).toEqual([
      { baseRowId: 'b1', targetRowId: 't1' },
      { baseRowId: 'b2', targetRowId: 't2' },
    ])
    // 新 BOM 里只有「接口」的第 2 行：它只跟「接口」的那一行配对，「电源」的那一行对不上
    expect(pairRowsForReparse(base, [rowOf('t2', 2, '接口')])).toEqual({
      pairs: [{ baseRowId: 'b2', targetRowId: 't2' }],
      unmatched: [{ baseRowId: 'b1', reason: 'noRow' }],
    })
    // 没有工作表名的第 2 行（JSON 来源）与有工作表名的第 2 行也不是同一行
    expect(pairRowsForReparse([rowOf('b1', 2)], [rowOf('t1', 2, '电源')]).unmatched).toEqual([{ baseRowId: 'b1', reason: 'noRow' }])
  })

  it('同一个键在任一边有两行以上：不猜，两行都算对不上', () => {
    // 新 BOM 里有两行都是第 5 行
    expect(pairRowsForReparse([rowOf('b1', 5), rowOf('b2', 6)], [rowOf('t1', 5), rowOf('t2', 5), rowOf('t3', 6)]).unmatched).toEqual([
      { baseRowId: 'b1', reason: 'ambiguous' },
    ])
    // 原 BOM 里有两行都是「接口」的第 5 行
    expect(
      pairRowsForReparse([rowOf('b1', 5, '接口'), rowOf('b2', 5, '接口')], [rowOf('t1', 5, '接口')]).unmatched,
    ).toEqual([
      { baseRowId: 'b1', reason: 'ambiguous' },
      { baseRowId: 'b2', reason: 'ambiguous' },
    ])
  })

  it('行号不是数字的行当第 0 行，工作表名不是文字的当没有工作表', () => {
    expect(pairRowsForReparse([rowOf('b1', null, 7)], [rowOf('t1', 0), rowOf('t2', 1, '接口')]).pairs).toEqual([{ baseRowId: 'b1', targetRowId: 't1' }])
  })
})

describe('子 BOM 一栏的搜索条件（清单第 172 节，纯函数）', () => {
  it('按字面找：转义反斜杠、百分号与下划线；反斜杠最先转，后加的转义符不会再被转一次', () => {
    expect(likeLiteral('C:\\dir')).toBe('C:\\\\dir')
    expect(likeLiteral('50%')).toBe('50\\%')
    expect(likeLiteral('A_B')).toBe('A\\_B')
    expect(likeLiteral('R10')).toBe('R10')
    expect(likeLiteral('')).toBe('')
    expect(likeLiteral('\\%')).toBe('\\\\\\%')
  })

  it('纯数字的关键字换成行号：只认 1 到 15 位数字', () => {
    expect(rowNoOfKeyword('50')).toBe(50)
    expect(rowNoOfKeyword('0')).toBe(0)
    expect(rowNoOfKeyword('007')).toBe(7)
    expect(rowNoOfKeyword('999999999999999')).toBe(999999999999999)
    // 16 位起超出了整数列放得下的范围；带小数点、负号、空格的都不是行号
    expect(rowNoOfKeyword('9999999999999999')).toBeNull()
    expect(rowNoOfKeyword('5.0')).toBeNull()
    expect(rowNoOfKeyword('-5')).toBeNull()
    expect(rowNoOfKeyword(' 5')).toBeNull()
    expect(rowNoOfKeyword('')).toBeNull()
  })

  it('行：只在这一份 BOM 的行里找，四个字段用的都是转义过的关键字，纯数字的再加一条行号；关键字为空时只有这一份 BOM', () => {
    expect(subBomRowWhere('bom-1', '')).toEqual({ and: [{ bomFile: { equals: 'bom-1' } }] })
    const text = (keyword: string) => [{ refdes: { contains: keyword } }, { customerPartNumber: { contains: keyword } }, { manufacturerPN: { contains: keyword } }, { description: { contains: keyword } }]
    expect(subBomRowWhere('bom-1', 'R10')).toEqual({ and: [{ bomFile: { equals: 'bom-1' } }, { or: text('R10') }] })
    // 带符号的不算行号：只按文字找
    expect(subBomRowWhere('bom-1', '50%')).toEqual({ and: [{ bomFile: { equals: 'bom-1' } }, { or: text('50\\%') }] })
    expect(subBomRowWhere('bom-1', '12')).toEqual({ and: [{ bomFile: { equals: 'bom-1' } }, { or: [...text('12'), { rowNo: { equals: 12 } }] }] })
    // 别的 BOM 的行不在条件里：条件里只有这一份 BOM
    expect(JSON.stringify(subBomRowWhere('bom-1', 'R10'))).not.toContain('bom-2')
  })

  it('子 BOM：同一个客户、不含这一份自己，按版本标识与项目名找', () => {
    expect(subBomTargetWhere('c-1', 'bom-1', '')).toEqual({ and: [{ customer: { equals: 'c-1' } }, { id: { not_equals: 'bom-1' } }] })
    expect(subBomTargetWhere('c-1', 'bom-1', 'v2_')).toEqual({
      and: [{ customer: { equals: 'c-1' } }, { id: { not_equals: 'bom-1' } }, { or: [{ versionLabel: { contains: 'v2\\_' } }, { projectName: { contains: 'v2\\_' } }] }],
    })
  })
})
