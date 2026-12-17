// @vitest-environment node
import IORedis from 'ioredis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LOGIN_TURN_TTL_MS, withLoginTurn } from './loginTurn'

// withLoginTurn 自己的行为：同一个账号排成一队、不同账号不互相拖累、出问题时照常放行、Redis 那把锁的来去。
// 它在登录链路上的效果（几次登录同时到达、每个会话都被认可）在 tests/int/concurrentLogins.int.spec.ts

const marker = `turns-${process.pid}-${Date.now()}`
const user = (name: string) => `${marker}-${name}`
const lockKey = (name: string) => `autobom:login-turn:${user(name)}`

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// 最多等 5 秒，直到给定的条件成立
const waitFor = async (probe: () => Promise<boolean>, what: string) => {
  for (let index = 0; index < 200; index += 1) {
    if (await probe()) return
    await tick(25)
  }
  throw new Error(`5 秒内没有等到：${what}`)
}

// 一次由用例决定何时结束（或失败）的登录
const heldLogin = () => {
  let finish = () => undefined as void
  let fail = (_error: Error) => undefined as void
  const work = new Promise<void>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  return { work, finish: () => finish(), fail: (error: Error) => fail(error) }
}

describe('withLoginTurn：同一个账号的登录排成一队（进程内）', () => {
  it('后一个等前一个做完才开始', async () => {
    const order: string[] = []
    const first = heldLogin()
    const runningFirst = withLoginTurn(user('serial'), async () => {
      order.push('第一个开始')
      await first.work
      order.push('第一个结束')
    })
    await tick()
    const runningSecond = withLoginTurn(user('serial'), async () => {
      order.push('第二个开始')
      order.push('第二个结束')
    })
    await tick(80)
    expect(order).toEqual(['第一个开始'])
    first.finish()
    await Promise.all([runningFirst, runningSecond])
    expect(order).toEqual(['第一个开始', '第一个结束', '第二个开始', '第二个结束'])
  })

  it('不同账号互不等待', async () => {
    const first = heldLogin()
    const runningFirst = withLoginTurn(user('a'), () => first.work)
    await tick()
    await expect(withLoginTurn(user('b'), async () => 'b 做完了')).resolves.toBe('b 做完了')
    first.finish()
    await runningFirst
  })

  it('前一个中途失败：后一个照常开始，错误原样交给调用方', async () => {
    const order: string[] = []
    const first = heldLogin()
    const runningFirst = withLoginTurn(user('failing'), () => first.work)
    await tick()
    const runningSecond = withLoginTurn(user('failing'), async () => {
      order.push('第二个')
    })
    await tick(80)
    expect(order).toEqual([])
    first.fail(new Error('第一次登录失败'))
    await expect(runningFirst).rejects.toThrow('第一次登录失败')
    await runningSecond
    expect(order).toEqual(['第二个'])
  })

  it('前一个迟迟不结束：等满给定的时限就照常开始', async () => {
    const first = heldLogin()
    const runningFirst = withLoginTurn(user('stuck'), () => first.work)
    await tick()
    const startedAt = Date.now()
    await expect(withLoginTurn(user('stuck'), async () => '不等了', { localWaitMs: 300 })).resolves.toBe('不等了')
    const waited = Date.now() - startedAt
    expect(waited).toBeGreaterThanOrEqual(250)
    expect(waited).toBeLessThan(5000)
    first.finish()
    await runningFirst
  })

  it('做完之后队里不留东西：下一次不用等', async () => {
    await withLoginTurn(user('clean'), async () => undefined)
    const startedAt = Date.now()
    await withLoginTurn(user('clean'), async () => undefined)
    expect(Date.now() - startedAt).toBeLessThan(2000)
  })
})

