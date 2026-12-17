// 指标采集（v0.40.0，平台基础设施层）：抓取时把各来源汇总成一份样本列表。
// 每个采集器各自带超时、互不连坐：Redis 或数据库不通时对应的采集器标记为不可用（autobom_metrics_collector_ok = 0），
// 其余指标照常输出——一次抓取不能因为某一个依赖挂了就整份失败或卡住。
// 业务口径的指标（比如投递成功率）不在这里算：lib 不引用业务模块，由路由从业务模块取来后经 extra 传进来。

import { readAppVersion } from '@/lib/diagnostics'
import { getDbPool } from '@/lib/db/pool'
import { loadQueueMonitor, type QueueMonitorReport } from '@/lib/queue/monitor'

import { readEventLoopLag } from './http'
import { HTTP_METRICS_META, httpRegistry, type MetricSample, type MetricMeta } from './registry'
import { readWorkerStats, withTimeout, type WorkerStats } from './workerStats'

export const COLLECTOR_TIMEOUT_MS = 3_000

export const METRICS_META: Record<string, MetricMeta> = {
  ...HTTP_METRICS_META,
  autobom_build_info: { help: 'Build information (version of the running app)', type: 'gauge' },
  autobom_process_start_time_seconds: { help: 'Process start time as unix seconds', type: 'gauge' },
  autobom_process_uptime_seconds: { help: 'Seconds since the web process started', type: 'gauge' },
  autobom_process_heap_used_bytes: { help: 'Node.js heap in use', type: 'gauge' },
  autobom_process_heap_total_bytes: { help: 'Node.js heap allocated', type: 'gauge' },
  autobom_process_rss_bytes: { help: 'Resident set size of the web process', type: 'gauge' },
  autobom_process_external_bytes: { help: 'Memory used by C++ objects bound to JavaScript objects', type: 'gauge' },
  autobom_event_loop_lag_p99_seconds: { help: 'Event loop delay P99 since the previous scrape', type: 'gauge' },
  autobom_event_loop_lag_max_seconds: { help: 'Event loop delay maximum since the previous scrape', type: 'gauge' },
  autobom_db_pool_connections: { help: 'Connections of the shared pg pool of the web process by state (total, idle, waiting)', type: 'gauge' },
  autobom_queue_jobs: { help: 'BullMQ jobs by queue and state', type: 'gauge' },
  autobom_bom_locks_active: { help: 'PostgreSQL advisory locks held per BOM', type: 'gauge' },
  autobom_outbox_jobs: { help: 'Transactional outbox rows by state (pending, failed, dispatched_24h)', type: 'gauge' },
  autobom_workers_alive: { help: 'Worker processes with a live heartbeat', type: 'gauge' },
  autobom_jobs_processed_total: { help: 'Background jobs finished by the worker, by queue, job name and outcome', type: 'counter' },
  autobom_job_duration_seconds: { help: 'Background job duration in seconds, by queue and job name', type: 'histogram' },
  autobom_metrics_collector_ok: { help: 'Whether the collector produced data on the latest scrape (1) or failed / timed out (0)', type: 'gauge' },
}

export type CollectorName = 'process' | 'http' | 'database' | 'queues' | 'worker'

export type CollectResult = {
  samples: MetricSample[]
  errors: Array<{ collector: CollectorName | string; error: string }>
}

const processStartedAt = new Date()

const processSamples = (): MetricSample[] => {
  const memory = process.memoryUsage()
  const lag = readEventLoopLag()
  return [
    { name: 'autobom_build_info', type: 'gauge', labels: { version: readAppVersion() }, value: 1 },
    { name: 'autobom_process_start_time_seconds', type: 'gauge', value: Math.floor(processStartedAt.getTime() / 1000) },
    { name: 'autobom_process_uptime_seconds', type: 'gauge', value: Math.floor(process.uptime()) },
    { name: 'autobom_process_heap_used_bytes', type: 'gauge', value: memory.heapUsed },
    { name: 'autobom_process_heap_total_bytes', type: 'gauge', value: memory.heapTotal },
    { name: 'autobom_process_rss_bytes', type: 'gauge', value: memory.rss },
    { name: 'autobom_process_external_bytes', type: 'gauge', value: memory.external },
    { name: 'autobom_event_loop_lag_p99_seconds', type: 'gauge', value: lag.p99Seconds },
    { name: 'autobom_event_loop_lag_max_seconds', type: 'gauge', value: lag.maxSeconds },
  ]
}

const databaseSamples = async (): Promise<MetricSample[]> => {
  const pool = getDbPool()
  await pool.query('SELECT 1')
  const byState: Record<'total' | 'idle' | 'waiting', number> = { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }
  return (['total', 'idle', 'waiting'] as const).map((state) => ({
    name: 'autobom_db_pool_connections',
    type: 'gauge',
    labels: { state },
    value: byState[state],
  }))
}

