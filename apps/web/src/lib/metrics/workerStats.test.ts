import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getRedisConnection } from '@/lib/queue/queues'

import {
  measuredProcessor,
  normalizeJobName,
  readWorkerStats,
  recordWorkerJob,
  startWorkerHeartbeat,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_PREFIX,
  WORKER_HEARTBEAT_TTL_SECONDS,
  WORKER_JOBS_HASH,
  withTimeout,
} from './workerStats'

vi.mock('@/lib/queue/queues', () => ({ getRedisConnection: vi.fn() }))

// 顶替 ioredis：只实现用到的那几条命令。set / del / scan 走 store（心跳键），HINCRBY 系列与 HGETALL 走 hash（任务统计）。
// multi() 里排队的命令到 exec() 才真正生效：让 exec 失败就是「这批统计没写进去」
const fakeRedis = () => {
  const store = new Map<string, string>()
  const hash = new Map<string, string>()
  const bump = (field: string, increment: number) => hash.set(field, String(Number(hash.get(field) ?? 0) + Number(increment)))
  let queued: Array<() => void> = []
  const exec = vi.fn(async () => {
    for (const operation of queued) operation()
    queued = []
    return []
  })
  const redis = {
    store,
    hash,
    exec,
    set: vi.fn(async (key: string, value: string, ..._rest: unknown[]) => {
      store.set(key, value)
      return 'OK'
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key)
      return 1
    }),
    hgetall: vi.fn(async () => Object.fromEntries(hash)),
    scan: vi.fn(async () => ['0', [...store.keys()]]),
    multi: () => {
      queued = []
      const chain = {
        hincrby: (_key: string, field: string, increment: number) => {
          queued.push(() => bump(field, increment))
          return chain
        },
        hincrbyfloat: (_key: string, field: string, increment: number) => {
          queued.push(() => bump(field, increment))
          return chain
        },
        exec: () => exec(),
      }
      return chain
    },
  }
  return redis
}

type FakeRedis = ReturnType<typeof fakeRedis>
let redis: FakeRedis
const mockedConnection = vi.mocked(getRedisConnection)

// recordWorkerJob 往 hash 里写的字段形如 <队列>|<任务>|<度量>
const FIELD_PREFIX = 'import-queue|bom-import|'

// 可控的时钟：measuredProcessor 用它算耗时
const clock = () => {
  let now = 1_000
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
  }
}

