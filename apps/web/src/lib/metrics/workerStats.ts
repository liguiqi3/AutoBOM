// Worker 侧指标（v0.40.0，平台基础设施层）：Worker 与 Web 是两个进程，指标端点活在 Web 里，
// 所以 Worker 把「我还活着」的心跳和「处理了多少任务、花了多久」的累计值写进 Redis，抓取时由 Web 读出来。
// 键都带 autobom:metrics 前缀；任务名只收代码里写死的那些（Worker 里的分派表），标签数量有上限。

import { hostname } from 'node:os'
import { performance } from 'node:perf_hooks'

import { getRedisConnection } from '@/lib/queue/queues'

export const WORKER_HEARTBEAT_PREFIX = 'autobom:metrics:worker:heartbeat:'
export const WORKER_JOBS_HASH = 'autobom:metrics:jobs'
// 心跳的有效期：连续三个周期没续上就认为这个 Worker 掉了
export const WORKER_HEARTBEAT_TTL_SECONDS = 90
export const WORKER_HEARTBEAT_INTERVAL_MS = 30_000
export const REDIS_OP_TIMEOUT_MS = 2_000

// 连接是 maxRetriesPerRequest: null（给 BullMQ 用的），Redis 不可达时命令会无限排队：统计相关的读写一律带超时
export const withTimeout = <T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })

export type WorkerJobOutcome = 'completed' | 'failed'

// 任务名归一：只留代码里写死的短名字，其余一律归到 other
export const normalizeJobName = (name: unknown): string => {
  const value = String(name || '')
  return /^[a-z0-9_-]{1,48}$/i.test(value) ? value : 'other'
}

const queueNameOf = (value: string): string => (/^[a-z0-9_-]{1,48}$/i.test(value) ? value : 'other')

// 处理完一个任务后调用；统计写不进去只吞掉，不能影响任务本身的结果
export const recordWorkerJob = async (input: { queue: string; job: string; outcome: WorkerJobOutcome; durationMs: number }): Promise<void> => {
  const base = `${queueNameOf(input.queue)}|${normalizeJobName(input.job)}`
  try {
    await withTimeout(
      getRedisConnection()
        .multi()
        .hincrby(WORKER_JOBS_HASH, `${base}|${input.outcome}`, 1)
        .hincrbyfloat(WORKER_JOBS_HASH, `${base}|duration_ms`, Math.max(0, Math.round(input.durationMs)))
        .exec(),
      REDIS_OP_TIMEOUT_MS,
      'record worker job',
    )
  } catch {
    // 统计是尽力而为：Redis 瞬断时丢一两条计数没关系
  }
}

// 给队列的处理函数包一层计时与统计：成功记一次完成；抛错记一次失败后原样抛出，让队列照常重试。
// 统计写不进去只吞掉（见 recordWorkerJob），不影响任务本身的结果
export const measuredProcessor = <T>(
  queue: string,
  processor: (job: T) => Promise<unknown>,
  now: () => number = () => performance.now(),
) => async (job: T): Promise<unknown> => {
  const startedAt = now()
  const jobName = normalizeJobName((job as { name?: unknown } | undefined)?.name)
  try {
    const result = await processor(job)
    await recordWorkerJob({ queue, job: jobName, outcome: 'completed', durationMs: now() - startedAt })
    return result
  } catch (error) {
    await recordWorkerJob({ queue, job: jobName, outcome: 'failed', durationMs: now() - startedAt })
    throw error
  }
}

let heartbeatTimer: NodeJS.Timeout | undefined
let heartbeatKey = ''

// Worker 启动时调用：立刻写一次心跳，之后每隔一个周期续期；返回停止函数（退出时删掉自己的键，指标端点马上看到它下线）
export const startWorkerHeartbeat = (instanceId = `${hostname()}:${process.pid}:${Date.now().toString(36)}`): (() => Promise<void>) => {
  const key = `${WORKER_HEARTBEAT_PREFIX}${instanceId}`
  heartbeatKey = key
  const beat = () => {
    void withTimeout(getRedisConnection().set(key, new Date().toISOString(), 'EX', WORKER_HEARTBEAT_TTL_SECONDS), REDIS_OP_TIMEOUT_MS, 'worker heartbeat').catch(
      () => undefined,
    )
  }
  beat()
  heartbeatTimer = setInterval(beat, WORKER_HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref?.()
  return async () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    if (heartbeatKey) await getRedisConnection().del(heartbeatKey).catch(() => undefined)
    heartbeatKey = ''
  }
}

export type WorkerJobStat = { queue: string; job: string; completed: number; failed: number; durationMs: number }

export type WorkerStats = { workersAlive: number; jobs: WorkerJobStat[] }

// 指标端点抓取时调用：数一数还有心跳的 Worker，读出累计的任务统计
export const readWorkerStats = async (timeoutMs = REDIS_OP_TIMEOUT_MS): Promise<WorkerStats> => {
  const redis = getRedisConnection()
  const [keys, raw] = await withTimeout(Promise.all([scanKeys(redis, WORKER_HEARTBEAT_PREFIX), redis.hgetall(WORKER_JOBS_HASH)]), timeoutMs, 'read worker stats')
  const stats = new Map<string, WorkerJobStat>()
  for (const [field, value] of Object.entries(raw ?? {})) {
    const parts = field.split('|')
    if (parts.length !== 3) continue
    const [queue, job, measure] = parts
    const base = `${queue}|${job}`
    const entry = stats.get(base) ?? { queue, job, completed: 0, failed: 0, durationMs: 0 }
    if (measure === 'completed' || measure === 'failed') entry[measure] = Number(value) || 0
    else if (measure === 'duration_ms') entry.durationMs = Number(value) || 0
    else continue
    stats.set(base, entry)
  }
  return { workersAlive: keys.length, jobs: [...stats.values()].sort((a, b) => (a.queue + a.job < b.queue + b.job ? -1 : 1)) }
}

// SCAN 而不是 KEYS：不阻塞 Redis；带总量上限，防止异常情况下键被刷爆
const scanKeys = async (redis: ReturnType<typeof getRedisConnection>, prefix: string): Promise<string[]> => {
  const out: string[] = []
  let cursor = '0'
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200)
    cursor = next
    out.push(...keys)
  } while (cursor !== '0' && out.length < 5000)
  return out
}
