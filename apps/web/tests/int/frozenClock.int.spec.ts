// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { withFrozenClock } from '../helpers/frozenClock'

// 守护 tests/helpers/frozenClock.ts：冻结时刻离现在太远时，要在动时钟之前就报错并说清原因。
// 不拦的话要拖到后面某个对象存储请求上才以 RequestTimeTooSkewed 失败，而且只在真实对象存储上出现（2026-12-05 全量本地模拟）
describe('冻结时钟的守护', () => {
  it('写死的日期：报错并说明原因，时钟没有被改动', async () => {
    const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000)
    await expect(withFrozenClock(sixHoursAgo, async () => 'ran')).rejects.toThrow(/冻结时刻要取「现在」[\s\S]*RequestTimeTooSkewed/)
    expect(vi.isFakeTimers()).toBe(false)
    expect(Date.now()).toBeGreaterThan(sixHoursAgo.getTime())
  })

  it('取「现在」：代码在冻住的时钟下跑，跑完时钟恢复', async () => {
    const now = new Date()
    const seen = await withFrozenClock(now, async () => new Date())
    expect(seen.getTime()).toBe(now.getTime())
    expect(vi.isFakeTimers()).toBe(false)
  })

  it('跑的过程中抛错：错误原样抛出，时钟照样恢复', async () => {
    await expect(
      withFrozenClock(new Date(), async () => {
        throw new Error('模拟：导出失败')
      }),
    ).rejects.toThrow('导出失败')
    expect(vi.isFakeTimers()).toBe(false)
  })
})
