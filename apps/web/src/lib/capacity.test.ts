import { describe, expect, it } from 'vitest'

import { CAPACITY_SAFETY_MARGIN, estimateInstanceCapacity } from './capacity'

describe('容量估算（清单第 209 节）', () => {
  it('按连接上限、保留连接与每进程连接池向下取整，并给安全余量；至少 1', () => {
    expect(CAPACITY_SAFETY_MARGIN).toBe(10)
    // 200 - 3 - 10 = 187；每进程 20 + 5 = 25 → 7 个进程
    expect(estimateInstanceCapacity(200, 3, 25)).toBe(7)
    // 100 - 3 - 10 = 87 → 3 个进程（单实例默认上限也能起 3 个）
    expect(estimateInstanceCapacity(100, 3, 25)).toBe(3)
    // 刚够一个：60 - 3 - 10 = 47 → 1
    expect(estimateInstanceCapacity(60, 3, 25)).toBe(1)
    // 上限很小或没读到（0）时不乱报容量
    expect(estimateInstanceCapacity(0, 0, 25)).toBe(0)
    expect(estimateInstanceCapacity(200, 3, 0)).toBe(0)
    expect(estimateInstanceCapacity(20, 3, 25)).toBe(1)
  })

  it('每进程连接池越大，同样上限能容纳的进程越少', () => {
    expect(estimateInstanceCapacity(200, 3, 45)).toBe(4)
    expect(estimateInstanceCapacity(200, 3, 20)).toBe(9)
  })
})
