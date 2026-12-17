import { describe, expect, it, vi } from 'vitest'

import { DEPENDENT_LABELS, requireNoDependents } from './dependents'

describe('删除前守卫 requireNoDependents', () => {
  const dependents = [
    { collection: 'material-aliases' as const, field: 'material', label: DEPENDENT_LABELS.materialAliases },
    { collection: 'material-parameters' as const, field: 'material', label: DEPENDENT_LABELS.materialParameters },
  ]

  it('仍有下级记录时拒绝删除，并指出引用数量', async () => {
    const count = vi.fn(async () => ({ totalDocs: 2 }))
    const hook = requireNoDependents(dependents)
    await expect(hook({ id: 'm1', req: { payload: { count } } } as never)).rejects.toThrow('2 条「物料别名」')
    // 命中第一项即拒绝，不再继续查询
    expect(count).toHaveBeenCalledTimes(1)
  })

  it('没有下级记录时放行，并逐个检查全部依赖', async () => {
    const count = vi.fn(async () => ({ totalDocs: 0 }))
    const hook = requireNoDependents(dependents)
    await expect(hook({ id: 'm2', req: { payload: { count } } } as never)).resolves.toBeUndefined()
    expect(count).toHaveBeenCalledTimes(2)
  })

  it('拒绝原因跟随后台界面的语言，依赖项的名称也是双语的', async () => {
    const count = vi.fn(async () => ({ totalDocs: 3 }))
    const hook = requireNoDependents(dependents)
    const request = { payload: { count }, i18n: { language: 'en' } }
    await expect(hook({ id: 'm3', req: request } as never)).rejects.toThrow(
      'This record is still referenced by 3 “material aliases” entries and cannot be deleted',
    )
  })

  it('调用方在事务里时，统计落在同一个事务里：否则看不到事务内刚删掉的下级记录', async () => {
    const count = vi.fn(async (_args: { req?: unknown }) => ({ totalDocs: 0 }))
    const hook = requireNoDependents(dependents)
    await hook({ id: 'm4', req: { payload: { count }, transactionID: 'tx-1' } } as never)
    expect(count).toHaveBeenCalledTimes(2)
    for (const [args] of count.mock.calls) expect(args?.req).toEqual({ transactionID: 'tx-1' })
  })

  it('不在事务里时不传 req', async () => {
    const count = vi.fn(async (_args: { req?: unknown }) => ({ totalDocs: 0 }))
    await requireNoDependents(dependents)({ id: 'm5', req: { payload: { count } } } as never)
    expect(count.mock.calls[0]?.[0]?.req).toBeUndefined()
  })
})
