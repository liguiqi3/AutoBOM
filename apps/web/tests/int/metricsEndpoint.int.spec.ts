// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as metricsRoute } from '@/app/api/metrics/route'
import { deniedMessage } from '@/lib/access/policy'
import { readAppVersion } from '@/lib/diagnostics'
import { getDbPool } from '@/lib/db/pool'
import { HTTP_METRICS, httpRegistry } from '@/lib/metrics/registry'
import { loadQueueMonitor } from '@/lib/queue/monitor'
import config from '@/payload.config'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 监控指标端点（v0.40.0）：鉴权矩阵、输出契约，以及「单个采集器失败不拖垮整次抓取」。
// 自建 admin / engineer / plain 三个账号，收尾按 ID 删（会话表对账号是级联删除）。
// 队列监控入口换成可以逐次控制的替身：默认照常走真实的 Redis，个别用例里让它失败或卡住

vi.mock('@/lib/queue/monitor', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/queue/monitor')>()
  return { ...original, loadQueueMonitor: vi.fn(original.loadQueueMonitor) }
})

// 替身最初的实现就是真实的队列监控：每个用例结束后恢复成它
const realLoadQueueMonitor = vi.mocked(loadQueueMonitor).getMockImplementation()!

const PASSWORD = 'Metrics@123456'
const TOKEN = 'ci-only-metrics-token-3f9a1c7e5b2d4f68'
const PROMETHEUS_TYPE = 'text/plain; version=0.0.4; charset=utf-8'

type Session = { cookie: string }

const call = (headers: Record<string, string>, query = '') =>
  metricsRoute(new Request(`http://localhost:3000/api/metrics${query}`, { headers: { 'sec-fetch-site': 'same-origin', ...headers } }))

