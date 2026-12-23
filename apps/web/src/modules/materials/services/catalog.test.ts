import type { Payload, Where } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { MATERIAL_COLLECTIONS, scopedToLibraries, withLibraryScope } from './catalog'

// 物料目录的查询范围（清单第 205 节）：匹配只在一个物料库里找候选。范围靠一层代理加在物料三张表的查询上，
// 别的集合原样放行。这里是纯函数层面的核对；「别人的库里找不到」在集成用例 tests/int/materialLibraries.int.spec.ts 里对着真实数据库跑
const find = vi.fn(async (_args: { collection?: string; where?: Where }) => ({ docs: [], totalDocs: 0 }))
const payload = { find, update: vi.fn(), collections: { materials: {} }, db: { connect: vi.fn() } } as unknown as Payload

describe('withLibraryScope：把库的条件并进查询', () => {
  it('没有条件时就是库的条件', () => {
    const clause: Where = { library: { in: ['a'] } }
    expect(withLibraryScope(undefined, clause)).toEqual({ library: { in: ['a'] } })
    expect(withLibraryScope({}, clause)).toEqual({ and: [{}, clause] })
  })

  it('有 and 时接在后面（不套第二层），没有时包一层', () => {
    const clause: Where = { library: { in: ['a'] } }
    expect(withLibraryScope({ and: [{ id: { equals: 'x' } }, { manufacturerPN: { equals: 'PN' } }] }, clause)).toEqual({
      and: [{ id: { equals: 'x' } }, { manufacturerPN: { equals: 'PN' } }, clause],
    })
    expect(withLibraryScope({ manufacturerPN: { equals: 'PN' } }, clause)).toEqual({ and: [{ manufacturerPN: { equals: 'PN' } }, clause] })
    // or 条件整体当一个子条件：库的条件对每一个分支都要成立
    expect(withLibraryScope({ or: [{ a: { equals: 1 } }, { b: { equals: 2 } }] }, clause)).toEqual({ and: [{ or: [{ a: { equals: 1 } }, { b: { equals: 2 } }] }, clause] })
  })

  it('没有范围（数据范围是「全部」的人）时条件原样返回，不套空的「且」', () => {
    const where: Where = { or: [{ materialCode: { equals: 'AB1' } }, { legacyCode: { equals: 'AB1' } }] }
    expect(withLibraryScope(where, undefined)).toBe(where)
    expect(withLibraryScope(undefined, undefined)).toBeUndefined()
  })
})

describe('scopedToLibraries：物料三张表的查询按库收窄', () => {
  it('范围内的查询带上库的条件，别的集合原样放行', async () => {
    const scoped = scopedToLibraries(payload, ['lib-1', 'lib-2'])
    await scoped.find({ collection: 'materials', where: { manufacturerPN: { equals: 'PN' } }, limit: 5 } as never)
    await scoped.find({ collection: 'material-aliases', where: { aliasValue: { equals: 'PN' } } } as never)
    await scoped.find({ collection: 'material-parameters' } as never)
    await scoped.find({ collection: 'rule-versions', where: { status: { equals: 'published' } } } as never)
    expect(find.mock.calls.map(([args]) => args)).toEqual([
      { collection: 'materials', where: { and: [{ manufacturerPN: { equals: 'PN' } }, { library: { in: ['lib-1', 'lib-2'] } }] }, limit: 5 },
      { collection: 'material-aliases', where: { and: [{ aliasValue: { equals: 'PN' } }, { library: { in: ['lib-1', 'lib-2'] } }] } },
      { collection: 'material-parameters', where: { library: { in: ['lib-1', 'lib-2'] } } },
      { collection: 'rule-versions', where: { status: { equals: 'published' } } },
    ])
  })

  it('同一个代理可以反复用，每次查询的条件互不影响；不是 find 的方法与属性原样可用', async () => {
    const scoped = scopedToLibraries(payload, ['lib-1'])
    const first: Where = { and: [{ id: { equals: 'x' } }] }
    await scoped.find({ collection: 'materials', where: first } as never)
    await scoped.find({ collection: 'materials', where: first } as never)
    expect(first).toEqual({ and: [{ id: { equals: 'x' } }] })
    expect((find.mock.calls[0]?.[0] as { where: Where }).where).not.toBe((find.mock.calls[1]?.[0] as { where: Where }).where)
    expect(scoped.collections.materials).toBe((payload as unknown as { collections: { materials: unknown } }).collections.materials)
    const updated = vi.fn()
    ;(payload as unknown as { update: unknown }).update = updated
    await (scoped as unknown as { update: (args: unknown) => Promise<unknown> }).update({ collection: 'materials' })
    expect(updated).toHaveBeenCalledWith({ collection: 'materials' })
  })

  it('范围是空的时候不查：至少要有一个库，否则等于「全库都能找」', () => {
    expect(() => scopedToLibraries(payload, [])).toThrow('物料目录的查询范围不能是空的')
  })

  it('物料、参数、别名三张表在范围内', () => {
    expect([...MATERIAL_COLLECTIONS].sort()).toEqual(['material-aliases', 'material-parameters', 'materials'])
  })
})
