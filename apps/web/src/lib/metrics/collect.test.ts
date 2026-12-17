import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { loadQueueMonitor, type QueueMonitorReport } from '@/lib/queue/monitor'

import { collectPlatformMetrics, COLLECTOR_OK, queueSamples, runCollector, workerSamples } from './collect'
import { httpRegistry, HTTP_METRICS } from './registry'
import { readWorkerStats } from './workerStats'

vi.mock('@/lib/db/pool', () => ({ getDbPool: vi.fn() }))
vi.mock('@/lib/queue/monitor', () => ({ loadQueueMonitor: vi.fn() }))
vi.mock('@/lib/diagnostics', () => ({ readAppVersion: () => '9.9.9' }))
vi.mock('@/lib/queue/queues', () => ({ getRedisConnection: vi.fn() }))
vi.mock('@/lib/metrics/workerStats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/metrics/workerStats')>()),
  readWorkerStats: vi.fn(),
}))

const mockedPool = vi.mocked(getDbPool)
const mockedMonitor = vi.mocked(loadQueueMonitor)
const mockedWorkerStats = vi.mocked(readWorkerStats)

const report = (overrides: Partial<QueueMonitorReport> = {}): QueueMonitorReport => ({
  available: true,
  activeBomLocks: 2,
  outbox: { pending: 3, failed: 1, dispatchedLast24h: 40 },
  queues: [
    {
      name: 'import-queue',
      waiting: 1,
      active: 2,
      completed: 10,
      failed: 0,
      delayed: 0,
      paused: 0,
      recentFailed: [],
      recentActive: [],
    },
  ],
  ...overrides,
})

const healthy = () => {
  mockedPool.mockReturnValue({ query: vi.fn().mockResolvedValue({}), totalCount: 3, idleCount: 2, waitingCount: 1 } as never)
  mockedMonitor.mockResolvedValue(report())
  mockedWorkerStats.mockResolvedValue({ workersAlive: 1, jobs: [{ queue: 'import-queue', job: 'bom-import', completed: 4, failed: 1, durationMs: 2500 }] })
}

// 标签的比较与键的书写顺序无关
const canonical = (labels?: Record<string, string | number>) =>
  JSON.stringify(Object.entries(labels ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))
const valueOf = (samples: { name: string; labels?: Record<string, string | number>; value: number }[], name: string, labels?: Record<string, string | number>) =>
  samples.find((sample) => sample.name === name && canonical(sample.labels) === canonical(labels))?.value

const collectorOk = (samples: Array<{ name: string; labels?: Record<string, string | number>; value: number }>, collector: string) =>
  valueOf(samples, COLLECTOR_OK, { collector })

beforeEach(() => {
  healthy()
  httpRegistry.reset()
})