beforeEach(() => {
  redis = fakeRedis()
  mockedConnection.mockReturnValue(redis as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('withTimeout', () => {
  it('正常完成时原样返回；原来的错误原样抛出；卡住时按给定的时长超时', async () => {
    await expect(withTimeout(Promise.resolve(7), 1_000)).resolves.toBe(7)
    await expect(withTimeout(Promise.reject(new Error('down')), 1_000)).rejects.toThrow('down')
    await expect(withTimeout(Promise.reject('plain'), 1_000)).rejects.toThrow('plain')
    await expect(withTimeout(new Promise<never>(() => undefined), 20, 'read worker stats')).rejects.toThrow('read worker stats timed out after 20ms')
  })
})

describe('normalizeJobName', () => {
  it('只留代码里写死的短名字，其余归到 other', () => {
    expect(normalizeJobName('bom-import')).toBe('bom-import')
    expect(normalizeJobName('webhook_deliver.v2')).toBe('other')
    expect(normalizeJobName('')).toBe('other')
    expect(normalizeJobName(undefined)).toBe('other')
    expect(normalizeJobName('x'.repeat(49))).toBe('other')
  })
})

describe('recordWorkerJob', () => {
  it('完成与失败各记一次数，耗时累加；写不进去时吞掉错误', async () => {
    await recordWorkerJob({ queue: 'import-queue', job: 'bom-import', outcome: 'completed', durationMs: 1200.4 })
    await recordWorkerJob({ queue: 'import-queue', job: 'bom-import', outcome: 'failed', durationMs: 300 })
    await recordWorkerJob({ queue: 'import-queue', job: 'bom-import', outcome: 'completed', durationMs: -5 })
    expect(redis.hash.get(`${FIELD_PREFIX}completed`)).toBe('2')
    expect(redis.hash.get(`${FIELD_PREFIX}failed`)).toBe('1')
    // 耗时四舍五入到毫秒；负数按 0 记
    expect(redis.hash.get(`${FIELD_PREFIX}duration_ms`)).toBe('1500')
    expect(redis.exec).toHaveBeenCalledTimes(3)

    redis.exec.mockRejectedValueOnce(new Error('ECONNRESET'))
    await expect(recordWorkerJob({ queue: 'export-queue', job: 'export-bom-result', outcome: 'completed', durationMs: 10 })).resolves.toBeUndefined()
    expect(redis.hash.size).toBe(3)
  })

  it('队列名或任务名不合规时归一成 other，不会往 Redis 里写任意的字段名', async () => {
    await recordWorkerJob({ queue: 'import queue; drop', job: 'x'.repeat(60), outcome: 'completed', durationMs: 1 })
    expect([...redis.hash.keys()]).toEqual(['other|other|completed', 'other|other|duration_ms'])
  })
})

describe('measuredProcessor', () => {
    it('处理成功记一次完成，处理抛错记一次失败并把错误原样抛出；耗时按时钟差值算', async () => {
      const time = clock()
      const wrapped = measuredProcessor('import-queue', async (job: { name: string; fail?: boolean }) => {
        time.advance(1500)
        if (job.fail) throw new Error('job exploded')
        return 'result'
      }, time.now)

      await expect(wrapped({ name: 'bom-import' })).resolves.toBe('result')
      await expect(wrapped({ name: 'bom-import', fail: true })).rejects.toThrow('job exploded')
      expect(redis.hash.get(`${FIELD_PREFIX}completed`)).toBe('1')
      expect(redis.hash.get(`${FIELD_PREFIX}failed`)).toBe('1')
      // 两次各 1500 毫秒
      expect(redis.hash.get(`${FIELD_PREFIX}duration_ms`)).toBe('3000')
    })

    it('任务名不合规时归到 other；统计写不进去时任务的结果不受影响', async () => {
      const time = clock()
      const wrapped = measuredProcessor('export-queue', async () => 'done', time.now)
      redis.exec.mockRejectedValue(new Error('ECONNRESET'))
      await expect(wrapped({ name: 'x'.repeat(80) })).resolves.toBe('done')
      expect(redis.hash.size).toBe(0)
    })
  })

describe('startWorkerHeartbeat', () => {
  it('启动时立刻写一次带有效期的键，之后按周期续期；停止时删掉自己的键', async () => {
    vi.useFakeTimers()
    const stop = startWorkerHeartbeat('host:1:abc')
    const key = `${WORKER_HEARTBEAT_PREFIX}host:1:abc`
    expect(redis.store.has(key)).toBe(true)
    expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), 'EX', WORKER_HEARTBEAT_TTL_SECONDS)

    await vi.advanceTimersByTimeAsync(WORKER_HEARTBEAT_INTERVAL_MS * 2)
    expect(redis.set).toHaveBeenCalledTimes(3)
    expect(redis.store.has(key)).toBe(true)

    await stop()
    expect(redis.store.has(key)).toBe(false)
    // 停止之后不再续期
    await vi.advanceTimersByTimeAsync(WORKER_HEARTBEAT_INTERVAL_MS * 2)
    expect(redis.set).toHaveBeenCalledTimes(3)
  })

  it('Redis 不可用时心跳写不进去也不抛错；停止时的删除失败同样吞掉', async () => {
    redis.set.mockRejectedValue(new Error('connection refused'))
    redis.del.mockRejectedValue(new Error('connection refused'))
    const stop = startWorkerHeartbeat('host:2:down')
    await expect(stop()).resolves.toBeUndefined()
  })
})

describe('readWorkerStats', () => {
  it('数出有心跳的 Worker，读出累计的任务统计并按队列、任务名排序', async () => {
    redis.store.set(`${WORKER_HEARTBEAT_PREFIX}a`, '2026-12-04T00:00:00.000Z')
    redis.store.set(`${WORKER_HEARTBEAT_PREFIX}b`, '2026-12-04T00:00:10.000Z')
    redis.hash.set('export-queue|auto-sync-bom|completed', '5')
    redis.hash.set('export-queue|auto-sync-bom|duration_ms', '2500.5')
    redis.hash.set('import-queue|bom-import|failed', '2')
    redis.hash.set('import-queue|bom-import|duration_ms', '900')
    redis.hash.set('import-queue|bom-import|completed', '7')
    // 不认识的度量与格式不对的字段一律跳过
    redis.hash.set('import-queue|bom-import|retried', '3')
    redis.hash.set('garbage', '1')

    const stats = await readWorkerStats()
    expect(redis.scan).toHaveBeenCalledWith('0', 'MATCH', `${WORKER_HEARTBEAT_PREFIX}*`, 'COUNT', 200)
    expect(redis.hgetall).toHaveBeenCalledWith(WORKER_JOBS_HASH)
    expect(stats).toEqual({
      workersAlive: 2,
      jobs: [
        { queue: 'export-queue', job: 'auto-sync-bom', completed: 5, failed: 0, durationMs: 2500.5 },
        { queue: 'import-queue', job: 'bom-import', completed: 7, failed: 2, durationMs: 900 },
      ],
    })
  })

  it('一个 Worker、没有任何统计时给出 0 个任务而不是报错', async () => {
    expect(await readWorkerStats()).toEqual({ workersAlive: 0, jobs: [] })
  })

  it('Redis 卡住时按超时失败，由采集器标成不可用', async () => {
    redis.scan.mockImplementation(() => new Promise(() => undefined))
    await expect(readWorkerStats(20)).rejects.toThrow('read worker stats timed out after 20ms')
  })
})