// 这几条要真的连上 Redis。测试进程里默认不连（见 loginTurn.ts 的 redisEnabled），这里把它打开，对着 Redis 走一遍跨进程的那把锁。
// 快速套件里（CI 的 quality 作业、本机全量模拟的第一阶段）REDIS_URL 是一个连不上的占位地址，所以不能只看配没配：
// 收集用例时先试连一次（最多等一秒），连不上就整组跳过——第一次全量模拟就在这里挂了五条（2026-12-08）
const redisReachable = async (): Promise<boolean> => {
  if (!process.env.REDIS_URL) return false
  const probe = new IORedis(process.env.REDIS_URL, {
    connectTimeout: 1000,
    enableOfflineQueue: false,
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    // 连不上不重试：要么很快回，要么很快失败
    retryStrategy: () => null,
  })
  probe.on('error', () => undefined)
  try {
    await probe.connect()
    return (await probe.ping()) === 'PONG'
  } catch {
    return false
  } finally {
    probe.disconnect()
  }
}
const redisIsReachable = await redisReachable()

describe.skipIf(!redisIsReachable)('withLoginTurn：配了 Redis 时的一把带过期时间的锁', () => {
  let other: IORedis
  const keys: string[] = []

  beforeEach(() => {
    vi.stubEnv('VITEST', 'false')
    // 连不上时很快失败，不在后台一直重试
    other = new IORedis(process.env.REDIS_URL as string, { connectTimeout: 1000, maxRetriesPerRequest: 1, retryStrategy: (times) => (times > 2 ? null : 50) })
    other.on('error', () => undefined)
  })

  afterEach(async () => {
    for (const key of keys) await other.del(key).catch(() => undefined)
    other.disconnect()
    vi.unstubAllEnvs()
  })

  it('登录进行中锁在，做完就删', async () => {
    const key = lockKey('held')
    keys.push(key)
    const first = heldLogin()
    const running = withLoginTurn(user('held'), () => first.work)
    await waitFor(async () => (await other.exists(key)) === 1, '登录进行中的锁')
    const ttl = await other.pttl(key)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(LOGIN_TURN_TTL_MS)
    first.finish()
    await running
    expect(await other.exists(key)).toBe(0)
  })

  it('别的实例正拿着锁：等它放开再开始', async () => {
    const key = lockKey('wait')
    keys.push(key)
    expect(await other.set(key, '另一个实例', 'PX', 60_000, 'NX')).toBe('OK')
    let started = false
    const running = withLoginTurn(user('wait'), async () => {
      started = true
    })
    await tick(600)
    expect(started).toBe(false)
    await other.del(key)
    await running
    expect(started).toBe(true)
    expect(await other.exists(key)).toBe(0)
  })

  it('等不到就照常开始，也不动别人拿着的锁', async () => {
    const key = lockKey('timeout')
    keys.push(key)
    await other.set(key, '另一个实例', 'PX', 60_000)
    const startedAt = Date.now()
    await expect(withLoginTurn(user('timeout'), async () => '不等了', { turnWaitMs: 500 })).resolves.toBe('不等了')
    const waited = Date.now() - startedAt
    expect(waited).toBeGreaterThanOrEqual(450)
    expect(waited).toBeLessThan(5000)
    expect(await other.get(key)).toBe('另一个实例')
  })

  it('只删自己那一把：锁过期后被别的实例拿走了，做完时不删别人的', async () => {
    const key = lockKey('taken-over')
    keys.push(key)
    const first = heldLogin()
    const running = withLoginTurn(user('taken-over'), () => first.work)
    await waitFor(async () => (await other.exists(key)) === 1, '第一次登录拿到的锁')
    // 过了过期时间、锁被别的实例拿走了：这里直接换掉
    await other.set(key, '另一个实例', 'PX', 60_000)
    first.finish()
    await running
    expect(await other.get(key)).toBe('另一个实例')
  })
})

// 这一条不需要能连上的 Redis：哪一套里都跑
describe('withLoginTurn：Redis 连不上时照常开始', () => {
  it('等不到连接就绪就照常开始', async () => {
    // 换一个没人监听的地址。共用的连接是按第一次的地址建的，所以要换一套模块重新加载
    vi.resetModules()
    vi.stubEnv('VITEST', 'false')
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1')
    const fresh = await import('./loginTurn')
    const { getRedisConnection } = await import('@/lib/queue/queues')
    try {
      const startedAt = Date.now()
      await expect(fresh.withLoginTurn(user('down'), async () => 'Redis 不可用也照常')).resolves.toBe('Redis 不可用也照常')
      expect(Date.now() - startedAt).toBeLessThan(5000)
    } finally {
      getRedisConnection().disconnect()
      vi.unstubAllEnvs()
    }
  })
})
