import { DeleteObjectsCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { randomBytes } from 'node:crypto'
import { mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { getLocalStorageRoot } from '../../src/lib/storage/objectStorage'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 数据维护（平台蓝图 4.10，v0.43.0）的端到端：后台「数据维护」页的权限、从页面发起扫描与清理、回收的确认框，以及入口链接。
// 扫描、回收与清理由 Worker 执行，所以这组用例要求 Worker 在跑（CI 与本机的 prod-cycle 都会起）。
// 存储模式跟着应用走（接口回的 desk.storage.backend），用例进程与应用读的是同一套环境变量：
//   本地回退   必须设置 LOCAL_STORAGE_ROOT（专门给用例用的空目录——用例会真的回收）：在应用的存储根目录下直接写文件，
//              并把修改时间拨到 40 天前
//   对象存储   用 S3_* 上传对象；对象的写入时间改不了，刚上传的都在宽限期里
// 对账与回收是整个存储范围的，所以与记录、别的用例留下的对象有关的数一律按前后两次的差来断言（端到端串行执行，没有并发改动）。
// 自建的账号、维护记录、外箱与对象全部按 ID（按键）清理

const serverURL = 'http://localhost:3000'
const PASSWORD = 'Maintenance@123456'
const DAY = 86_400_000
// 旧对象给 3 MB 多一点：孤儿样例按大小取前 20，私有目录里它一定排在最前面
const OLD_BYTES = 3 * 1024 * 1024 + 11
const FRESH_BYTES = 2048

type Scan = {
  objects: number
  orphanObjects: number
  orphanBytes: number
  reclaimableObjects: number
  reclaimableBytes: number
  graceDays: number
  byType: { type: string; orphanObjects: number }[]
}
type Sweep = { deleted: number; deletedBytes: number; failedDeletes: number; skippedInGrace: number }
type RunRow = {
  id: string
  kind: string
  origin: string
  status: string
  summary: { storage?: Scan; sweep?: Sweep | null; retention?: { jobOutbox: { deleted: number } } } | null
  samples: { orphans: { key: string }[] } | null
}
type Desk = {
  storage: { backend: 's3' | 'local'; bucket: string }
  settings: { orphanObjectGraceDays: number }
  lastStorage: { runId: string; scan: Scan } | null
  runs: RunRow[]
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// 后台界面语言跟着浏览器的 payload-lng（这里没设）：两种文字都认
const either = (zh: string, en: string) => new RegExp(`^(?:${escapeRe(zh)}|${escapeRe(en)})$`)

test.describe('v0.43.0：数据维护', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = `mnt-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  const emailOf = (tag: string) => `e2e-mnt-${marker}-${tag}@autobom.test`
  const userIds: string[] = []
  const runIds: string[] = []
  const planted: string[] = []
  // 由第一个拿到对账结果的用例从应用那里读出来
  let backend: 's3' | 'local' = 'local'
  let bucket = ''
  let client: S3Client | null = null
  let baseline: Scan | null = null
  let scanned: Scan | null = null

  const keyOf = (name: string) => `raw/export/2026/11/01/${marker}-${name}.bin`
  const fileOf = (key: string) => path.join(getLocalStorageRoot(), ...key.split('/'))
  const takeStorageFrom = (desk: Desk) => {
    backend = desk.storage.backend
    bucket = desk.storage.bucket
    if (backend !== 's3') {
      // 本地回退模式下这组用例会真的回收：只能对着一个专门给用例用的存储根目录跑，
      // 否则「确认回收」会把默认目录（仓库里的 storage/objects）里过了宽限期的真实孤儿对象删掉
      if (!process.env.LOCAL_STORAGE_ROOT) throw new Error('本地回退模式下请设置 LOCAL_STORAGE_ROOT，指向一个专门给用例用的空目录（用例会回收其中的孤儿对象）')
      return
    }
    const { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env
    if (!S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
      throw new Error('应用走的是对象存储，但用例进程里没有 S3_ENDPOINT / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY：用例与应用要读同一套环境变量')
    }
    client = new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      endpoint: S3_ENDPOINT,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
      credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
    })
  }
  const plant = async (key: string, bytes: number, ageDays: number) => {
    const body = Buffer.alloc(bytes, 7)
    if (backend === 's3') await client!.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }))
    else {
      await mkdir(path.dirname(fileOf(key)), { recursive: true })
      await writeFile(fileOf(key), body)
      const at = new Date(Date.now() - ageDays * DAY)
      await utimes(fileOf(key), at, at)
    }
    planted.push(key)
  }
  const objectExists = async (key: string) => {
    if (backend === 's3') {
      return client!.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(
        () => true,
        (error: unknown) => {
          const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
          if (status === 404 || (error as { name?: string }).name === 'NotFound') return false
          throw error
        },
      )
    }
    return stat(fileOf(key)).then(
      () => true,
      () => false,
    )
  }

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    for (const [tag, roleCode] of [
      ['admin', 'admin'],
      ['auditor', 'auditor'],
    ] as const) {
      const email = emailOf(tag)
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
    }
  })

  test.afterAll(async () => {
    // 自己种的对象
    for (const key of planted) {
      if (backend === 's3' && client) {
        await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: [{ Key: key }] } })).catch(() => undefined)
      } else {
        await rm(fileOf(key), { force: true }).catch(() => undefined)
      }
    }
    client?.destroy()
    // 自己建的记录：外箱按任务 ID，其余按账号 ID
    if (userIds.length > 0) {
      const client = await getDbPool().connect()
      try {
        await client.query('BEGIN')
        // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
        await lockTeardown(client)
        await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
          userIds,
          [...userIds, ...runIds],
        ])
        await client.query('DELETE FROM job_outbox WHERE job_id = ANY($1::text[])', [runIds.map((id) => `maintenance-run-${id}`)])
        await client.query('DELETE FROM maintenance_runs WHERE id = ANY($1::uuid[]) OR requested_by_id = ANY($2::uuid[])', [runIds, userIds])
        await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    }
  })

  // 走登录页同一条接口，带上可信来源（脚本里的请求不会自带）
  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  const call = async (request: APIRequestContext, method: 'GET' | 'POST', path: string, data?: unknown) => {
    const response = await request.fetch(`${serverURL}${path}`, { method, data })
    return { status: response.status(), body: (await response.json().catch(() => ({}))) as Record<string, unknown> }
  }
  const deskOf = async (request: APIRequestContext): Promise<Desk> => {
    const { status, body } = await call(request, 'GET', '/api/admin/maintenance')
    expect(status, 'GET /api/admin/maintenance').toBe(200)
    return body.desk as Desk
  }
  // 等一条维护记录结束（Worker 执行），返回结束时它带的结果
  const waitRun = async (request: APIRequestContext, runId: string): Promise<RunRow> => {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      const run = (await deskOf(request)).runs.find((item) => item.id === runId)
      if (run && (run.status === 'completed' || run.status === 'failed')) return run
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    throw new Error(`维护记录 ${runId} 没能在 90 秒内结束（Worker 在跑吗？）`)
  }
  // 记下本用例发起的维护记录，收尾时按 ID 清理
  const trackRun = (runId: string) => {
    if (!runIds.includes(runId)) runIds.push(runId)
    return runId
  }
  const startRun = async (request: APIRequestContext, kind: 'storage_scan' | 'storage_sweep' | 'retention', confirm = false) => {
    const { status, body } = await call(request, 'POST', '/api/admin/maintenance/runs', confirm ? { kind, confirm: true } : { kind })
    expect(status, `POST /api/admin/maintenance/runs ${kind}`).toBe(202)
    expect(body.status).toBe('queued')
    return trackRun(String(body.runId))
  }
  const rowOf = (page: Page, runId: string) => page.locator(`tr[data-run-id="${runId}"]`)

  test('没有登录：接口 401，页面转到登录页', async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await context.request.get(`${serverURL}/api/admin/maintenance`)).status()).toBe(401)
    expect((await context.request.post(`${serverURL}/api/admin/maintenance/runs`, { data: { kind: 'storage_scan' } })).status()).toBe(401)
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/maintenance`)
    await expect(page).toHaveURL(/\/login/)
    await context.close()
  })

  test('审计员能进后台但没有「数据维护」权限点：页面只有说明，接口 403', async ({ browser }) => {
    const context = await session(browser, emailOf('auditor'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/maintenance`)
    await expect(page.getByTestId('admin-maintenance-view')).toBeVisible()
    await expect(page.getByTestId('maintenance-denied')).toBeVisible()
    // 样例里带着存储键：没有权限点时不渲染对账结果
    await expect(page.getByTestId('maintenance-kpis')).toHaveCount(0)
    await expect(page.getByTestId('maintenance-run-storage_scan')).toHaveCount(0)
    expect((await context.request.get(`${serverURL}/api/admin/maintenance`)).status()).toBe(403)
    for (const kind of ['storage_scan', 'storage_sweep', 'retention']) {
      expect(
        (await context.request.post(`${serverURL}/api/admin/maintenance/runs`, { data: { kind, confirm: true } })).status(),
        `auditor POST ${kind}`,
      ).toBe(403)
    }
    await context.close()
  })

  test('管理员：先扫一次取基线、种下两个孤儿对象，再从页面发起扫描，结果回到页面上', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/maintenance`)
    const view = page.getByTestId('admin-maintenance-view')
    await expect(view).toBeVisible()
    await expect(view.locator('h1')).toHaveText(either('数据维护', 'Data maintenance'))
    await expect(page.getByTestId('maintenance-denied')).toHaveCount(0)
    await expect(page.getByTestId('maintenance-kpis')).toBeVisible()
    await expect(page.getByTestId('maintenance-retention-section')).toBeVisible()
    await expect(page.getByTestId('maintenance-runs-section')).toBeVisible()

    // 发起回收必须确认；不认识的类型按校验错误处理（422）
    expect((await call(context.request, 'POST', '/api/admin/maintenance/runs', { kind: 'storage_sweep' })).status).toBe(422)
    expect((await call(context.request, 'POST', '/api/admin/maintenance/runs', { kind: 'reindex' })).status).toBe(422)

    // 基线：应用走哪种存储也从这一次的对账结果里读
    const baselineRun = await waitRun(context.request, await startRun(context.request, 'storage_scan'))
    expect(baselineRun.status).toBe('completed')
    const baselineScan = baselineRun.summary?.storage
    if (!baselineScan) throw new Error('扫描记录里没有对账结果')
    baseline = baselineScan
    takeStorageFrom(await deskOf(context.request))

    // 孤儿：一个过了宽限期，一个刚写进去
    const oldKey = keyOf('orphan-old')
    const freshKey = keyOf('orphan-fresh')
    await plant(oldKey, OLD_BYTES, 40)
    await plant(freshKey, FRESH_BYTES, 0)

    // 从页面发起：按钮发出的是不带确认的扫描请求，受理后页面自己刷新跟进度
    await page.getByTestId('maintenance-run-storage_scan').scrollIntoViewIfNeeded()
    const [response] = await Promise.all([
      page.waitForResponse((item) => item.url().endsWith('/api/admin/maintenance/runs') && item.request().method() === 'POST'),
      page.getByTestId('maintenance-run-storage_scan').click(),
    ])
    expect(response.status()).toBe(202)
    expect(response.request().postDataJSON()).toEqual({ kind: 'storage_scan' })
    const { runId } = (await response.json()) as { runId: string }
    trackRun(runId)

    const row = rowOf(page, runId)
    await expect(row).toHaveAttribute('data-run-status', 'completed', { timeout: 90_000 })
    await expect(row).toContainText(/孤儿对象 \d+（可回收 \d+）|orphans \d+ \(reclaimable \d+\)/)
    const scan = (await waitRun(context.request, runId)).summary?.storage
    if (!scan) throw new Error('扫描记录里没有对账结果')
    scanned = scan
    expect(scan.orphanObjects - baseline.orphanObjects).toBe(2)
    expect(scan.orphanBytes - baseline.orphanBytes).toBe(OLD_BYTES + FRESH_BYTES)
    // 旧的可回收；刚写进去的还在宽限期里（对象存储上两个都是刚写的）
    expect(scan.reclaimableObjects - baseline.reclaimableObjects).toBe(backend === 's3' ? 0 : 1)
    expect(scan.reclaimableBytes - baseline.reclaimableBytes).toBe(backend === 's3' ? 0 : OLD_BYTES)
    expect(scan.byType.find((item) => item.type === 'export')?.orphanObjects).toBeGreaterThanOrEqual(2)

    // 页面上的数字跟着对账结果走
    await expect(page.getByTestId('maintenance-kpi-orphans')).toHaveText(new RegExp(`\\(${scan.orphanObjects}\\)$`))
    await expect(page.getByTestId('maintenance-by-type').locator('tr', { hasText: 'export' })).toContainText(
      String(scan.byType.find((item) => item.type === 'export')?.orphanObjects),
    )
    if (backend === 'local') await expect(page.getByTestId('maintenance-orphan-samples')).toContainText(oldKey)
    await context.close()
  })

  test('回收：页面上要过确认框才提交；删的是过了宽限期的那个，有宽限期的与有记录的都不动', async ({ browser }) => {
    const oldKey = keyOf('orphan-old')
    const freshKey = keyOf('orphan-fresh')
    const context = await session(browser, emailOf('admin'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/maintenance`)
    await expect(page.getByTestId('maintenance-storage-section')).toBeVisible()

    let runId: string
    if (backend === 'local') {
      // 专门给用例用的存储根目录里只有一个过了宽限期的对象可回收，按钮因而是可点的
      const reclaim = page.locator('.ab-confirm').getByRole('button', { name: either('回收孤儿对象', 'Reclaim orphans') })
      await expect(reclaim).toBeEnabled()
      await reclaim.click()
      const modal = page.locator('dialog.confirmation-modal[open]')
      await expect(modal).toBeVisible()
      await expect(modal.locator('h1')).toHaveText(either('回收孤儿对象', 'Reclaim orphan objects'))
      if (!scanned) throw new Error('前一条用例没有留下对账结果')
      await expect(modal.locator('p')).toContainText(
        new RegExp(
          `1 个过了宽限期（${scanned.graceDays} 天）的孤儿对象|Orphan objects to be deleted: 1 \\([^)]*\\), past the grace period \\(days: ${scanned.graceDays}\\)`,
        ),
      )

      // 取消：不发请求
      const posts: string[] = []
      const onRequest = (request: { method(): string; url(): string; postData(): string | null }) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/admin/maintenance/runs')) posts.push(request.postData() ?? '')
      }
      page.on('request', onRequest)
      await modal.locator('#confirm-cancel').click()
      await expect(modal).toHaveCount(0)
      expect(posts).toEqual([])

      // 确认：带着 confirm 提交
      await reclaim.click()
      await expect(modal).toBeVisible()
      const [response] = await Promise.all([page.waitForResponse((item) => item.url().endsWith('/api/admin/maintenance/runs')), modal.locator('#confirm-action').click()])
      expect(response.status()).toBe(202)
      expect(response.request().postDataJSON()).toEqual({ kind: 'storage_sweep', confirm: true })
      page.off('request', onRequest)
      runId = trackRun(String(((await response.json()) as { runId: string }).runId))
    } else {
      // 对象存储上刚上传的对象都在宽限期里：没有可回收的（这一轮用例也没留下过期的对象）时按钮是灰的；确认与否由接口把关
      if (scanned && scanned.reclaimableObjects === 0) await expect(page.getByTestId('maintenance-run-storage_sweep')).toBeDisabled()
      runId = await startRun(context.request, 'storage_sweep', true)
      // 这一轮是从接口发起的：页面上没有触发刷新的动作，要重新打开一次；之后排队或执行中时页面会自己刷新
      await page.reload()
      await expect(page.getByTestId('maintenance-runs-section')).toBeVisible()
    }

    const row = rowOf(page, runId)
    await expect(row).toHaveAttribute('data-run-status', 'completed', { timeout: 90_000 })
    const run = await waitRun(context.request, runId)
    expect(run.status).toBe('completed')
    expect(run.summary?.sweep?.failedDeletes).toBe(0)
    // 本地：专门目录里只有那一个旧对象；对象存储：这一轮用例没有可回收的，删掉的就是扫描时已经过期的那些
    const expectedDeleted = backend === 'local' ? 1 : (scanned?.reclaimableObjects ?? 0)
    expect(run.summary?.sweep?.deleted).toBe(expectedDeleted)
    await expect(row).toContainText(new RegExp(`(?:已回收|reclaimed) ${expectedDeleted}`))

    expect(await objectExists(freshKey)).toBe(true)
    if (backend === 'local') {
      expect(await objectExists(oldKey)).toBe(false)
      // 真的删掉了才写审计，审计挂在这次维护记录上
      const audits = await getDbPool().query('SELECT id FROM audit_logs WHERE action = $1 AND target_id = $2', ['sweep_storage_objects', runId])
      expect(audits.rows.length).toBeGreaterThanOrEqual(1)
      expect((await waitRun(context.request, await startRun(context.request, 'storage_sweep', true))).summary?.sweep?.deleted).toBe(0)
    } else {
      expect(await objectExists(oldKey)).toBe(true)
      if (expectedDeleted === 0) {
        // 什么都没删就不写审计
        const audits = await getDbPool().query('SELECT id FROM audit_logs WHERE action = $1 AND target_id = $2', ['sweep_storage_objects', runId])
        expect(audits.rows).toHaveLength(0)
      }
    }
    await context.close()
  })

  test('保留期清理从页面发起；运维台与总览有到数据维护的入口，维护记录在后台可查', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/maintenance`)
    await expect(page.getByTestId('maintenance-retention-rows')).toBeVisible()
    await expect(page.getByTestId('maintenance-retention-rows').locator('tr')).toHaveCount(5)
    await expect(page.getByTestId('maintenance-retention-expired-sessions')).toContainText(/过期即清|cleared at expiry/)

    const [response] = await Promise.all([
      page.waitForResponse((item) => item.url().endsWith('/api/admin/maintenance/runs') && item.request().method() === 'POST'),
      page.getByTestId('maintenance-run-retention').click(),
    ])
    expect(response.status()).toBe(202)
    expect(response.request().postDataJSON()).toEqual({ kind: 'retention' })
    const { runId } = (await response.json()) as { runId: string }
    trackRun(runId)

    const row = rowOf(page, runId)
    await expect(row).toHaveAttribute('data-run-status', 'completed', { timeout: 90_000 })
    await expect(row).toContainText(/清理外箱 \d+、投递日志 \d+、维护记录 \d+、接口错误记录 \d+、过期会话 \d+|pruned \d+ \/ \d+ \/ \d+ \/ \d+ \/ \d+/)

    // 「全部记录」进到维护记录的列表（Payload 的列表页会自己带上分页与排序的查询参数）
    await page.getByRole('link', { name: either('全部记录', 'All runs') }).click()
    await expect(page).toHaveURL(/\/admin\/collections\/maintenance-runs(\?|$)/)
    await expect(page.locator('table tbody tr').first()).toBeVisible()

    // 入口：运维台与总览
    await page.goto(`${serverURL}/admin/ops`)
    await expect(page.getByTestId('ops-maintenance-link')).toHaveAttribute('href', '/admin/maintenance')
    await page.goto(`${serverURL}/admin`)
    await expect(page.locator('a[href="/admin/maintenance"]').first()).toBeVisible()
    await context.close()
  })
})
