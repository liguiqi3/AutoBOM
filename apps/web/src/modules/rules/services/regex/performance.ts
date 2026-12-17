import { Worker } from 'node:worker_threads'

// 正则的回溯实测：在独立线程里用对抗性样本跑一遍，超时即终止线程并判为不可用。
// 用户自己写的规则会在导入进程里对成千上万行执行，灾难性回溯会把整个导入卡死，
// 而静态的「量词嵌套」检查既会漏报也会误报，所以保存前以实测为准
export type PatternPerformance =
  | { ok: true; ms: number }
  // timedOut：整轮超过 TIMEOUT_MS；growth：没有超时，但耗时随样本长度急剧增长（多项式 / 指数级回溯）
  | { ok: false; timedOut: boolean; ms: number; growth?: boolean }

export type SampleTiming = { length: number; ms: number }

const TIMEOUT_MS = 800
// 对抗性样本都很短，正常表达式瞬间跑完；明显超出的说明存在多项式级别的回溯
const SLOW_MS = 150
// 只看总耗时会在快的机器上漏报：(a|aa)+$ 在 32 个字符上只有三百多万步，快的运行器 150 毫秒内就跑完了
// （持续集成上的用例抓到）。所以另看「随长度的增长」：把样本按长度分成短 / 中 / 长三组，取各组最大的单次耗时，
// 长的一组不低于一个下限、且是中的一组的 GROWTH_FACTOR 倍以上，就判为回溯随长度急剧增长——
// 机器快慢对两组是等比的，比值不受影响；正常表达式三组都是微秒级，到不了下限
const GROWTH_FLOOR_MS = 4
const GROWTH_FACTOR = 6
const SHORT_MAX = 12
const MID_MAX = 28
// 单条样本量的是墙钟时间，会把「线程被别的进程挤开」也算进去：机器忙的时候（持续集成上两核跑着四个进程），
// 一条瞬间跑完的样本也能量出几十毫秒，被判成随长度急剧增长（2026-12-15 抓到）。所以不低于下限的样本再各跑两遍，
// 取三次里最小的一次；真正回溯的样本每一次都慢，最小值照样大。重测的总时间有个预算，慢的表达式不在这上面白等
const MEASUREMENTS = 3
const REMEASURE_BUDGET_MS = 400

// 重复片段加一个「差一点就匹配」的结尾，是灾难性回溯的典型触发方式
export const adversarialSamples = (): string[] => {
  const seeds = ['a', 'ab', '0', ' ', 'a1 ', '11.22,']
  const samples: string[] = []
  for (const seed of seeds) {
    for (const reps of [4, 8, 12, 16, 24, 32, 40]) {
      samples.push(seed.repeat(reps), `${seed.repeat(reps)}!`, `${seed.repeat(reps)}X`)
    }
  }
  return samples
}

const bucketMax = (timings: SampleTiming[], predicate: (length: number) => boolean) =>
  timings.reduce((max, entry) => (predicate(entry.length) && entry.ms > max ? entry.ms : max), 0)

// 纯函数：由每个样本的耗时判断这个表达式能不能用（不开线程，用例直接喂耗时）。先看增长、再看总耗时：
// 两个条件都成立时记的是「随长度急剧增长」，因为它是更具体的原因
export const judgePerformance = (timings: SampleTiming[]): PatternPerformance => {
  const ms = timings.reduce((total, entry) => total + entry.ms, 0)
  const short = bucketMax(timings, (length) => length <= SHORT_MAX)
  const mid = bucketMax(timings, (length) => length > SHORT_MAX && length <= MID_MAX)
  const long = bucketMax(timings, (length) => length > MID_MAX)
  if (long >= GROWTH_FLOOR_MS && long >= Math.max(short, mid) * GROWTH_FACTOR) return { ok: false, timedOut: false, ms, growth: true }
  if (ms > SLOW_MS) return { ok: false, timedOut: false, ms }
  return { ok: true, ms }
}

// 线程里只跑纯 JS，不经打包器；编译失败由调用方的编译检查负责报告。
// 计时只读 performance.now()：用例把它换成能造出「被挤开一次」的假时钟，在当前线程里跑这段源码（见 performance.test.ts）
export const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
const NOISE_MS = ${GROWTH_FLOOR_MS};
const MEASUREMENTS = ${MEASUREMENTS};
const BUDGET_MS = ${REMEASURE_BUDGET_MS};
parentPort.on('message', ({ pattern, flags, samples }) => {
  const started = performance.now();
  try {
    const regex = new RegExp(pattern, flags);
    // 第一次执行要先编译：先跑一条不计时
    regex.test(samples[0]);
    const elapsed = (text) => {
      const at = performance.now();
      regex.test(text);
      return performance.now() - at;
    };
    const ms = samples.map(elapsed);
    for (let round = 1; round < MEASUREMENTS && performance.now() - started < BUDGET_MS; round += 1) {
      for (let index = 0; index < samples.length; index += 1) {
        if (ms[index] >= NOISE_MS) ms[index] = Math.min(ms[index], elapsed(samples[index]));
      }
    }
    parentPort.postMessage({ timings: samples.map((text, index) => ({ length: text.length, ms: ms[index] })), ms: performance.now() - started });
  } catch (error) {
    parentPort.postMessage({ timings: [], ms: 0 });
  }
});
`

export const checkPatternPerformance = (pattern: string, flags: string): Promise<PatternPerformance> =>
  new Promise((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(WORKER_SOURCE, { eval: true })
    } catch {
      // 起不了线程的运行环境：不拦截，交给编译检查
      resolve({ ok: true, ms: 0 })
      return
    }

    let settled = false
    const finish = (result: PatternPerformance) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: false, timedOut: true, ms: TIMEOUT_MS }), TIMEOUT_MS)

    worker.once('message', (message: { timings?: SampleTiming[]; ms?: number }) => {
      const timings = Array.isArray(message?.timings) ? message.timings : []
      if (timings.length === 0) {
        // 编译失败：由编译检查负责报告，这里不拦截
        finish({ ok: true, ms: 0 })
        return
      }
      finish(judgePerformance(timings))
    })
    worker.once('error', () => finish({ ok: true, ms: 0 }))
    // g / y 会带着 lastIndex 状态，实测时去掉
    worker.postMessage({ pattern, flags: flags.replace(/[gy]/g, ''), samples: adversarialSamples() })
  })
