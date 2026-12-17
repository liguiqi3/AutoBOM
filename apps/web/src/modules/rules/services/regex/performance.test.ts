import { describe, expect, it } from 'vitest'

import { adversarialSamples, checkPatternPerformance, judgePerformance, type SampleTiming } from './performance'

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
