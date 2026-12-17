import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

import { adversarialSamples, checkPatternPerformance, judgePerformance, WORKER_SOURCE, type SampleTiming } from './performance'

// 正则回溯实测：保存前的硬拦截。灾难性回溯必须被拦下，常见且无害的写法不能被误拦
describe('checkPatternPerformance', () => {
  it.each([
    ['\\d+(\\.\\d+)?', 'i'],
    ['(?:\\d+\\.)+\\d+', ''],
    ['([0-9A-Za-z-]+[/, ]*)+', 'g'],
  ])('常见写法 %s 可以通过', async (pattern, flags) => {
    const result = await checkPatternPerformance(pattern, flags)
    expect(result.ok, JSON.stringify(result)).toBe(true)
  })

  it.each([['(a+)+$', ''], ['(a|aa)+$', ''], ['(\\w+\\s?)*$', 'i']])('灾难性回溯 %s 被判为不可用', async (pattern, flags) => {
    const result = await checkPatternPerformance(pattern, flags)
    expect(result.ok).toBe(false)
  })

  it('编译失败不影响判定（由编译检查负责报告）', async () => {
    const result = await checkPatternPerformance('(unclosed', '')
    expect(result.ok).toBe(true)
  })

  // 机器忙的时候线程会被别的进程挤开：一条瞬间跑完的样本第一次也能量出几十毫秒（持续集成上抓到：p\d+ 被判为急剧增长）。
  // 线程的源码在当前线程里跑一遍，时钟换成假的，可以指定「第几次读取时多走了多少毫秒」
  const fakeClock = () => {
    let time = 0
    let reads = 0
    const stalls: Record<number, number> = {}
    return {
      now: () => {
        reads += 1
        time += 0.01 + (stalls[reads] ?? 0)
        return time
      },
      stall: (read: number, ms: number) => {
        stalls[read] = ms
      },
      reads: () => reads,
    }
  }
  const runWorkerSource = (pattern: string, flags: string, clock: ReturnType<typeof fakeClock>): SampleTiming[] => {
    const samples = adversarialSamples()
    let timings: SampleTiming[] | undefined
    const parentPort = {
      on: (_: 'message', handler: (input: unknown) => void) => handler({ pattern, flags, samples }),
      postMessage: (message: { timings: SampleTiming[] }) => {
        timings = message.timings
      },
    }
    runInNewContext(WORKER_SOURCE, {
      require: (name: string) => {
        if (name !== 'node:worker_threads') throw new Error(`线程的源码不该引入 ${name}`)
        return { parentPort }
      },
      parentPort,
      performance: clock,
    })
    if (!timings) throw new Error('线程的源码没有交回结果')
    return timings
  }
  // 源码里读时钟的次序：第 1 次是开始；之后每量一条样本读两次（开始、结束）；每一轮重测之前读一次看预算，最后交回结果时再读一次
  const firstMeasureEnd = (index: number) => 2 * index + 3
  const afterFirstPass = adversarialSamples().length * 2 + 1

  it('单条样本被挤开一次不算回溯：慢的样本会重测，取最小的一次', () => {
    const samples = adversarialSamples()
    const index = samples.findIndex((text) => text.length > 28)
    const clock = fakeClock()
    clock.stall(firstMeasureEnd(index), 30)
    const timings = runWorkerSource('p\\d+', 'i', clock)
    // 只重测了那一条一遍（第二遍时它已经不慢了）：两轮各读一次看预算、重测读两次，最后交回再读一次
    expect(clock.reads()).toBe(afterFirstPass + 2 + 2 + 1)
    expect(timings.every((entry) => entry.ms < 0.05), JSON.stringify(timings.filter((entry) => entry.ms >= 0.05))).toBe(true)
    expect(judgePerformance(timings).ok).toBe(true)
    // 不重测的话，这一下就足以被判为随长度急剧增长
    const once = samples.map((text, at) => ({ length: text.length, ms: at === index ? 30.01 : 0.01 }))
    expect(judgePerformance(once)).toMatchObject({ ok: false, growth: true })
  })

  it('每一次都慢的样本照样拦下', () => {
    const samples = adversarialSamples()
    const index = samples.findIndex((text) => text.length > 28)
    const clock = fakeClock()
    for (const read of [firstMeasureEnd(index), afterFirstPass + 3, afterFirstPass + 6]) clock.stall(read, 30)
    const timings = runWorkerSource('a', '', clock)
    expect(timings[index].ms).toBe(30.01)
    expect(judgePerformance(timings)).toMatchObject({ ok: false, growth: true })
  })

  it('重测有预算：第一遍已经超出预算的不再重测（整轮慢的表达式结论不会变）', () => {
    const clock = fakeClock()
    for (let read = 1; read <= 1000; read += 1) clock.stall(read, 4)
    const timings = runWorkerSource('a', '', clock)
    // 看一次预算就退出，没有重测
    expect(clock.reads()).toBe(afterFirstPass + 2)
    expect(judgePerformance(timings)).toMatchObject({ ok: false, timedOut: false })
  })

  // 耗时随样本长度急剧增长：不靠总耗时（快的机器上 (a|aa)+$ 在 32 个字符内就跑完了），靠长短两组的比值
  const timings = (msOf: (length: number) => number): SampleTiming[] =>
    adversarialSamples().map((text) => ({ length: text.length, ms: msOf(text.length) }))

  it('判定看的是随长度的增长：平的不拦、急剧增长的拦、低于下限的不拦、线性增长的也不拦', () => {
    expect(judgePerformance(timings(() => 0.01))).toMatchObject({ ok: true })
    // 指数级：长的 200 毫秒（总耗时也超过 150 毫秒）
    expect(judgePerformance(timings((length) => (length > 28 ? 200 : length > 12 ? 0.5 : 0.01))).ok).toBe(false)
    // 总耗时没超、比值很大（快的机器）：长的 4 毫秒、中的 0.5 毫秒
    expect(judgePerformance(timings((length) => (length > 28 ? 4 : length > 12 ? 0.5 : 0.01)))).toMatchObject({ ok: false, timedOut: false, growth: true })
    // 低于下限：长的只有 2 毫秒，比值再大也是噪声
    expect(judgePerformance(timings((length) => (length > 28 ? 2 : 0.01))).ok).toBe(true)
    // 线性增长：长的 1.5 毫秒、中的 0.4 毫秒，比值不到 6，总耗时也没超
    expect(judgePerformance(timings((length) => (length > 28 ? 1.5 : length > 12 ? 0.4 : 0.1))).ok).toBe(true)
    // 总耗时超了但比值不大：每条样本都慢
    expect(judgePerformance(timings((length) => (length > 12 ? 2 : 0.01)))).toMatchObject({ ok: false, timedOut: false })
  })

  it('对抗性样本都是短文本且覆盖「差一点匹配」的结尾', () => {
    const samples = adversarialSamples()
    expect(samples.length).toBeGreaterThan(50)
    expect(samples.some((text) => text.endsWith('!'))).toBe(true)
    // 最长的种子 6 个字符重复 40 次，再加一个「差一点匹配」的字符
    expect(samples.every((text) => text.length <= 241)).toBe(true)
    expect(samples.some((text) => text.length === 241)).toBe(true)
  })
})
