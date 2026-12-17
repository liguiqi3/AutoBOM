// 浏览器端的正则执行：放到 Web Worker 里跑并设超时。
// 用户在预览框里试写的表达式可能是灾难性回溯，在主线程执行会冻结整个页面；放到底层线程里，超时后直接终止
export type SampleMatch = { index: number; end: number; match: string; groups: Array<string | null> } | null

export type ExecOutcome =
  | { state: 'matched'; results: SampleMatch[] }
  | { state: 'invalid'; error: string }
  | { state: 'timeout' }
  | { state: 'unavailable' }

// 线程里只跑纯 JS：对每条样本执行一次，返回命中位置与各捕获组
const WORKER_SOURCE = `
self.onmessage = function (event) {
  var data = event.data;
  try {
    var regex = new RegExp(data.pattern, data.flags || 'i');
    var results = data.samples.map(function (text) {
      var match = regex.exec(text);
      if (!match) return null;
      var groups = [];
      for (var index = 1; index < match.length; index += 1) groups.push(match[index] === undefined ? null : match[index]);
      return { index: match.index, end: match.index + match[0].length, match: match[0], groups: groups };
    });
    self.postMessage({ id: data.id, ok: true, results: results });
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: String(error && error.message) });
  }
};
`

type Pending = { resolve: (outcome: ExecOutcome) => void; timer: ReturnType<typeof setTimeout> }

let worker: Worker | null = null
let sequence = 0
const pending = new Map<number, Pending>()

const settle = (id: number, outcome: ExecOutcome) => {
  const entry = pending.get(id)
  if (!entry) return
  pending.delete(id)
  clearTimeout(entry.timer)
  entry.resolve(outcome)
}

const reset = () => {
  worker?.terminate()
  worker = null
  for (const id of [...pending.keys()]) settle(id, { state: 'unavailable' })
}

const getWorker = (): Worker | null => {
  if (typeof Worker === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') return null
  if (worker) return worker
  try {
    worker = new Worker(URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' })))
  } catch {
    worker = null
    return null
  }
  worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; results?: SampleMatch[]; error?: string }>) => {
    const message = event.data
    settle(message.id, message.ok ? { state: 'matched', results: message.results || [] } : { state: 'invalid', error: message.error || '' })
  }
  worker.onerror = () => reset()
  return worker
}

export const execRegex = async (pattern: string, flags: string, samples: string[], timeoutMs = 500): Promise<ExecOutcome> => {
  if (!pattern) return { state: 'matched', results: samples.map(() => null) }
  const target = getWorker()
  if (!target) return { state: 'unavailable' }

  sequence += 1
  const id = sequence
  return new Promise<ExecOutcome>((resolve) => {
    // g / y 会带着 lastIndex 状态影响下一次执行，预览时去掉
    pending.set(id, {
      resolve,
      timer: setTimeout(() => {
        settle(id, { state: 'timeout' })
        reset()
      }, timeoutMs),
    })
    target.postMessage({ id, pattern, flags: flags.replace(/[gy]/g, ''), samples })
  })
}