describe('collectPlatformMetrics：各采集器互不连坐', () => {
  it('依赖都正常时五个采集器全部可用，样本覆盖进程、HTTP、连接池、队列与 Worker', async () => {
    httpRegistry.inc(HTTP_METRICS.requests, { method: 'GET', route: '/api/health', status: 200 })
    const { samples, errors } = await collectPlatformMetrics()

    expect(errors).toEqual([])
    for (const collector of ['process', 'http', 'database', 'queues', 'worker']) expect(collectorOk(samples, collector)).toBe(1)
    expect(valueOf(samples, 'autobom_build_info', { version: '9.9.9' })).toBe(1)
    expect(valueOf(samples, 'autobom_process_uptime_seconds')).toBeGreaterThanOrEqual(0)
    expect(valueOf(samples, HTTP_METRICS.requests, { method: 'GET', route: '/api/health', status: 200 })).toBe(1)
    expect(valueOf(samples, 'autobom_db_pool_connections', { state: 'idle' })).toBe(2)
    expect(valueOf(samples, 'autobom_db_pool_connections', { state: 'waiting' })).toBe(1)
    expect(valueOf(samples, 'autobom_queue_jobs', { queue: 'import-queue', state: 'active' })).toBe(2)
    expect(valueOf(samples, 'autobom_bom_locks_active')).toBe(2)
    expect(valueOf(samples, 'autobom_workers_alive')).toBe(1)
    expect(valueOf(samples, 'autobom_jobs_processed_total', { queue: 'import-queue', job: 'bom-import', outcome: 'completed' })).toBe(4)
  })

  it('队列监控拿不到数据（Redis 不通）时只有 queues 采集器标成不可用', async () => {
    mockedMonitor.mockResolvedValue(report({ available: false, error: 'connection refused', queues: [] }))
    const { samples, errors } = await collectPlatformMetrics()

    expect(errors).toEqual([{ collector: 'queues', error: 'connection refused' }])
    expect(collectorOk(samples, 'queues')).toBe(0)
    for (const collector of ['process', 'http', 'database', 'worker']) expect(collectorOk(samples, collector)).toBe(1)
    // 不可用的采集器不输出半截数据
    expect(samples.some((sample) => sample.name === 'autobom_queue_jobs' || sample.name === 'autobom_outbox_jobs')).toBe(false)
  })

  it('数据库查询抛错时 database 采集器不可用，其余照常', async () => {
    mockedPool.mockReturnValue({ query: vi.fn().mockRejectedValue(new Error('sorry, too many clients already')), totalCount: 0, idleCount: 0, waitingCount: 0 } as never)
    const { samples, errors } = await collectPlatformMetrics()
    expect(errors).toEqual([{ collector: 'database', error: 'sorry, too many clients already' }])
    expect(collectorOk(samples, 'database')).toBe(0)
    expect(collectorOk(samples, 'queues')).toBe(1)
  })

  it('某个采集器卡住不返回时按超时记为不可用，整次抓取不会跟着卡死', async () => {
    mockedWorkerStats.mockImplementation(() => new Promise(() => undefined))
    const startedAt = Date.now()
    const { samples, errors } = await collectPlatformMetrics({ timeoutMs: 60 })
    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(errors).toEqual([{ collector: 'worker', error: expect.stringContaining('timed out after 60ms') }])
    expect(collectorOk(samples, 'worker')).toBe(0)
    expect(collectorOk(samples, 'process')).toBe(1)
  })

  it('并入调用方传进来的业务口径采集（传 Promise 时与平台采集并行），失败的一样记名字', async () => {
    const { samples, errors } = await collectPlatformMetrics({
      extra: [
        Promise.resolve({ name: 'integrations', samples: [{ name: 'autobom_api_keys', type: 'gauge', labels: { state: 'active' }, value: 2 }] }),
        { name: 'business', samples: [], error: 'boom' },
      ],
    })
    expect(valueOf(samples, 'autobom_api_keys', { state: 'active' })).toBe(2)
    expect(errors).toEqual([{ collector: 'business', error: 'boom' }])
    expect(samples.filter((sample) => sample.name === 'autobom_api_keys')).toHaveLength(1)
  })
})

describe('runCollector', () => {
  it('采集函数同步抛错也只记为不可用；成功时样本后面跟一个 ok 标记', async () => {
    const failed = await runCollector('x', () => {
      throw new Error('sync boom')
    })
    expect(failed).toEqual({ name: 'x', samples: [{ name: COLLECTOR_OK, type: 'gauge', labels: { collector: 'x' }, value: 0 }], error: 'sync boom' })

    const ok = await runCollector('y', () => [{ name: 'm', type: 'gauge', value: 1 }])
    expect(ok).toEqual({
      name: 'y',
      samples: [
        { name: 'm', type: 'gauge', value: 1 },
        { name: COLLECTOR_OK, type: 'gauge', labels: { collector: 'y' }, value: 1 },
      ],
    })
  })
})

describe('样本换算', () => {
  it('queueSamples：每个队列六个状态各一条，外加 BOM 锁与外箱三态；监控不可用时抛错', () => {
    const samples = queueSamples(report())
    expect(samples.filter((sample) => sample.name === 'autobom_queue_jobs')).toHaveLength(6)
    expect(valueOf(samples, 'autobom_queue_jobs', { queue: 'import-queue', state: 'waiting' })).toBe(1)
    expect(valueOf(samples, 'autobom_queue_jobs', { queue: 'import-queue', state: 'paused' })).toBe(0)
    expect(valueOf(samples, 'autobom_outbox_jobs', { state: 'dispatched_24h' })).toBe(40)
    expect(() => queueSamples(report({ available: false }))).toThrow('queue monitor unavailable')
  })

  it('workerSamples：完成与失败各一条计数，耗时只输出 _sum 与 _count', () => {
    const samples = workerSamples({ workersAlive: 2, jobs: [{ queue: 'export-queue', job: 'export-bom-result', completed: 3, failed: 1, durationMs: 4000 }] })
    expect(samples).toEqual([
      { name: 'autobom_workers_alive', type: 'gauge', value: 2 },
      { name: 'autobom_jobs_processed_total', type: 'counter', labels: { queue: 'export-queue', job: 'export-bom-result', outcome: 'completed' }, value: 3 },
      { name: 'autobom_jobs_processed_total', type: 'counter', labels: { queue: 'export-queue', job: 'export-bom-result', outcome: 'failed' }, value: 1 },
      { name: 'autobom_job_duration_seconds_sum', type: 'histogram', labels: { queue: 'export-queue', job: 'export-bom-result' }, value: 4 },
      { name: 'autobom_job_duration_seconds_count', type: 'histogram', labels: { queue: 'export-queue', job: 'export-bom-result' }, value: 4 },
    ])
  })
})
