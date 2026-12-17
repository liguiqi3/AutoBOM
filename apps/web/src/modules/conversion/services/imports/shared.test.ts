import { describe, expect, it } from 'vitest'

import { PAYLOAD_POOL_MAX } from '@/lib/db/pool'

import { mapInChunks, MAX_PARALLEL_WRITES } from './shared'

// 记录同时在途的条数：每条停 1ms 再结束，让并发叠得起来
const tracker = () => {
  let inFlight = 0
  let peak = 0
  return {
    run: async <T>(item: T) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise<void>((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      return item
    },
    peak: () => peak,
  }
}

describe('批量写入的并发', () => {
  it('同时在途的条数有上限：块大小比连接池还大也一样；结果与输入一一对应', async () => {
    // 导入管线传的块大小是 200 / 100；修复前的写法等于一次放出整块
    for (const chunkSize of [200, 1000]) {
      const { run, peak } = tracker()
      const items = Array.from({ length: 60 }, (_, index) => index)
      const results = await mapInChunks(items, chunkSize, run)
      expect(results).toEqual(items)
      expect(peak()).toBe(MAX_PARALLEL_WRITES)
    }
    // 每条写入可能同时占两个连接（自己的事务 + 读回时补查关联记录），上限要给连接池留出这个余量
    expect(MAX_PARALLEL_WRITES * 2).toBeLessThan(PAYLOAD_POOL_MAX)
  })

  it('块大小比上限小时按块大小来；空集合直接返回空', async () => {
    const { run, peak } = tracker()
    await mapInChunks(Array.from({ length: 10 }, (_, index) => index), 3, run)
    expect(peak()).toBe(3)
    expect(await mapInChunks([], 200, run)).toEqual([])
  })

  it('一条失败：错误原样抛给调用方，不再取新的条目，已经在途的照常结束', async () => {
    const started: number[] = []
    const finished: number[] = []
    const failure = new Error('写入失败')
    const attempt = await mapInChunks(Array.from({ length: 50 }, (_, index) => index), 200, async (item) => {
      started.push(item)
      if (item === 20) throw failure
      await new Promise<void>((resolve) => setTimeout(resolve, 1))
      finished.push(item)
      return item
    }).catch((error: unknown) => error)
    expect(attempt).toBe(failure)
    // 第 20 条之前的都开始过，与它同时在途的都做完了；再往后的没有开始
    expect([...started].sort((a, b) => a - b)).toEqual(Array.from({ length: 21 }, (_, index) => index))
    expect([...finished].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, index) => index))
  })
})
