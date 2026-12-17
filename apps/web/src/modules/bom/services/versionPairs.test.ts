import { describe, expect, it } from 'vitest'

import type { ComparableBomOption } from './versionDiff'
import { listVersionPairs } from './versionPairs'

// 现成可对比的版本对（清单第 190 节）：只在同一个项目里配对，按导入时间取相邻的两份
const bom = (id: string, options: Partial<ComparableBomOption> = {}): ComparableBomOption => ({
  id,
  versionLabel: `${id}.xlsx`,
  customerId: 'c1',
  customerName: 'ExampleWorks',
  projectId: 'p1',
  projectName: 'ControlBoard',
  parseStatus: 'completed',
  rowCount: 10,
  createdAt: '2026-12-01T00:00:00.000Z',
  sameProject: true,
  ...options,
})

describe('listVersionPairs', () => {
  it('同一项目里的三份按时间取相邻的两对，新导入的那一对排在前面', () => {
    const a = bom('a', { createdAt: '2026-12-01T00:00:00.000Z' })
    const b = bom('b', { createdAt: '2026-12-02T00:00:00.000Z' })
    const c = bom('c', { createdAt: '2026-12-03T00:00:00.000Z' })
    const pairs = listVersionPairs([c, a, b])
    expect(pairs.map((pair) => [pair.base.id, pair.target.id])).toEqual([
      ['b', 'c'],
      ['a', 'b'],
    ])
    expect(pairs.map((pair) => pair.key)).toEqual(['b>c', 'a>b'])
  })

  it('没有归项目的 BOM 不配对：同一客户的几块板子可能各不相同，不能当成彼此的版本', () => {
    const loose = [bom('a', { projectId: '', projectName: '' }), bom('b', { projectId: '', projectName: '' })]
    expect(listVersionPairs(loose)).toEqual([])
  })

  it('不同项目、不同客户之间不配对；只有一份的项目没有版本对', () => {
    const pairs = listVersionPairs([
      bom('a1', { projectId: 'p1' }),
      bom('a2', { projectId: 'p1', createdAt: '2026-12-02T00:00:00.000Z' }),
      bom('b1', { projectId: 'p2' }),
      bom('c1', { customerId: 'c2' }),
    ])
    expect(pairs.map((pair) => [pair.base.id, pair.target.id])).toEqual([['a1', 'a2']])
  })

  it('还没解析完成的那一份不参与：跨过它与后面那份配对', () => {
    const pairs = listVersionPairs([
      bom('a'),
      bom('b', { createdAt: '2026-12-02T00:00:00.000Z', parseStatus: 'failed' }),
      bom('c', { createdAt: '2026-12-03T00:00:00.000Z' }),
    ])
    expect(pairs.map((pair) => [pair.base.id, pair.target.id])).toEqual([['a', 'c']])
  })
})
