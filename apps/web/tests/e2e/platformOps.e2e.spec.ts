import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
const QUEUE_NAMES = ['export-queue', 'import-queue', 'maintenance-queue', 'matching-queue', 'notification-queue', 'quotation-queue']

// 阶段 6 第一轮（N6-02 / N6-03）：后台运维台、队列监控与诊断接口的权限、系统设置在页面上的默认表现。
// 自建 admin / engineer / user 三个独立账号，在空库（仅执行 migrate + seed:e2e）下完全自给自足，收尾按 ID 清理。
// 会改掉整站共用设置的三种状态（维护公告、关闭自助注册、关闭自动沿用）不走端到端——用例并行跑，
// 改一份全局设置会波及别的用例；它们由集成用例（platformOps.int.spec.ts）与走查脚本覆盖。
test.describe('阶段 6：运维台、队列监控接口与系统设置', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const emailOf = (tag: string) => `e2e-ops-${marker}-${tag}@autobom.test`
  const createdUserIds: string[] = []

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const makeUser = async (tag: string, roleCode: 'admin' | 'engineer' | 'user') => {
      const email = emailOf(tag)
      const doc = await payload.create({
        collection: 'users',
        data: {
          email,
          username: email.split('@')[0],
          password: PASSWORD,
          role: await roleId(payload, roleCode),
          status: 'active',
          _verified: true,
        },
        overrideAccess: true,
      })
      createdUserIds.push(String(doc.id))
    }
    await makeUser('admin', 'admin')
    await makeUser('engineer', 'engineer')
    await makeUser('plain', 'user')
  })

  test.afterAll(async () => {
    if (createdUserIds.length === 0) return
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      createdUserIds,
      createdUserIds,
    ])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
  })

  // 走登录页同一条接口，带上可信来源（脚本里的请求不会自带）
  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  // 接口返回的 JSON 只取用例要断言的几项
  type Json = Record<string, unknown>
  const call = async (request: APIRequestContext, method: 'GET' | 'POST', path: string, data?: unknown) => {
    const response = await request.fetch(`${serverURL}${path}`, { method, data })
    return { status: response.status(), body: (await response.json().catch(() => ({}))) as Json }
  }
  const pick = (value: unknown, path: Array<string | number>): unknown =>
    path.reduce<unknown>((node, key) => (node as Record<string | number, unknown> | undefined)?.[key], value)

  test('系统管理员：/admin/ops 展示诊断、队列、存储与环境，设置入口指向系统设置', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/ops`)
    await expect(page.getByTestId('admin-ops-view')).toBeVisible()
    // 后台界面语言跟着浏览器的 payload-lng（这里没设，默认英文）：两种文字都认
    await expect(page.getByTestId('admin-ops-view').locator('h1')).toHaveText(/平台运维与诊断|Platform ops & diagnostics/)

    await expect(page.getByTestId('ops-diag-kpis')).toContainText(/v\d+\.\d+\.\d+/)
    await expect(page.getByTestId('ops-diag-kpis')).toContainText(/\d+ \(#\d+\)/)
    await expect(page.getByTestId('ops-diag-kpis')).toContainText('OK')

    // 容量与多实例（清单第 209 节）：连接数、每进程连接池、可容纳进程数、会话与多实例就绪项
    const capacity = page.getByTestId('ops-capacity-section')
    await expect(capacity).toBeVisible()
    await expect(page.getByTestId('ops-cap-connections')).toContainText(/\d+ \/ \d+/)
    await expect(page.getByTestId('ops-cap-instances')).toContainText(/\d+/)
    await expect(page.getByTestId('ops-cap-sessions')).toContainText(/\d+ \/ \d+/)
    await expect(page.getByTestId('ops-capacity-rows')).toContainText('PAYLOAD_DB_POOL_MAX / APP_DB_POOL_MAX')
    await expect(page.getByTestId('ops-cap-readiness')).toContainText(/PAYLOAD_SERVER_URL|REDIS_URL/)
    // 容量与会话趋势（v2.39.0）：最近 14 天的快照（空库上还没采到快照时显示空提示），告警级别与阈值提示都在
    const trend = page.getByTestId('ops-capacity-trend-section')
    await expect(trend).toBeVisible()
    await expect(page.getByTestId('ops-cap-trend-summary')).toContainText(/\d+%/)
    await expect(page.getByTestId('ops-cap-trend-level')).toContainText(/Normal|正常|Warning|警告|Critical|严重/)
    await expect(page.getByTestId('ops-cap-trend-export')).toHaveAttribute('href', '/api/admin/diagnostics/capacity-trend')
    await expect(page.getByTestId('ops-cap-trend-rows').or(page.getByTestId('ops-cap-trend-empty'))).toBeVisible()

    const queues = page.getByTestId('ops-queues-section')
    await expect(queues).toBeVisible()
    // 队列区里有两张表（上方 5 条队列概览 + 下方最近失败的任务），这里只数第一张表
    await expect(queues.locator('table').first().locator('tbody tr')).toHaveCount(QUEUE_NAMES.length)
    for (const name of QUEUE_NAMES) await expect(queues).toContainText(name)

    // 监控指标端点（v0.40.0）：地址与鉴权方式；配了抓取令牌时给出一份 Prometheus 抓取配置
    const metrics = page.getByTestId('ops-metrics-endpoint')
    await expect(metrics).toContainText('GET /api/metrics')
    if (process.env.METRICS_TOKEN) {
      await expect(metrics).toContainText(/Scrape token is enabled|抓取令牌已启用/)
      await expect(page.getByTestId('ops-metrics-scrape-config')).toContainText('metrics_path: /api/metrics')
    } else {
      await expect(metrics).toContainText(/METRICS_TOKEN is not set|未配置 METRICS_TOKEN/)
      await expect(page.getByTestId('ops-metrics-scrape-config')).toHaveCount(0)
    }

    await expect(page.getByTestId('ops-storage-section')).toBeVisible()
    await expect(page.getByTestId('ops-env-section')).toContainText(/PostgreSQL/)
    await expect(page.getByTestId('ops-env-section')).not.toContainText('unknown')
    await expect(page.getByTestId('ops-env-section')).toContainText('im=')
    await expect(page.getByTestId('ops-settings-link')).toHaveAttribute('href', '/admin/globals/system-settings')

    // 后台总览有到运维台的入口
    await page.goto(`${serverURL}/admin`)
    await expect(page.locator('a[href="/admin/ops"]').first()).toBeVisible()

    // 系统设置在后台可改，表单上是默认值
    await page.goto(`${serverURL}/admin/globals/system-settings`)
    await expect(page.locator('#field-siteName')).toHaveValue('AutoBOM')
    await expect(page.locator('#field-defaultReviewSlaHours')).toHaveValue('0')
    await expect(page.locator('#field-notificationRetentionDays')).toHaveValue('90')
    await context.close()
  })

  test('物料工程师能看运维台但没有系统设置入口；普通用户看不到运维台的内容', async ({ browser }) => {
    const engineer = await session(browser, emailOf('engineer'))
    const page = await engineer.newPage()
    await page.goto(`${serverURL}/admin/ops`)
    await expect(page.getByTestId('admin-ops-view')).toBeVisible()
    await expect(page.getByTestId('ops-queues-section')).toBeVisible()
    await expect(page.getByTestId('ops-settings-link')).toHaveCount(0)
    await engineer.close()

    // 普通用户登录着打开后台的任何地址都被门禁拦下（视图根本不渲染）
    const plain = await session(browser, emailOf('plain'))
    const plainPage = await plain.newPage()
    await plainPage.goto(`${serverURL}/admin/ops`)
    await expect(plainPage.getByText(/没有进入后台的权限|No access to the admin panel/)).toBeVisible()
    await expect(plainPage.getByTestId('ops-diag-kpis')).toHaveCount(0)
    await expect(plainPage.getByTestId('ops-queues-section')).toHaveCount(0)
    await plain.close()
  })

  test('队列与诊断接口按权限点把关：未登录 401、普通用户 403、参数不对 422、任务不存在 404', async ({ browser }) => {
    const admin = await session(browser, emailOf('admin'))
    const monitor = await call(admin.request, 'GET', '/api/admin/queues')
    expect(monitor.status).toBe(200)
    expect(monitor.body.success).toBe(true)
    expect(pick(monitor.body, ['monitor', 'available'])).toBe(true)
    expect(pick(monitor.body, ['monitor', 'queues', 0, 'name'])).toEqual(expect.any(String))
    const queueNames = ((pick(monitor.body, ['monitor', 'queues']) as unknown[]) as Array<{ name: string }>).map((queue) => queue.name)
    expect(queueNames.sort()).toEqual([...QUEUE_NAMES].sort())

    const diagnostics = await call(admin.request, 'GET', '/api/admin/diagnostics')
    expect(diagnostics.status).toBe(200)
    expect(String(pick(diagnostics.body, ['diagnostics', 'appVersion']))).toMatch(/^\d+\.\d+\.\d+/)
    expect(String(pick(diagnostics.body, ['diagnostics', 'postgresVersion']))).toMatch(/^\d+/)
    expect(Number(pick(diagnostics.body, ['diagnostics', 'migrationsCount']))).toBeGreaterThanOrEqual(28)
    expect(pick(diagnostics.body, ['diagnostics', 'health', 'checks', 'database', 'ok'])).toBe(true)
    expect(pick(diagnostics.body, ['diagnostics', 'messaging', 'channels', 'im'])).toBeDefined()
    expect(Number(pick(diagnostics.body, ['diagnostics', 'capacity', 'database', 'maxConnections']))).toBeGreaterThanOrEqual(50)
    expect(Number(pick(diagnostics.body, ['diagnostics', 'capacity', 'database', 'estimatedInstances']))).toBeGreaterThanOrEqual(1)
    expect(pick(diagnostics.body, ['diagnostics', 'capacity', 'env', 'payloadServerUrlConfigured'])).toEqual(expect.any(Boolean))
    expect(pick(diagnostics.body, ['diagnostics', 'capacityTrend', 'alertSettings', 'warnPct'])).toEqual(expect.any(Number))
    expect(Array.isArray(pick(diagnostics.body, ['diagnostics', 'capacityTrend', 'points']))).toBe(true)

    // 操作：未知的队列 422、缺少任务 ID 422、任务不存在 404、不认识的动作 422
    expect((await call(admin.request, 'POST', '/api/admin/queues', { queue: 'not-a-queue', jobId: 'x', action: 'retry' })).status).toBe(422)
    expect((await call(admin.request, 'POST', '/api/admin/queues', { queue: 'import-queue', jobId: '', action: 'retry' })).status).toBe(422)
    expect((await call(admin.request, 'POST', '/api/admin/queues', { queue: 'import-queue', jobId: 'ops-not-exist', action: 'retry' })).status).toBe(404)
    expect((await call(admin.request, 'POST', '/api/admin/queues', { queue: 'import-queue', jobId: 'x', action: 'destroy' })).status).toBe(422)

    // 普通用户：403；未登录：401
    const plain = await session(browser, emailOf('plain'))
    expect((await call(plain.request, 'GET', '/api/admin/queues')).status).toBe(403)
    expect((await call(plain.request, 'GET', '/api/admin/diagnostics')).status).toBe(403)
    expect((await call(plain.request, 'POST', '/api/admin/queues', { queue: 'import-queue', jobId: 'x', action: 'remove' })).status).toBe(403)
    await plain.close()

    const anonymous = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await call(anonymous.request, 'GET', '/api/admin/queues')).status).toBe(401)
    expect((await call(anonymous.request, 'GET', '/api/admin/diagnostics')).status).toBe(401)
    expect((await call(anonymous.request, 'POST', '/api/admin/queues', { queue: 'import-queue', jobId: 'x', action: 'retry' })).status).toBe(401)
    await anonymous.close()
    await admin.close()
  })

  test('指标端点（v0.40.0）：登录后能抓到 Prometheus 文本，HTTP 请求与 Worker 心跳真的被采到；JSON 与抓取令牌', async ({ browser }) => {
    const admin = await session(browser, emailOf('admin'))
    // 先打一次健康检查：下面的断言要能在指标里看到它（采集在 HTTP 服务器层，不经过路由代码）
    expect((await admin.request.get(`${serverURL}/api/health`)).status()).toBe(200)

    const response = await admin.request.get(`${serverURL}/api/metrics`)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8')
    expect(response.headers()['cache-control']).toBe('no-store')
    const text = await response.text()
    expect(text).toContain('# TYPE autobom_http_requests_total counter')
    expect(text).toMatch(/^autobom_http_requests_total\{method="GET",route="\/api\/health",status="200"\} [1-9]\d*$/m)
    expect(text).toMatch(/^autobom_http_request_duration_seconds_bucket\{le="\+Inf",method="GET",route="\/api\/health"\} [1-9]\d*$/m)
    expect(text).toMatch(/^autobom_http_requests_in_flight \d+$/m)
    // 应用与 Worker 是两个进程：Worker 的心跳经 Redis 汇总到指标端点
    expect(text).toMatch(/^autobom_workers_alive [1-9]\d*$/m)
    for (const collector of ['process', 'http', 'database', 'queues', 'worker', 'integrations']) {
      expect(text).toContain(`autobom_metrics_collector_ok{collector="${collector}"} 1`)
    }
    expect(text).toContain('autobom_queue_jobs{queue="import-queue",state="waiting"}')
    expect(text).toMatch(/^autobom_process_uptime_seconds \d+$/m)

    // JSON 形式
    const json = await admin.request.get(`${serverURL}/api/metrics?format=json`)
    expect(json.status()).toBe(200)
    const body = (await json.json()) as { success: boolean; errors: unknown[]; samples: Array<{ name: string; value: number }> }
    expect(body.success).toBe(true)
    expect(body.errors).toEqual([])
    expect(body.samples.some((sample) => sample.name === 'autobom_workers_alive' && sample.value >= 1)).toBe(true)

    // 权限与令牌：普通用户 403；没凭据 401；抓取令牌配置了才走得通
    const plain = await session(browser, emailOf('plain'))
    expect((await plain.request.get(`${serverURL}/api/metrics`)).status()).toBe(403)
    await plain.close()
    const anonymous = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await anonymous.request.get(`${serverURL}/api/metrics`)).status()).toBe(401)
    const token = process.env.METRICS_TOKEN
    test.skip(!token, '运行端到端的环境没有设置 METRICS_TOKEN：抓取令牌这条路只在流水线与本机模拟里验证')
    const scrape = await anonymous.request.get(`${serverURL}/api/metrics`, { headers: { authorization: `Bearer ${token}` } })
    expect(scrape.status()).toBe(200)
    expect(await scrape.text()).toContain('# TYPE autobom_workers_alive gauge')
    const wrong = await anonymous.request.get(`${serverURL}/api/metrics`, { headers: { authorization: 'Bearer not-the-configured-token-0000' } })
    expect(wrong.status()).toBe(401)
    await anonymous.close()
    await admin.close()
  })

  test('系统设置的默认表现：没有维护公告、站点名称是 AutoBOM；通知渠道状态栏不提示关闭', async ({ browser }) => {
    const admin = await session(browser, emailOf('admin'))
    const page = await admin.newPage()
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.brand-name').first()).toHaveText('AutoBOM')
    await expect(page.getByTestId('maintenance-notice')).toHaveCount(0)

    // 通知渠道状态接口带着「系统设置是否启用 IM 推送」，状态栏在启用时不提示
    const channels = await call(admin.request, 'GET', '/api/notifications/channels')
    expect(channels.status).toBe(200)
    expect(channels.body.imEnabled).toBe(true)
    await page.goto(`${serverURL}/notifications`)
    await expect(page.getByTestId('notif-channels')).toBeVisible()
    await expect(page.getByTestId('notif-im-disabled')).toHaveCount(0)

    // 上传页：系统设置默认开启自动沿用，具备「人工确认」权限的账号都看得到该勾选项
    await page.goto(`${serverURL}/bom-import`)
    await expect(page.getByTestId('import-auto-carry')).toBeVisible()
    await admin.close()

    const plain = await session(browser, emailOf('plain'))
    const plainPage = await plain.newPage()
    await plainPage.goto(`${serverURL}/bom-import`)
    await expect(plainPage.getByTestId('import-auto-carry')).toBeVisible()
    await plain.close()
  })
})