describe('监控指标端点 GET /api/metrics', () => {
  let payload: Payload
  const marker = `metrics-${Date.now().toString(36)}`
  const userIds: string[] = []
  let admin: Session
  let engineer: Session
  let plain: Session

  const signIn = async (slug: string, roleCode: 'admin' | 'engineer' | 'user'): Promise<Session> => {
    const email = `${marker}-${slug}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `${marker}-${slug}`, password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    const { token } = await appLogin(payload, { email, password: PASSWORD })
    return { cookie: `payload-token=${token}` }
  }

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    admin = await signIn('admin', 'admin')
    engineer = await signIn('engineer', 'engineer')
    plain = await signIn('plain', 'user')
  })

  afterAll(async () => {
    // 只删本用例造的记录：ID 都是从创建结果里原样记下来的
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.mocked(loadQueueMonitor).mockReset().mockImplementation(realLoadQueueMonitor)
  })

  it('鉴权矩阵：没凭据 401；令牌路径没启用时带令牌也是 401；普通用户 403；管理员与物料工程师 200', async () => {
    vi.stubEnv('METRICS_TOKEN', '')
    const anonymous = await call({})
    expect(anonymous.status).toBe(401)
    expect(((await anonymous.json()) as { message: string }).message).toContain('登录')

    expect((await call({ authorization: `Bearer ${TOKEN}` })).status).toBe(401)

    const forbidden = await call({ cookie: plain.cookie })
    expect(forbidden.status).toBe(403)
    expect(((await forbidden.json()) as { message: string }).message).toBe(deniedMessage('admin.access'))

    for (const session of [admin, engineer]) {
      const response = await call({ cookie: session.cookie })
      expect(response.status).toBe(200)
      await response.text()
    }
  })

  it('默认输出 Prometheus 文本格式：响应头、本进程记到的 HTTP 请求、版本号，六个采集器全部可用', async () => {
    httpRegistry.inc(HTTP_METRICS.requests, { method: 'GET', route: '/api/metrics-probe', status: 200 })
    const response = await call({ cookie: admin.cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(PROMETHEUS_TYPE)
    expect(response.headers.get('cache-control')).toBe('no-store')

    const text = await response.text()
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('# TYPE autobom_http_requests_total counter')
    expect(text).toContain(`autobom_build_info{version="${readAppVersion()}"} 1`)
    expect(text).toContain('autobom_http_requests_total{method="GET",route="/api/metrics-probe",status="200"} 1')
    for (const collector of ['process', 'http', 'database', 'queues', 'worker', 'integrations']) {
      expect(text).toContain(`autobom_metrics_collector_ok{collector="${collector}"} 1`)
    }
    expect(text).toMatch(/^autobom_workers_alive \d+$/m)
    expect(text).toMatch(/^autobom_queue_jobs\{queue="import-queue",state="waiting"\} \d+$/m)
    expect(text).toMatch(/^autobom_api_keys\{state="active"\} \d+$/m)
    // 每一行要么是注释，要么是「指标名{标签} 数值」
    for (const line of text.trimEnd().split('\n')) {
      expect(line).toMatch(/^(# (HELP|TYPE) \S+ .*|[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? \S+)$/)
    }
  })

  it('?format=json 输出带标签的样本列表，采集器全部可用时 errors 为空', async () => {
    // 这里的请求不经过 HTTP 服务器（直接调路由），直方图要有样本得自己记一笔
    httpRegistry.observe(HTTP_METRICS.duration, { method: 'GET', route: '/api/metrics-probe' }, 0.01)
    const response = await call({ cookie: engineer.cookie }, '?format=json')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as { success: boolean; generatedAt: string; samples: Array<{ name: string; labels?: Record<string, string>; value: number }>; errors: unknown[] }
    expect(body.success).toBe(true)
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false)
    expect(body.errors).toEqual([])
    const names = new Set(body.samples.map((sample) => sample.name))
    for (const name of [
      HTTP_METRICS.requests,
      `${HTTP_METRICS.duration}_bucket`,
      'autobom_build_info',
      'autobom_process_heap_used_bytes',
      'autobom_event_loop_lag_p99_seconds',
      'autobom_db_pool_connections',
      'autobom_queue_jobs',
      'autobom_outbox_jobs',
      'autobom_bom_locks_active',
      'autobom_workers_alive',
      'autobom_webhook_deliveries_24h',
    ]) {
      expect(names.has(name), name).toBe(true)
    }
    expect(body.samples.find((sample) => sample.name === 'autobom_build_info')?.labels?.version).toBe(readAppVersion())
  })

  it('抓取令牌：配置后正确的令牌不需要会话；错的令牌 401；不足 16 位的配置等于没配', async () => {
    vi.stubEnv('METRICS_TOKEN', TOKEN)
    const ok = await call({ authorization: `Bearer ${TOKEN}` })
    expect(ok.status).toBe(200)
    expect(await ok.text()).toContain('# TYPE autobom_build_info gauge')

    expect((await call({ authorization: 'Bearer not-the-configured-token-0000' })).status).toBe(401)
    // 不是 Bearer 形式的授权头不会走到令牌路径
    expect((await call({ authorization: `JWT ${TOKEN}` })).status).toBe(401)

    vi.stubEnv('METRICS_TOKEN', 'short-token')
    expect((await call({ authorization: 'Bearer short-token' })).status).toBe(401)

    // 令牌不对但会话有效：按会话的权限走
    vi.stubEnv('METRICS_TOKEN', TOKEN)
    expect((await call({ authorization: 'Bearer wrong-token-000000000000', cookie: plain.cookie })).status).toBe(403)
    expect((await call({ authorization: 'Bearer wrong-token-000000000000', cookie: engineer.cookie })).status).toBe(200)
  })

  it('某个采集器失败不影响这次抓取：仍是 200，只把它标成不可用，JSON 里带着原因', async () => {
    vi.mocked(loadQueueMonitor).mockResolvedValue({
      available: false,
      error: 'redis is down for this probe',
      activeBomLocks: 0,
      outbox: { pending: 0, failed: 0, dispatchedLast24h: 0 },
      queues: [],
    })
    const text = await (await call({ cookie: admin.cookie })).text()
    expect(text).toContain('autobom_metrics_collector_ok{collector="queues"} 0')
    expect(text).toContain('autobom_metrics_collector_ok{collector="process"} 1')
    expect(text).toContain('autobom_metrics_collector_ok{collector="worker"} 1')
    expect(text).not.toContain('autobom_queue_jobs{')

    const body = (await (await call({ cookie: admin.cookie }, '?format=json')).json()) as { errors: Array<{ collector: string; error: string }> }
    expect(body.errors).toEqual([{ collector: 'queues', error: 'redis is down for this probe' }])
  })

  it('某个采集器卡住不返回时按超时结束：抓取方拿到 200，不会一直等着', async () => {
    vi.mocked(loadQueueMonitor).mockImplementationOnce(() => new Promise(() => undefined))
    const startedAt = Date.now()
    const response = await call({ cookie: admin.cookie }, '?format=json')
    const elapsed = Date.now() - startedAt
    expect(response.status).toBe(200)
    expect(elapsed).toBeGreaterThanOrEqual(2_500)
    expect(elapsed).toBeLessThan(10_000)
    const body = (await response.json()) as { errors: Array<{ collector: string; error: string }> }
    expect(body.errors).toEqual([{ collector: 'queues', error: expect.stringContaining('timed out') }])
  }, 20_000)
})
