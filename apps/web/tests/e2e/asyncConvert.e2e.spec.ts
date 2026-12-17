import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { createApiKey } from '../../src/modules/platform'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// v0.34.0 端到端（生产模式，真实 Worker 在跑）：Headless 异步 JSON 转化的 SDK 契约与事件。
// Node SDK convertAsync → 应用受理入队 → Worker 跑完 → waitForJob 拿到结果摘要 → 导出带回 external_line_id →
// 同一个幂等键重复提交返回既有任务 → bom.import.completed 落到订阅的投递记录；Python SDK convert_async 走同一条链路；
// v0.35.0：Node / Python SDK 的 convertOdooBomAsync 把 Odoo 清单交给同一个异步接口，导出带回清单行号；
// 工作台的任务详情页能打开并显示来源文件、生成的 BOM 与 JSON 来源；在 BOM 详情页点「重新解析」后新 BOM 沿用版本标识与来源，
// 行上的子 BOM 引用带到新 BOM 上，任务详情页列出带过来的行（清单第 170 节）。
// 自建账号、客户、物料、API Key 与 Webhook 订阅（mock://，零外网），afterAll 按 ID 清理
test.describe('v0.34.0：Headless 异步 JSON 转化（SDK 契约、任务事件 Webhook、任务详情页）', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = {
    userIds: [] as string[],
    customerIds: [] as string[],
    materialIds: [] as string[],
    apiKeyIds: [] as string[],
    webhookIds: [] as string[],
    jobIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
  }
  let apiKeyPlain = ''
  let customerCode = ''
  let customerId = ''
  let materialPn = ''
  let userEmail = ''
  let hookName = ''
  const nodeJob = { jobId: '', bomFileId: '', versionLabel: `e2e-async-${marker}` }

  const asObj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
  const asArr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

  // 记下任务产出的文件（来源 JSON 与自动导出的结果文件），收尾时一并清掉
  const trackJobFiles = async (jobId: string) => {
    const payload = await getPayload({ config })
    const job = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 1, overrideAccess: true })
    const sourceFile = job.sourceFile as { id?: string } | null
    if (sourceFile?.id) created.storedFileIds.push(String(sourceFile.id))
    const conversionFile = (job.finalStats as { conversionFile?: string } | null)?.conversionFile
    if (conversionFile) created.storedFileIds.push(String(conversionFile))
  }

  test.beforeAll(async () => {
    const payload = await getPayload({ config })

    customerCode = `E2E-ASYNC-${marker}`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 异步转化客户 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    created.customerIds.push(customerId)

    // 物料编码与料号相同：导出里子件的 default_code 就是它
    materialPn = `E2E-ASYNC-${marker}-CAP`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode: materialPn,
        normalizedName: '贴片电容 100nF 16V 0603',
        category: '电容',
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
        email: `e2e-async-${marker}@autobom.test`,
        username: `e2e_async_${marker}`,
        password: PASSWORD,
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.userIds.push(String(user.id))
    userEmail = String(user.email)
    const actor = await payload.findByID({ collection: 'users', id: String(user.id), depth: 1, overrideAccess: true })
    const key = await createApiKey(payload, {
      name: `e2e-async-key-${marker}`,
      scopes: ['boms:read', 'boms:write', 'materials:read'],
      ownerId: String(user.id),
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: actor as never,
    })
    created.apiKeyIds.push(key.id)
    apiKeyPlain = key.plainTextKey

    // 订阅任务事件：mock:// 完全离线，投递记录里能看到事件负载
    hookName = `e2e-async-hook-${marker}`
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: hookName,
        url: 'mock://local/async-e2e',
        signingSecret: 'wh-secret-async-e2e',
        events: ['bom.import.completed', 'bom.import.failed'],
        customer: customerId,
        isActive: true,
        maxRetries: 1,
        timeoutMs: 3000,
      },
      overrideAccess: true,
    })
    created.webhookIds.push(String(hook.id))
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    for (const jobId of created.jobIds) await trackJobFiles(jobId).catch(() => undefined)
    // 任务跑出来的 BOM 一并记下：用例中途失败时可能还没来得及登记，而 bom_files.file_id 非空又不级联，
    // 留着的 BOM 会让它引用的文件记录删不掉、收尾报错
    if (created.jobIds.length > 0) {
      const produced = await pool.query<{ id: string }>('SELECT id FROM bom_files WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      for (const row of produced.rows) {
        if (!created.bomFileIds.includes(String(row.id))) created.bomFileIds.push(String(row.id))
      }
    }
    if (created.jobIds.length > 0) {
      await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...created.jobIds, ...created.bomFileIds]])
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      await pool.query('DELETE FROM job_outbox WHERE payload_data->>\'importJobId\' = ANY($1::text[])', [created.jobIds])
    }
    if (created.bomFileIds.length > 0) {
      const sfRows = await pool.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
      for (const r of sfRows.rows) if (r.file_id) created.storedFileIds.push(r.file_id)
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [created.bomFileIds])
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
    }
    await pool.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [created.webhookIds])
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      created.userIds,
      [...created.userIds, ...created.jobIds, ...created.bomFileIds],
    ])
    if (created.jobIds.length > 0) await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
    if (created.storedFileIds.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(created.storedFileIds)]])
    }
    if (created.webhookIds.length > 0) await pool.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [created.webhookIds])
    if (created.apiKeyIds.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
    }
    if (created.userIds.length > 0) await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    if (created.materialIds.length > 0) await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
    if (created.customerIds.length > 0) await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
  })

  test('官方 Node SDK：convertAsync 受理 → Worker 跑完 → 结果摘要、导出带回行引用、重复提交返回既有任务、完成事件落到订阅', async () => {
    test.setTimeout(240_000)
    const sdk = await import('../../../../integrations/sdk/node/index')
    const client = new sdk.AutoBOMClient(serverURL, { apiKey: apiKeyPlain })

    // 规范里有这条接口
    const spec = await client.openapi()
    expect(spec.paths).toHaveProperty('/convert/async')

    const rows = [
      { refdes: 'C1,C2', manufacturerPN: materialPn, description: '100nF 16V 0603', packageRaw: '0603', qty: 2, externalLineId: '501' },
      { refdes: 'U9', description: 'E2E 定制电源 IC', qty: 1, externalLineId: '502' },
      // 三个可匹配字段都没有：受理时报出行号，不参与匹配
      { refdes: 'J7', qty: 1 },
    ]
    const accepted = await client.convertAsync({ customerCode, versionLabel: nodeJob.versionLabel, rows, idempotencyKey: `e2e-async-${marker}` })
    expect(accepted.duplicate).toBe(false)
    expect(accepted.jobId).toBeTruthy()
    expect(accepted.status).toBe('queued')
    expect(accepted.statusUrl).toBe(`/api/v1/jobs/${accepted.jobId}`)
    expect(accepted.rowCount).toBe(3)
    expect(accepted.invalidRows).toEqual([3])
    nodeJob.jobId = accepted.jobId
    created.jobIds.push(nodeJob.jobId)

    // 受理之后、Worker 跑完之前就能查到任务：来源格式与版本标识已经可读，结果还没有
    const early = asObj(await client.getJob(nodeJob.jobId))
    expect(['queued', 'running', 'completed']).toContain(early.status)
    expect(early.inputFormat).toBe('json')
    expect(early.versionLabel).toBe(nodeJob.versionLabel)

    // 真实 Worker 跑完：结果摘要是对外契约
    const done = asObj(await client.waitForJob(nodeJob.jobId, { timeoutMs: 150_000, pollIntervalMs: 1_000 }))
    expect(done.status).toBe('completed')
    expect(done.inputFormat).toBe('json')
    expect(asObj(done.result)).toMatchObject({ rowCount: 2, matchedRows: 1, pendingRows: 1 })
    expect(String(asObj(done.result).bomFileId)).toBe(done.bomFileId)
    nodeJob.bomFileId = String(done.bomFileId)
    created.bomFileIds.push(nodeJob.bomFileId)

    // 导出：Odoo 格式带回外部行引用，匹配上的行是标准物料
    const exported = asObj(await client.exportBom(nodeJob.bomFileId, { format: 'odoo_json' }))
    const lines = asArr(exported.bom_line_ids).map(asObj)
    expect(lines.map((line) => line.external_line_id)).toEqual(['501', '502'])
    expect(lines[0].product_default_code).toBe(materialPn)

    // 同一个幂等键重复提交：不重复受理，指向既有任务与结果 BOM
    const replay = await client.convertAsync({ customerCode, versionLabel: nodeJob.versionLabel, rows, idempotencyKey: `e2e-async-${marker}` })
    expect(replay.duplicate).toBe(true)
    expect(replay.jobId).toBe(nodeJob.jobId)
    expect(replay.jobStatus).toBe('completed')
    expect(replay.bomFileId).toBe(nodeJob.bomFileId)

    // 完成事件：事件与任务完成同事务登记，Worker 经事件外箱认领投递，落到订阅的投递记录里（短轮询等待）
    let delivery: { status: string; request_body: Record<string, unknown> } | undefined
    for (let attempt = 0; attempt < 60 && !delivery; attempt += 1) {
      const { rows: deliveries } = await getDbPool().query<{ status: string; request_body: Record<string, unknown> }>(
        `SELECT wd.status::text AS status, wd.request_body
           FROM webhook_deliveries wd
           JOIN webhooks w ON w.id = wd.webhook_id
          WHERE w.name = $1 AND wd.event = 'bom.import.completed'
          ORDER BY wd.created_at DESC`,
        [hookName],
      )
      // 投递记录先以 pending 落库、发完才改成 delivered：等到状态落定再断言
      delivery = deliveries.find(
        (row) => row.status !== 'pending' && asObj(asObj(row.request_body).data).jobId === nodeJob.jobId,
      )
      if (!delivery) await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(delivery?.status).toBe('delivered')
    expect(asObj(delivery?.request_body).event).toBe('bom.import.completed')
    expect(asObj(asObj(delivery?.request_body).data)).toMatchObject({
      jobId: nodeJob.jobId,
      bomFileId: nodeJob.bomFileId,
      versionLabel: nodeJob.versionLabel,
      inputFormat: 'json',
      rowCount: 2,
      matchedRows: 1,
      pendingRows: 1,
    })
  })

  test('官方 Python SDK：convert_async 走同一条链路（本机没有 Python 时跳过）', async () => {
    test.skip(!nodeJob.jobId, '上一步没有受理任务')
    test.setTimeout(240_000)
    // CI 的 runner 自带 python3，Windows 上命令名是 python；脚本只用到标准库
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const script = fileURLToPath(new URL('../../../../integrations/sdk/python/tests/e2e_contract_async.py', import.meta.url))
    const result = spawnSync(python, ['-I', script], {
      timeout: 200_000,
      encoding: 'utf8',
      env: { ...process.env, AUTOBOM_BASE_URL: serverURL, AUTOBOM_API_KEY: apiKeyPlain, AUTOBOM_CUSTOMER_CODE: customerCode, AUTOBOM_MATERIAL_PN: materialPn },
    })
    const output = `${result.stdout}\n${result.stderr}`
    // 脚本每受理一个任务就先打印它的 ID、完成后再打印结果 BOM 的 ID：即使后面失败，也要先把它们全部记下来清理
    // （JSON 行与 Odoo 清单各一条任务）
    const printed = (label: string) => [...(result.stdout || '').matchAll(new RegExp(`${label}=([0-9a-f-]{36})`, 'g'))].map((match) => match[1])
    for (const jobId of printed('ASYNC_JOB_ID')) if (!created.jobIds.includes(jobId)) created.jobIds.push(jobId)
    for (const bomFileId of printed('ASYNC_BOM_FILE_ID')) if (!created.bomFileIds.includes(bomFileId)) created.bomFileIds.push(bomFileId)
    // 可执行文件不存在（ENOENT）说明这台机器上没有 Python：跳过而不是判失败；其它情况必须是退出码 0 且打印了成功标记
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') {
      test.skip(true, '本机没有 Python，跳过 Python SDK 契约验证')
      return
    }
    expect(result.error, 'Python 进程应能正常结束').toBeUndefined()
    expect(result.status, `Python SDK 异步契约脚本失败（退出码 ${result.status}）：\n${output}`).toBe(0)
    expect(result.stdout).toContain('PY SDK ASYNC CONTRACT OK')
  })

  test('v0.35.0 官方 Node SDK：convertOdooBomAsync 把 Odoo 清单交给异步接口 → 导出带回清单行号、重复提交返回既有任务', async () => {
    test.setTimeout(240_000)
    const sdk = await import('../../../../integrations/sdk/node/index')
    const client = new sdk.AutoBOMClient(serverURL, { apiKey: apiKeyPlain })
    // 键里带斜杠：写成 paths["/…"] 时匹配器解析不了这一段路径，直接对 paths 对象断言
    expect((await client.openapi()).paths).toHaveProperty('/integrations/odoo/convert-bom/async')

    // 入参与同步接口 convertOdooBom 的 bom 相同： Odoo 的 line_id 是清单行的 id
    const bom = {
      bom_code: `E2E-ODOO-ASYNC-${marker}`,
      product_name: 'E2E Odoo 异步整机',
      type: 'normal' as const,
      product_qty: 1,
      lines: [
        { line_id: 501, product_code: 'RAW-CAP', manufacturer_pn: materialPn, description: '贴片电容 100nF 16V 0603', product_qty: 2, refdes: 'C1,C2' },
        { line_id: 502, product_code: 'RAW-IC', description: 'E2E 定制电源 IC', product_qty: 1, refdes: 'U9' },
      ],
    }
    const accepted = await client.convertOdooBomAsync(bom, { customerCode, idempotencyKey: `e2e-odoo-async-${marker}` })
    expect(accepted.duplicate).toBe(false)
    expect(accepted.status).toBe('queued')
    expect(accepted.statusUrl).toBe(`/api/v1/jobs/${accepted.jobId}`)
    expect(accepted.rowCount).toBe(2)
    expect(accepted.invalidRows).toEqual([])
    created.jobIds.push(accepted.jobId)

    const done = asObj(await client.waitForJob(accepted.jobId, { timeoutMs: 150_000, pollIntervalMs: 1_000 }))
    expect(done.status).toBe('completed')
    const bomFileId = String(done.bomFileId)
    created.bomFileIds.push(bomFileId)

    // 结果是 Odoo 格式的导出：与同步接口返回的 odooBom 同形状，line_id 原样回到 external_line_id
    const exported = asObj(await client.exportBom(bomFileId, { format: 'odoo_json' }))
    expect(exported.schema).toBe('odoo.mrp.bom.v1')
    expect(exported.code).toBe(bom.bom_code)
    const lines = asArr(exported.bom_line_ids).map(asObj)
    expect(lines.map((line) => line.external_line_id)).toEqual(['501', '502'])
    expect(lines[0]).toMatchObject({ product_default_code: materialPn, x_refdes: 'C1,C2', x_autobom_matched: true })
    expect(lines[1]).toMatchObject({ product_default_code: null, x_autobom_confidence: 'unmatched' })
    expect(asObj(exported.summary)).toMatchObject({ total_lines: 2, matched_lines: 1, unmatched_lines: 1 })
    expect(asArr(exported.products_to_upsert).map((item) => asObj(item).default_code)).toEqual([materialPn])

    // 同一个幂等键重复提交：指向既有任务，取结果的地址就是 odoo_json 导出
    const replay = await client.convertOdooBomAsync(bom, { customerCode, idempotencyKey: `e2e-odoo-async-${marker}` })
    expect(replay.duplicate).toBe(true)
    expect(replay.jobId).toBe(accepted.jobId)
    expect(replay.jobStatus).toBe('completed')
    expect(replay.bomFileId).toBe(bomFileId)
    expect(replay.exportUrl).toBe(`/api/v1/boms/${bomFileId}/export?format=odoo_json`)
  })

  test('工作台的任务详情页显示这次 JSON 来源的转化：来源文件、生成的 BOM 与来源格式', async ({ page }) => {
    test.skip(!nodeJob.jobId, '前面的用例没有受理任务')

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', userEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    await page.goto(`${serverURL}/import-jobs/${nodeJob.jobId}`)
    await expect(page.getByText(`${nodeJob.versionLabel}.json`).first()).toBeVisible()
    await expect(page.locator(`a[href="/bom/${nodeJob.bomFileId}"]`)).toBeVisible()
    // 暂存统计里能看到来源格式与 BOM 来源标记（受理渠道 source 保留、另记 bomSource）
    await expect(page.locator('pre.json-block').filter({ hasText: '"inputFormat": "json"' }).first()).toBeVisible()
  })

  test('工作台里对异步转化的 BOM 重新解析：新 BOM 沿用版本标识与来源标记，行上的子 BOM 引用带过去，任务详情页列出结果；原 BOM 不受影响', async ({
    page,
    request,
  }) => {
    test.skip(!nodeJob.bomFileId, '前面的用例没有生成 BOM')
    test.setTimeout(240_000)

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', userEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    // 子 BOM：同一个客户的另一份 BOM（同步接口落库的）。在 BOM 详情页的「子 BOM」一栏把第 1 行引用到它（清单第 170 节）
    const subLabel = `${nodeJob.versionLabel}-SUB`
    const converted = await request.post(`${serverURL}/api/v1/convert`, {
      headers: { Authorization: `Bearer ${apiKeyPlain}`, 'Content-Type': 'application/json', 'Idempotency-Key': `e2e-async-${marker}-sub` },
      data: { customerCode, versionLabel: subLabel, persist: true, rows: [{ refdes: 'U1', manufacturerPN: materialPn, description: '100nF 16V 0603', qty: 2 }] },
    })
    expect(converted.status()).toBe(201)
    const subBomId = String(asObj(asObj(await converted.json()).data).bomFileId)
    expect(subBomId).not.toBe('')
    created.bomFileIds.push(subBomId)
    const firstRow = await getDbPool().query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = $1 ORDER BY row_no LIMIT 1', [nodeJob.bomFileId])

    await page.goto(`${serverURL}/bom/${nodeJob.bomFileId}`)
    const bar = page.getByTestId('bom-sub-bom-bar')
    await page.getByTestId('bom-sub-bom-row').selectOption(firstRow.rows[0].id)
    await page.getByTestId('bom-sub-bom-target').selectOption(subBomId)
    await page.getByTestId('bom-sub-bom-set').click()
    await expect(bar.getByRole('status')).toHaveText(`已把第 1 行引用到「${subLabel}」。`)

    const reparseButton = page.getByRole('button', { name: '重新解析', exact: true })
    await expect(reparseButton).toBeEnabled()
    // 等页面接管（React 把事件挂到按钮上）之后再点：接管之前的点击会被丢掉
    await reparseButton.evaluate(
      (button) =>
        new Promise<void>((resolve, reject) => {
          const started = Date.now()
          const tick = () => {
            if (Object.keys(button).some((key) => key.startsWith('__reactProps'))) return resolve()
            if (Date.now() - started > 15_000) return reject(new Error('页面迟迟没有完成接管'))
            setTimeout(tick, 100)
          }
          tick()
        }),
    )
    page.once('dialog', (dialog) => dialog.accept())
    await reparseButton.click()

    // 重新解析入队后由真实 Worker 跑完：按任务上记的 reparseOf 找到这次产生的任务
    let reparseJob: { id: string; status: string; bom_file_id: string | null } | undefined
    for (let attempt = 0; attempt < 120 && reparseJob?.status !== 'completed'; attempt += 1) {
      const { rows } = await getDbPool().query<{ id: string; status: string; bom_file_id: string | null }>(
        `SELECT j.id, j.status::text AS status, coalesce(j.final_stats->>'bomFile', bf.id::text) AS bom_file_id
           FROM import_jobs j
           LEFT JOIN bom_files bf ON bf.import_job_id = j.id
          WHERE j.staging_stats->>'reparseOf' = $1
          ORDER BY j.created_at DESC
          LIMIT 1`,
        [nodeJob.bomFileId],
      )
      if (rows[0] && !created.jobIds.includes(rows[0].id)) created.jobIds.push(rows[0].id)
      reparseJob = rows[0]
      if (reparseJob?.status !== 'completed') await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(reparseJob?.status).toBe('completed')
    const rebuiltBomId = reparseJob?.bom_file_id || ''
    expect(rebuiltBomId).not.toBe('')
    const reparseJobId = reparseJob?.id || ''
    expect(reparseJobId).not.toBe('')
    created.bomFileIds.push(rebuiltBomId)

    // 来源文件是 JSON：不带版本标识与来源的话，新 BOM 的版本标识会退化成文件名（xxx.json）
    const payload = await getPayload({ config })
    const [rebuilt, original] = await Promise.all([
      payload.findByID({ collection: 'bom-files', id: rebuiltBomId, depth: 0, overrideAccess: true }),
      payload.findByID({ collection: 'bom-files', id: nodeJob.bomFileId, depth: 0, overrideAccess: true }),
    ])
    expect(rebuilt.versionLabel).toBe(nodeJob.versionLabel)
    expect(rebuilt.source).toBe('api-json')
    expect(rebuilt.parseStatus).toBe('completed')
    expect(rebuilt.rowCount).toBe(2)
    expect(original.versionLabel).toBe(nodeJob.versionLabel)
    expect(String(original.id)).not.toBe(rebuiltBomId)

    // 新 BOM 的第 1 行带着这条引用，原 BOM 上的引用原样留着；任务详情页列出带过来的行，点得回原 BOM
    const carried = await getDbPool().query<{ sub: string | null }>('SELECT sub_bom_id::text AS sub FROM bom_rows WHERE bom_file_id = $1 ORDER BY row_no LIMIT 1', [rebuiltBomId])
    expect(carried.rows[0]?.sub ?? '').toBe(subBomId)
    const kept = await getDbPool().query<{ sub: string | null }>('SELECT sub_bom_id::text AS sub FROM bom_rows WHERE bom_file_id = $1 ORDER BY row_no LIMIT 1', [nodeJob.bomFileId])
    expect(kept.rows[0]?.sub ?? '').toBe(subBomId)
    await page.goto(`${serverURL}/import-jobs/${reparseJobId}`)
    const panel = page.getByTestId('job-sub-bom-carry-panel')
    await expect(panel).toContainText('子 BOM 的引用')
    await expect(panel).toContainText('原 BOM 行上的子 BOM 引用带过来了 1 行')
    await expect(panel.getByRole('link', { name: nodeJob.versionLabel })).toHaveAttribute('href', `/bom/${nodeJob.bomFileId}`)
    // 英文界面：数量是 1，取单数的说法
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    await page.reload()
    await expect(panel).toContainText('Sub-BOM references')
    await expect(panel).toContainText('1 sub-BOM reference was carried over from the rows of the original BOM')
    await expect(panel.getByRole('link', { name: nodeJob.versionLabel })).toHaveAttribute('href', `/bom/${nodeJob.bomFileId}`)
  })
})
