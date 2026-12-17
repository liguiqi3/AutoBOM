import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runHealthChecks } from '@/lib/health/checks'

import { GET } from './route'

const database = vi.hoisted(() => ({
  connect: vi.fn<() => Promise<void>>(),
  query: vi.fn<() => Promise<unknown>>(),
  end: vi.fn<() => Promise<void>>(),
}))
const redis = vi.hoisted(() => ({
  connect: vi.fn<() => Promise<void>>(),
  ping: vi.fn<() => Promise<string>>(),
  disconnect: vi.fn(),
  // 真的 ioredis 把真正的报错（拒连、名字解析不出来）发在 error 事件里，connect() 自己只回「Connection is closed.」
  errorHandlers: [] as Array<(error: unknown) => void>,
}))

vi.mock('pg', () => ({
  Client: class {
    connect() { return database.connect() }
    query() { return database.query() }
    end() { return database.end() }
  },
}))
vi.mock('ioredis', () => ({
  default: class {
    on(event: string, handler: (error: unknown) => void) {
      if (event === 'error') redis.errorHandlers.push(handler)
      return this
    }
    connect() { return redis.connect() }
    ping() { return redis.ping() }
    disconnect() { redis.disconnect() }
  },
}))

const originalS3Endpoint = process.env.S3_ENDPOINT
const originalDatabaseUrl = process.env.DATABASE_URL

beforeEach(() => {
  delete process.env.S3_ENDPOINT
  process.env.DATABASE_URL = 'postgres://test:test@localhost:5433/test'
  database.connect.mockReset().mockResolvedValue(undefined)
  database.query.mockReset().mockResolvedValue({ rows: [{ '?column?': 1 }] })
  database.end.mockReset().mockResolvedValue(undefined)
  redis.connect.mockReset().mockResolvedValue(undefined)
  redis.ping.mockReset().mockResolvedValue('PONG')
  redis.disconnect.mockReset()
  redis.errorHandlers.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  if (originalS3Endpoint === undefined) delete process.env.S3_ENDPOINT
  else process.env.S3_ENDPOINT = originalS3Endpoint
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = originalDatabaseUrl
})

describe('GET /api/health', () => {
  // 路由为了走统一错误出口接了请求对象（清单第 145 节）；这里不关心它
  const request = () => new Request('http://localhost/api/health')

  it('returns 200 when the database and Redis respond', async () => {
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect((await response.json()).status).toBe('ok')
    expect(redis.disconnect).toHaveBeenCalledOnce()
  })

  it('returns 503 promptly and closes the probe connection when Redis is down', async () => {
    redis.connect.mockRejectedValue(new Error('ECONNREFUSED'))

    const response = await GET(request())
    const body = await response.json()
    expect(response.status).toBe(503)
    // 不回驱动的原始报错（清单第 146 节）：每一项只有通没通与原因归类
    expect(body.checks.redis).toEqual({ ok: false, reason: 'unreachable' })
    expect(redis.disconnect).toHaveBeenCalledOnce()
  })

  it('does not return the driver message (it can contain an internal address and an account), only a reason', async () => {
    database.connect.mockRejectedValue(Object.assign(new Error('password authentication failed for user "autobom"'), { code: '28P01' }))

    const response = await GET(request())
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body.checks.database).toEqual({ ok: false, reason: 'auth' })
    expect(JSON.stringify(body)).not.toContain('autobom')
    expect(database.end).toHaveBeenCalledOnce()
  })

  it('bounds a stalled database check and reports degradation', async () => {
    database.connect.mockImplementation(() => new Promise(() => undefined))
    vi.useFakeTimers()

    const pendingResponse = GET(request())
    await vi.advanceTimersByTimeAsync(2_000)
    const response = await pendingResponse
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body.checks.database).toEqual({ ok: false, reason: 'timeout' })
  })

  it('reports a missing DATABASE_URL as misconfigured', async () => {
    delete process.env.DATABASE_URL

    const response = await GET(request())
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body.checks.database).toEqual({ ok: false, reason: 'misconfigured' })
    expect(JSON.stringify(body)).not.toContain('未配置')
  })

  // 后台总览与诊断导出用的是 runHealthChecks 自己的那一份：那里照旧带驱动的原始报错
  it('keeps the driver message in the report itself (the admin overview shows it)', async () => {
    redis.connect.mockRejectedValue(new Error('ECONNREFUSED'))

    const report = await runHealthChecks()
    expect(report.checks.redis).toEqual({ ok: false, reason: 'unreachable', message: 'ECONNREFUSED' })
    expect(report.ok).toBe(false)
  })

  // 实测：ioredis 的 connect() 只回「Connection is closed.」，真正的报错在 error 事件里（清单第 146 节）
  it('takes the Redis error from the error event, not the generic "Connection is closed."', async () => {
    let real: unknown = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6399'), { code: 'ECONNREFUSED' })
    redis.connect.mockImplementation(() => {
      for (const handler of redis.errorHandlers) handler(real)
      return Promise.reject(new Error('Connection is closed.'))
    })

    const response = await GET(request())
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body.checks.redis).toEqual({ ok: false, reason: 'unreachable' })
    const report = await runHealthChecks()
    expect(report.checks.redis).toEqual({ ok: false, reason: 'unreachable', message: 'connect ECONNREFUSED 127.0.0.1:6399' })

    real = Object.assign(new Error('getaddrinfo ENOTFOUND no-such-host.invalid'), { code: 'ENOTFOUND' })
    const dns = await runHealthChecks()
    expect(dns.checks.redis).toEqual({ ok: false, reason: 'dns', message: 'getaddrinfo ENOTFOUND no-such-host.invalid' })
  })
})