const QUEUE_STATES = ['waiting', 'active', 'delayed', 'completed', 'failed', 'paused'] as const

export const queueSamples = (monitor: QueueMonitorReport): MetricSample[] => {
  // Redis 不通时 loadQueueMonitor 不抛错而是返回 available = false：这里把它当成采集失败
  if (!monitor.available) throw new Error(monitor.error || 'queue monitor unavailable')
  const samples: MetricSample[] = [{ name: 'autobom_bom_locks_active', type: 'gauge', value: monitor.activeBomLocks }]
  for (const queue of monitor.queues) {
    for (const state of QUEUE_STATES) {
      samples.push({ name: 'autobom_queue_jobs', type: 'gauge', labels: { queue: queue.name, state }, value: Number(queue[state]) || 0 })
    }
  }
  samples.push(
    { name: 'autobom_outbox_jobs', type: 'gauge', labels: { state: 'pending' }, value: monitor.outbox.pending },
    { name: 'autobom_outbox_jobs', type: 'gauge', labels: { state: 'failed' }, value: monitor.outbox.failed },
    { name: 'autobom_outbox_jobs', type: 'gauge', labels: { state: 'dispatched_24h' }, value: monitor.outbox.dispatchedLast24h },
  )
  return samples
}

export const workerSamples = (stats: WorkerStats): MetricSample[] => {
  const samples: MetricSample[] = [{ name: 'autobom_workers_alive', type: 'gauge', value: stats.workersAlive }]
  for (const job of stats.jobs) {
    const labels = { job: job.job, queue: job.queue }
    samples.push(
      { name: 'autobom_jobs_processed_total', type: 'counter', labels: { ...labels, outcome: 'completed' }, value: job.completed },
      { name: 'autobom_jobs_processed_total', type: 'counter', labels: { ...labels, outcome: 'failed' }, value: job.failed },
      // Worker 记的是毫秒之和与次数；直方图只剩这两个数，所以只输出 _sum 与 _count，没有分桶
      { name: 'autobom_job_duration_seconds_sum', type: 'histogram', labels, value: job.durationMs / 1000 },
      { name: 'autobom_job_duration_seconds_count', type: 'histogram', labels, value: job.completed + job.failed },
    )
  }
  return samples
}

// extra：调用方接入的业务口径采集（传 Promise 即可与平台采集并行，不必先等它跑完）
export type CollectOptions = { timeoutMs?: number; extra?: Array<CollectorOutcome | Promise<CollectorOutcome>> }

export type CollectorOutcome = { name: string; samples: MetricSample[]; error?: string }

export const COLLECTOR_OK = 'autobom_metrics_collector_ok'

// 跑一个采集器：带超时，失败或超时只记为该采集器不可用（autobom_metrics_collector_ok = 0），不往外抛。
// 平台采集与路由里接入的业务口径采集共用这一套
export const runCollector = async (
  name: string,
  collect: () => Promise<MetricSample[]> | MetricSample[],
  timeoutMs: number = COLLECTOR_TIMEOUT_MS,
): Promise<CollectorOutcome> => {
  try {
    const collected = await withTimeout(Promise.resolve().then(collect), timeoutMs, `collector ${name}`)
    return { name, samples: [...collected, { name: COLLECTOR_OK, type: 'gauge', labels: { collector: name }, value: 1 }] }
  } catch (error) {
    return {
      name,
      samples: [{ name: COLLECTOR_OK, type: 'gauge', labels: { collector: name }, value: 0 }],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// 一次抓取：平台各采集器并行、各自带超时（最慢也就一个超时的时长），再并入调用方传进来的业务口径采集结果
export const collectPlatformMetrics = async (options: CollectOptions = {}): Promise<CollectResult> => {
  const timeoutMs = options.timeoutMs ?? COLLECTOR_TIMEOUT_MS
  const outcomes = await Promise.all([
    runCollector('process', processSamples, timeoutMs),
    runCollector('http', () => httpRegistry.snapshot(), timeoutMs),
    runCollector('database', databaseSamples, timeoutMs),
    runCollector('queues', async () => queueSamples(await loadQueueMonitor()), timeoutMs),
    runCollector('worker', async () => workerSamples(await readWorkerStats(timeoutMs)), timeoutMs),
    ...(options.extra ?? []),
  ])
  const errors: CollectResult['errors'] = []
  const samples: MetricSample[] = []
  for (const outcome of outcomes) {
    samples.push(...outcome.samples)
    if (outcome.error) errors.push({ collector: outcome.name, error: outcome.error })
  }
  return { samples, errors }
}
