import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { createApiKey } from '../../src/modules/platform'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// v0.36.0 端到端（生产模式，真实 Worker 在跑）：转化完成后的外部系统自动联动。
// 1. 客户下的 Jira 连接开启「转化完成后自动同步」，Odoo 连接不开开关而是通过 Node SDK convertOdooBomAsync(pushBack=true) 指定回写；
// 2. 真实 Worker 跑完 bom-import → 事务外箱入队 export-queue/auto-sync-bom → exportWorker 自动同步 Odoo + Jira；
// 3. GET /api/v1/jobs/{id} 里的 autoSync 达到 completed（共 2 条均成功）；
// 4. 工作台的任务详情页展示自动联动面板，BOM 详情页同步条展示两条带「自动」标的追溯徽标；
// 5. 开启人收到 external_sync_completed 站内通知。全程 mock:// 连接，零外网；afterAll 按 ID 清理
test.describe('v0.36.0：转化完成后的外部系统自动联动（真实 Worker + 工作台展示）', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = {
    userIds: [] as string[],
    customerIds: [] as string[],
    materialIds: [] as string[],
    apiKeyIds: [] as string[],
    connectionIds: [] as string[],
    jobIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
  }

  let customerId = ''
  let customerCode = ''
  let materialPn = ''
  let userEmail = ''
  let userId = ''
  let apiKeyPlain = ''
  let odooConnId = ''
  let jiraConnId = ''
  let completedJobId = ''
  let completedBomId = ''

  const asObj = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

  test.beforeAll(async () => {
    const payload = await getPayload({ config })

    customerCode = `E2E-AS-${marker}`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 自动联动客户 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    created.customerIds.push(customerId)

    materialPn = `E2E-AS-${marker}-RES`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode: materialPn,
        normalizedName: '贴片电阻 10K 1% 0603',
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: materialPn,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materialIds.push(String(material.id))

    const user = await payload.create({
      collection: 'users',
      data: {
        email: `e2e-as-${marker}@autobom.test`,
        username: `e2e_as_${marker}`,
        password: PASSWORD,
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    userId = String(user.id)
    userEmail = user.email
    created.userIds.push(userId)
    const adminActor = await payload.findByID({ collection: 'users', id: userId, depth: 1, overrideAccess: true })

    // Jira 连接开启「转化完成后自动同步」（通过 user 身份创建，钩子自动记录 autoSyncEnabledBy）
    const jiraConn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `E2E-Jira-Auto-${marker}`,
        type: 'jira',
        mode: 'mock',
        baseUrl: 'mock://e2e-jira-auto',
        config: { projectKey: 'AUTO' },
        customer: customerId,
        isActive: true,
        autoSyncOnComplete: true,
      },
      user: adminActor,
      overrideAccess: false,
    })
    jiraConnId = String(jiraConn.id)
    created.connectionIds.push(jiraConnId)

    // Odoo 连接关闭连接级开关，由请求级 pushBack=true 触发
    const odooConn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `E2E-Odoo-PushBack-${marker}`,
        type: 'odoo',
        mode: 'mock',
        baseUrl: 'mock://e2e-odoo-pb',
        customer: customerId,
        isActive: true,
        autoSyncOnComplete: false,
      },
      user: adminActor,
      overrideAccess: false,
    })
    odooConnId = String(odooConn.id)
    created.connectionIds.push(odooConnId)

    const apiKey = await createApiKey(payload, {
      name: `e2e-as-key-${marker}`,
      scopes: ['boms:read', 'boms:write', 'deliveries:write'],
      ownerId: userId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    apiKeyPlain = apiKey.plainTextKey
    created.apiKeyIds.push(apiKey.id)
  })

  test.afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const extraBoms = await ids('SELECT id FROM bom_files WHERE customer_id = ANY($1::uuid[])', [created.customerIds])
      const allBoms = [...new Set([...created.bomFileIds, ...extraBoms])]
      const extraJobs = await ids(
        `SELECT id FROM import_jobs WHERE staging_stats->>'customerId' = ANY($1::text[])`,
        [created.customerIds],
      )
      const allJobs = [...new Set([...created.jobIds, ...extraJobs])]
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [allJobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const bomStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      for (const r of bomStored.rows) if (r.file_id) created.storedFileIds.push(r.file_id)
      const jobStored = await client.query<{ source_file_id: string | null }>('SELECT source_file_id FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      for (const r of jobStored.rows) if (r.source_file_id) created.storedFileIds.push(r.source_file_id)
      const convStored = await client.query<{ f: string | null }>(
        `SELECT final_stats->>'conversionFile' AS f FROM import_jobs WHERE id = ANY($1::uuid[])`,
        [allJobs],
      )
      for (const r of convStored.rows) if (r.f) created.storedFileIds.push(r.f)

      const targets = [...allJobs, ...allBoms, ...created.userIds, ...created.customerIds, ...created.connectionIds]
      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [created.connectionIds, allBoms])
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[]) OR recipient_id = ANY($2::uuid[])', [[...allBoms, ...allJobs], created.userIds])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created.userIds, targets])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query(
        `DELETE FROM job_outbox
          WHERE payload_data->>'importJobId' = ANY($1::text[])
             OR payload_data->>'bomFileId' = ANY($2::text[])`,
        [allJobs, allBoms],
      )
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(created.storedFileIds)]])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connectionIds])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  test('Node SDK convertOdooBomAsync(pushBack=true) 完成后由真实 Worker 自动同步 Odoo + Jira', async () => {
    test.setTimeout(240_000)
    const sdk = await import('../../../../integrations/sdk/node/index')
    const client = new sdk.AutoBOMClient(serverURL, { apiKey: apiKeyPlain })

    const accepted = await client.convertOdooBomAsync(
      {
        bom_code: `E2E-AS-BOM-${marker}`,
        product_code: `E2E-AS-PROD-${marker}`,
        product_name: '自动联动主板',
        type: 'normal',
        product_qty: 1,
        lines: [
          { line_id: 701, manufacturer_pn: materialPn, description: '贴片电阻 10K 1% 0603', product_qty: 3, refdes: 'R1,R2,R3' },
          { line_id: 702, description: '未入库传感器模块', product_qty: 1, refdes: 'U5' },
        ],
      },
      {
        customerCode,
        pushBack: true,
        connectionId: odooConnId,
        idempotencyKey: `e2e-as-pb-${marker}`,
      },
    )
    expect(accepted.duplicate).toBe(false)
    completedJobId = accepted.jobId
    created.jobIds.push(completedJobId)

    // 先等转化任务完成
    const done = asObj(await client.waitForJob(completedJobId, { timeoutMs: 150_000, pollIntervalMs: 1_000 }))
    expect(done.status).toBe('completed')
    completedBomId = String(done.bomFileId)
    created.bomFileIds.push(completedBomId)

    // 再等 exportWorker 把 auto-sync-bom 跑完：GET /api/v1/jobs/{id} 里的 autoSync.status 从 queued 变为 completed
    let autoSync = asObj(done.autoSync)
    for (let attempt = 0; attempt < 60 && autoSync.status !== 'completed'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      const polled = asObj(await client.getJob(completedJobId))
      autoSync = asObj(polled.autoSync)
    }
    expect(autoSync.status).toBe('completed')
    expect(autoSync.total).toBe(2)
    expect(autoSync.succeeded).toBe(2)
    expect(autoSync.failed).toBe(0)

    const results = (Array.isArray(autoSync.results) ? autoSync.results : []) as Array<Record<string, unknown>>
    expect(results.map((r) => r.connectionId)).toEqual(expect.arrayContaining([odooConnId, jiraConnId]))
    expect(results.every((r) => r.ok === true)).toBe(true)

    // 站内通知已落库
    const { rows: notifRows } = await getDbPool().query<{ id: string }>(
      `SELECT id FROM notifications WHERE kind = 'external_sync_completed' AND target_id::text = $1`,
      [completedBomId],
    )
    expect(notifRows.length).toBeGreaterThanOrEqual(1)
  })

  test('工作台任务详情页与 BOM 详情同步条展示自动联动结果与「自动」标', async ({ page }) => {
    test.skip(!completedJobId || !completedBomId, '上一步没有完成自动联动')

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', userEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    // 任务详情页显示自动联动面板
    await page.goto(`${serverURL}/import-jobs/${completedJobId}`)
    const autoSyncPanel = page.locator('[data-testid="job-auto-sync-panel"]')
    await expect(autoSyncPanel).toBeVisible()
    await expect(autoSyncPanel).toContainText(`E2E-Odoo-PushBack-${marker}`)
    await expect(autoSyncPanel).toContainText(`E2E-Jira-Auto-${marker}`)

    // BOM 详情页同步条显示带「自动」标的追溯徽标
    await page.goto(`${serverURL}/bom/${completedBomId}`)
    const syncBar = page.locator('[data-testid="bom-external-sync-bar"]')
    await expect(syncBar).toBeVisible()
    const autoTags = syncBar.locator('[data-testid="external-link-auto-tag"]')
    await expect(autoTags).toHaveCount(2)
    await expect(autoTags.first()).toHaveText('自动')
  })

  test('v0.37.0：任务详情一键重试失败自动联动连接，并在 /admin/integrations 查看运维健康看板', async ({ page }) => {
    test.skip(!completedJobId || !completedBomId, '前面的用例没有完成自动联动')

    // 把 Jira 这一项在任务统计里临时置为失败，演练操作员在任务详情页一键重试失败连接
    await getDbPool().query(
      `UPDATE import_jobs
          SET final_stats = jsonb_set(
            final_stats,
            '{autoSync}',
            jsonb_build_object(
              'status', 'partial',
              'total', 2,
              'succeeded', 1,
              'failed', 1,
              'finishedAt', to_jsonb(now()::text),
              'results', jsonb_build_array(
                jsonb_build_object('connectionId', $2::text, 'connectionName', $3::text, 'provider', 'odoo', 'source', 'push_back', 'ok', true, 'externalKey', 'mock-ok'),
                jsonb_build_object('connectionId', $4::text, 'connectionName', $5::text, 'provider', 'jira', 'source', 'connection', 'ok', false, 'error', '模拟网络抖动')
              )
            ),
            true
          )
        WHERE id = $1`,
      [completedJobId, odooConnId, `E2E-Odoo-PushBack-${marker}`, jiraConnId, `E2E-Jira-Auto-${marker}`],
    )

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', userEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    await page.goto(`${serverURL}/import-jobs/${completedJobId}`)
    const retryBtn = page.locator('[data-testid="job-auto-sync-retry-btn"]')
    await expect(retryBtn).toBeVisible()
    // 等客户端接管后再点击
    await retryBtn.evaluate(
      (btn) =>
        new Promise<void>((resolve, reject) => {
          const started = Date.now()
          const tick = () => {
            if (Object.keys(btn).some((k) => k.startsWith('__reactProps'))) return resolve()
            if (Date.now() - started > 15_000) return reject(new Error('按钮未完成接管'))
            setTimeout(tick, 100)
          }
          tick()
        }),
    )
    await retryBtn.click()
    await expect(page.locator('[data-testid="job-auto-sync-panel"]')).toContainText('2/2', { timeout: 30_000 })
    await expect(retryBtn).toHaveCount(0, { timeout: 15_000 })

    // 打开后台开放集成控制台，验证 24 小时健康看板卡片与指标接口。
    // 下面按中文断言卡片上的文字：后台语言读 payload-lng（不设时随浏览器语言），定成中文
    await page.context().addCookies([{ name: 'payload-lng', value: 'zh', url: serverURL }])
    await page.goto(`${serverURL}/admin/integrations`)
    const healthGrid = page.locator('[data-testid="integration-health-grid"]')
    await expect(healthGrid).toBeVisible()
    await expect(healthGrid).toContainText('近 24 小时 BOM 转化')
    await expect(healthGrid).toContainText('自动联动')
    await expect(healthGrid).toContainText('Webhook 投递成功率')

    const metricsRes = await page.request.get(`${serverURL}/api/admin/integrations/metrics?hours=24`, {
      headers: { Origin: serverURL, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(metricsRes.status()).toBe(200)
    const metricsBody = (await metricsRes.json()) as { success?: boolean; windowHours?: number; autoSync?: { completedJobs?: number } }
    expect(metricsBody.success).toBe(true)
    expect(metricsBody.windowHours).toBe(24)
    expect(Number(metricsBody.autoSync?.completedJobs || 0)).toBeGreaterThanOrEqual(1)
  })
})
