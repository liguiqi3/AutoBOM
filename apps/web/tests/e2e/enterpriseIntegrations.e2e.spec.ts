import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { createApiKey } from '../../src/modules/platform'
import config from '../../src/payload.config.js'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// v0.31.0 企业集成全链路端到端回归（生产模式）：
// 签发带全部作用域的 API Key → Headless API 落库转化一份 BOM → 该客户配置 Odoo / Jira / Confluence 三个 mock 连接 →
// BOM 详情页出现外部系统同步条与「一键同步全部」→ 点击后三个连接全部成功、追溯徽标可点击 →
// 同一动作通过 API（POST /api/v1/integrations/sync-all）也可用，且 OpenAPI 规范列出了新端点 →
// 官方 Node SDK 对着运行中的应用把每个方法真实调用一遍（SDK 的单测用的是替身 fetch，测不出请求体键名、响应形态这类契约问题）。
// 连接全部是 mock 模式，不访问任何外部网络；自建账号、客户、物料、连接、BOM 与导入任务，afterAll 按 ID 清理。
test.describe('v0.31.0：企业集成全链路（Headless 转化 → 外部系统一键同步）', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = {
    userIds: [] as string[],
    customerIds: [] as string[],
    materialIds: [] as string[],
    connectionIds: [] as string[],
    apiKeyIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
    jobIds: [] as string[],
    // 换版对比与两个上传文件的对比记录（Node SDK 契约那一条用例建的）
    sessionIds: [] as string[],
    // Node SDK 契约那一条用例经开放接口建的焊接板
    boardIds: [] as string[],
  }
  let apiKeyPlain = ''
  // 只带 boms:read 的密钥：看得了对比与记录，调不了取舍类的接口
  let readOnlyKeyPlain = ''
  let bomFileId = ''
  let userEmail = ''
  let auditorEmail = ''
  let customerCode = ''
  let customerId = ''
  let materialPn = ''
  // Node SDK 契约用例落库的两份 BOM，供 Python SDK 契约脚本做导出与 ECO 差异
  const sdkBomIds = { base: '', target: '' }

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const adminRole = await roleId(payload, 'admin')

    // 自建客户：三个连接都绑定到它，sync-all 只会同步到该客户的连接
    customerCode = `E2E-ENT-${marker}`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 集成客户 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    created.customerIds.push(customerId)

    materialPn = `E2E-ENT-${marker}-CAP`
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

    // 三个 mock 连接：零外网，同步结果仍会写入追溯台账
    const odoo = await payload.create({
      collection: 'integration-connections',
      data: { name: `E2E Odoo ${marker}`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo.local', customer: customer.id, isActive: true },
      overrideAccess: true,
    })
    const jira = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `E2E Jira ${marker}`,
        type: 'jira',
        mode: 'mock',
        baseUrl: 'mock://jira.local',
        config: { projectKey: 'E2E', issueType: 'Task' },
        customer: customer.id,
        isActive: true,
      },
      overrideAccess: true,
    })
    const confluence = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `E2E Confluence ${marker}`,
        type: 'confluence',
        mode: 'mock',
        baseUrl: 'mock://confluence.local',
        config: { spaceId: 'E2E' },
        customer: customer.id,
        isActive: true,
      },
      overrideAccess: true,
    })
    created.connectionIds.push(String(odoo.id), String(jira.id), String(confluence.id))

    // 管理员账号 + 绑定到它的 API Key（作用域覆盖转化与外部同步）
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `e2e-ent-${marker}-admin@autobom.test`,
        username: `e2e_ent_${marker}`,
        password: PASSWORD,
        role: adminRole,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.userIds.push(String(user.id))
    userEmail = String(user.email)

    // 审计角色账号：有 bom.read、没有 bom.export——看得到 BOM 详情页与追溯徽标，但不应看到往外部系统写的按钮
    const auditorRole = await roleId(payload, 'auditor')
    const auditor = await payload.create({
      collection: 'users',
      data: {
        email: `e2e-ent-${marker}-auditor@autobom.test`,
        username: `e2e_ent_aud_${marker}`,
        password: PASSWORD,
        role: auditorRole,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.userIds.push(String(auditor.id))
    auditorEmail = String(auditor.email)

    const adminActor = await payload.findByID({ collection: 'users', id: String(user.id), depth: 1, overrideAccess: true })
    const key = await createApiKey(payload, {
      name: `e2e-ent-key-${marker}`,
      scopes: ['boms:read', 'boms:write', 'materials:read', 'deliveries:write', 'reviews:write', 'files:write', 'solder:read', 'solder:write'],
      ownerId: String(user.id),
      allowedCustomers: [String(customer.id)],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    created.apiKeyIds.push(key.id)
    apiKeyPlain = key.plainTextKey
    const readOnly = await createApiKey(payload, {
      name: `e2e-ent-readonly-${marker}`,
      scopes: ['boms:read'],
      ownerId: String(user.id),
      allowedCustomers: [String(customer.id)],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    created.apiKeyIds.push(readOnly.id)
    readOnlyKeyPlain = readOnly.plainTextKey
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    // Python 契约脚本也会经开放接口建对比记录（save）与焊接板：它建的记录没记在 created.sessionIds 里——
    // 按本次用例的账号把残留的对比记录（连同左右文件）收进来一起清，文件库里的记录在删账号之前按上传人一并收
    if (created.userIds.length > 0) {
      const extraSessions = await pool.query<{ id: string; left_file_id: string | null; right_file_id: string | null }>(
        'SELECT id, left_file_id, right_file_id FROM compare_sessions WHERE created_by_id = ANY($1::uuid[])',
        [created.userIds],
      )
      for (const row of extraSessions.rows) {
        if (!created.sessionIds.includes(row.id)) created.sessionIds.push(row.id)
        if (row.left_file_id && !created.storedFileIds.includes(row.left_file_id)) created.storedFileIds.push(row.left_file_id)
        if (row.right_file_id && !created.storedFileIds.includes(row.right_file_id)) created.storedFileIds.push(row.right_file_id)
      }
    }
    if (created.sessionIds.length > 0) {
      // 两个上传文件存成的对比记录（Node SDK 契约那一条）：左右文件也在文件库里，记下来一起清
      const sessionFiles = await pool.query<{ left_file_id: string | null; right_file_id: string | null }>(
        'SELECT left_file_id, right_file_id FROM compare_sessions WHERE id = ANY($1::uuid[])',
        [created.sessionIds],
      )
      for (const row of sessionFiles.rows) {
        if (row.left_file_id) created.storedFileIds.push(row.left_file_id)
        if (row.right_file_id) created.storedFileIds.push(row.right_file_id)
      }
      await pool.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [created.sessionIds])
      await pool.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [created.sessionIds])
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [created.sessionIds])
    }
    if (created.boardIds.length > 0) {
      // Node SDK 契约那一条的焊接板：用例里已经经接口删掉的这里查不到；没删成的兜底删掉，板子的 stored-files 记录一并清
      const boardRows = await pool.query<{ pcbdata_file_id: string | null }>('SELECT pcbdata_file_id FROM solder_boards WHERE id = ANY($1::uuid[])', [created.boardIds])
      for (const row of boardRows.rows) if (row.pcbdata_file_id) created.storedFileIds.push(row.pcbdata_file_id)
      const relRows = await pool.query<{ stored_files_id: string | null }>('SELECT stored_files_id FROM solder_boards_rels WHERE parent_id = ANY($1::uuid[])', [created.boardIds])
      for (const row of relRows.rows) if (row.stored_files_id) created.storedFileIds.push(row.stored_files_id)
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [created.boardIds])
      await pool.query('DELETE FROM solder_progress WHERE board_id = ANY($1::uuid[])', [created.boardIds])
      await pool.query('DELETE FROM solder_boards WHERE id = ANY($1::uuid[])', [created.boardIds])
    }
    if (created.bomFileIds.length > 0) {
      // 导入完成会给上传人与复核人发站内通知：按目标 ID 清掉本次用例 BOM 对应的通知，再删业务记录
      await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [created.bomFileIds])
      await pool.query('DELETE FROM external_links WHERE local_id = ANY($1::text[])', [created.bomFileIds])
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [created.bomFileIds])
      // 对比记录上逐行取舍写出的复核结论
      await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [created.bomFileIds])
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      const sfRows = await pool.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
      for (const r of sfRows.rows) if (r.file_id) created.storedFileIds.push(r.file_id)
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
    }
    if (created.jobIds.length > 0) {
      // SDK 用例经 /api/v1/boms/import 建的导入任务：暂存行 → 外箱行（先查出 ID）→ 任务本身
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      const outboxRows = await pool.query<{ id: string }>(
        "SELECT id FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])",
        [created.jobIds],
      )
      const outboxIds = outboxRows.rows.map((r) => r.id)
      if (outboxIds.length > 0) await pool.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [outboxIds])
      await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
    }
    if (created.userIds.length > 0) {
      const leftoverFiles = await pool.query<{ id: string }>('SELECT id FROM stored_files WHERE uploaded_by_id = ANY($1::uuid[])', [created.userIds])
      for (const row of leftoverFiles.rows) if (!created.storedFileIds.includes(row.id)) created.storedFileIds.push(row.id)
    }
    if (created.storedFileIds.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.storedFileIds])
    }
    if (created.connectionIds.length > 0) {
      await pool.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[])', [created.connectionIds])
      await pool.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connectionIds])
    }
    if (created.apiKeyIds.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
    }
    if (created.materialIds.length > 0) {
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
    }
    if (created.userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created.userIds, created.userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    }
    if (created.customerIds.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
    }
  })

  test('Headless API 落库转化 BOM，OpenAPI 规范列出导入与一键同步端点', async ({ request }) => {
    const specRes = await request.get(`${serverURL}/api/v1/openapi.json`)
    expect(specRes.status()).toBe(200)
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> }
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.paths['/boms/import']).toBeDefined()
    expect(spec.paths['/integrations/sync-all']).toBeDefined()

    const customerId = created.customerIds[0]
    const res = await request.post(`${serverURL}/api/v1/convert`, {
      headers: { Authorization: `Bearer ${apiKeyPlain}`, 'Idempotency-Key': `e2e-ent-${marker}` },
      data: {
        customerId,
        versionLabel: `e2e-ent-${marker}.xlsx`,
        persist: true,
        rows: [
          { refdes: 'C1', manufacturerPN: `E2E-ENT-${marker}-CAP`, description: '贴片电容 100nF', packageRaw: '0603', qty: 1 },
        ],
      },
    })
    // 首次落库转化创建资源，返回 201 Created
    expect(res.status(), await res.text()).toBe(201)
    const body = (await res.json()) as { data: { bomFileId: string; persisted: boolean; rows: Array<{ matched: boolean }> } }
    expect(body.data.persisted).toBe(true)
    expect(body.data.rows[0]?.matched).toBe(true)
    bomFileId = body.data.bomFileId
    created.bomFileIds.push(bomFileId)
  })

  test('BOM 详情页出现外部系统同步条，「一键同步全部」把三个 mock 连接全部同步成功并显示追溯徽标', async ({ page }) => {
    test.skip(!bomFileId, '上一步没有生成 BOM')

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', userEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    await page.goto(`${serverURL}/bom/${bomFileId}`)
    const bar = page.getByTestId('bom-external-sync-bar')
    await expect(bar).toBeVisible()
    await expect(bar.getByRole('button', { name: /一键同步全部/ })).toBeVisible()

    await bar.getByRole('button', { name: /一键同步全部/ }).click()
    await expect(page.getByRole('status').filter({ hasText: '一键同步完成：成功 3 / 3' })).toBeVisible({ timeout: 30_000 })

    // 同步完成后追溯徽标出现并可点击（mock 模式下也有可点的地址）
    await expect(bar.getByRole('link', { name: /JIRA: E2E-/ })).toBeVisible()
    await expect(bar.getByRole('link', { name: /CONFLUENCE: mock-conf-/ })).toBeVisible()
    await expect(bar.getByRole('link', { name: /ODOO: mock-odoo-bom-/ })).toBeVisible()
  })

  test('没有 bom.export 的账号（审计角色）看得到同步条与追溯徽标，但没有往外部系统写的按钮', async ({ page }) => {
    test.skip(!bomFileId, '上一步没有生成 BOM')

    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', auditorEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL((url) => !url.pathname.startsWith('/login'))

    await page.goto(`${serverURL}/bom/${bomFileId}`)
    const bar = page.getByTestId('bom-external-sync-bar')
    await expect(bar).toBeVisible()
    // 追溯徽标是只读信息，照常显示；服务端对三个连接器都校验 bom.export，界面上也就不给出这些按钮
    await expect(bar.getByRole('link', { name: /JIRA: E2E-/ })).toBeVisible()
    await expect(bar.getByRole('button')).toHaveCount(0)
    // Odoo CSV 是读取接口（bom.read 即可），仍然可用
    await expect(bar.getByRole('link', { name: /Odoo CSV/ })).toBeVisible()
  })

  test('同一动作通过 API 可用：POST /api/v1/integrations/sync-all 三个连接全部成功', async ({ request }) => {
    test.skip(!bomFileId, '前序步骤没有生成 BOM')
    const res = await request.post(`${serverURL}/api/v1/integrations/sync-all`, {
      headers: { Authorization: `Bearer ${apiKeyPlain}` },
      data: { bomFileId },
    })
    expect(res.status(), await res.text()).toBe(200)
    const body = (await res.json()) as {
      data: { total: number; succeeded: number; failed: number; results: Array<{ provider: string; ok: boolean }> }
    }
    expect(body.data.total).toBe(3)
    expect(body.data.succeeded).toBe(3)
    expect(body.data.failed).toBe(0)
    expect(body.data.results.map((r) => r.provider).sort()).toEqual(['confluence', 'jira', 'odoo'])
    // Confluence 是增量更新：第二次同步版本号应为 2
    const confluence = body.data.results.find((r) => r.provider === 'confluence') as unknown as { detail: { pageVersion: number } }
    expect(confluence.detail.pageVersion).toBe(2)
  })

  test('官方 Node SDK 对运行中的应用逐方法验证契约（认证、转化、批量匹配、Excel 异步导入、导出、外部同步、ECO 差异、对比取舍、文件库、直接对比与 BOM 焊接）', async () => {
    test.skip(!bomFileId, '前序步骤没有生成 BOM')
    // 含一次真实的 Excel 导入（排队 → Worker 导入并匹配 → 完成），给足时间
    test.setTimeout(300_000)

    // SDK 源码在仓库根的 integrations/sdk/node（与 apps/web 互不依赖）；动态导入把解析问题限制在这一条用例里
    const sdk = await import('../../../../integrations/sdk/node/index')
    const client = new sdk.AutoBOMClient(serverURL, { apiKey: apiKeyPlain })
    const [odooConnId, jiraConnId, confluenceConnId] = created.connectionIds
    const asObj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
    const asArr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

    // 0. 规范
    const spec = await client.openapi()
    expect(spec.paths).toHaveProperty('/boms/import')

    // 1. 实时转化（无状态）与批量元器件匹配
    const realtime = asObj(
      await client.convert({
        customerCode,
        rows: [{ refdes: 'C1', manufacturerPN: materialPn, description: '贴片电容 100nF', packageRaw: '0603', qty: 1 }],
      }),
    )
    expect(realtime.persisted).toBe(false)
    expect(asObj(asArr(realtime.rows)[0]).matched).toBe(true)
    const matched = asArr(await client.matchMaterials([{ manufacturerPN: materialPn, packageRaw: '0603' }]))
    expect(matched).toHaveLength(1)

    // 2. 落库转化 + 幂等重放：同一幂等键返回同一份 BOM，不重复建
    const persistOptions = {
      customerId,
      versionLabel: `e2e-sdk-${marker}.xlsx`,
      persist: true,
      idempotencyKey: `e2e-sdk-${marker}`,
      rows: [{ refdes: 'C1,C2', manufacturerPN: materialPn, qty: 2 }],
    }
    const persisted = asObj(await client.convert(persistOptions))
    expect(persisted.persisted).toBe(true)
    expect(persisted.bomFileId).toBeTruthy()
    sdkBomIds.base = String(persisted.bomFileId)
    created.bomFileIds.push(sdkBomIds.base)
    const replay = asObj(await client.convert(persistOptions))
    expect(replay.idempotentReplay).toBe(true)
    expect(replay.bomFileId).toBe(persisted.bomFileId)

    // 3. Excel 异步导入 → 轮询到完成 → 用任务返回的 bomFileId 导出（CSV 文本与 JSON 两种形态）
    const data = await readFile(await makeFixtureBom())
    const job = asObj(await client.importExcel({ name: `e2e-sdk-${marker}.xlsx`, data }, { customerCode }))
    expect(job.jobId).toBeTruthy()
    created.jobIds.push(String(job.jobId))
    const queued = asObj(await client.getJob(String(job.jobId)))
    expect(queued.id).toBe(job.jobId)
    const done = asObj(await client.waitForJob(String(job.jobId), { timeoutMs: 150_000, pollIntervalMs: 1_000 }))
    expect(done.status).toBe('completed')
    expect(done.bomFileId).toBeTruthy()
    sdkBomIds.target = String(done.bomFileId)
    created.bomFileIds.push(sdkBomIds.target)
    const csv = await client.exportBom(String(done.bomFileId), { format: 'odoo_csv' })
    expect(typeof csv).toBe('string')
    expect(csv).toContain('product_tmpl_id/default_code')
    const exported = asObj(await client.exportBom(String(persisted.bomFileId), { format: 'json' }))
    expect(exported.bomFileId).toBe(persisted.bomFileId)

    // 4. 外部系统：一键联动与单个连接
    const summary = await client.syncAll(String(persisted.bomFileId))
    expect(summary).toMatchObject({ total: 3, succeeded: 3, failed: 0 })
    const pushed = asObj(await client.pushToOdoo(odooConnId!, String(persisted.bomFileId)))
    // 上一步 syncAll 已经推送过：连接器按连接幂等，这次是原地更新而不是新建
    expect(pushed.externalBomId).toContain('mock-odoo-bom-')
    expect(pushed.action).toBe('updated')
    const issue = asObj(await client.createJiraIssue(jiraConnId!, String(persisted.bomFileId)))
    expect(issue.issueKey).toMatch(/^E2E-\d+$/)
    expect(issue.action).toBe('updated')
    // 上一步 syncAll 已经为这份 BOM 发布过一次（v1），单独再发布是原地增量更新：版本号应为 2
    const page = asObj(await client.publishToConfluence(confluenceConnId!, String(persisted.bomFileId)))
    expect(page.pageVersion).toBe(2)

    // 5. Odoo 一步式转化（BOM 放在请求体的 bom 字段）与两版 BOM 的 ECO 差异
    const odooConverted = asObj(
      await client.convertOdooBom(
        {
          bom_code: `E2E-SDK-${marker}`,
          product_name: 'SDK Mainboard',
          lines: [{ product_code: '', manufacturer_pn: materialPn, description: '贴片电容 100nF', product_qty: 2 }],
        },
        { customerCode },
      ),
    )
    expect(asArr(asObj(odooConverted.odooBom).bom_line_ids)).toHaveLength(1)
    const eco = asObj(await client.ecoDiff(String(persisted.bomFileId), String(done.bomFileId)))
    expect(asArr(eco.ecoChangeLines).length).toBeGreaterThan(0)

    // 6. 换版对比与取舍（AutoBOM v2.21.0+）：对比 → 整批沿用（连对比记录一起回）→ 建记录回的是同一条 →
    //    逐行取舍 → 撤销 → 没定完不能定稿；只读的密钥看得了、取舍不了
    const compared = asObj(await client.compareBomVersions(sdkBomIds.base, sdkBomIds.target))
    const comparedRows = asArr(compared.rows).map(asObj)
    expect(comparedRows.length).toBeGreaterThan(0)
    expect(comparedRows.every((row) => String(row.rowKey).length > 0)).toBe(true)
    const carried = asObj(await client.carryOverReviews(sdkBomIds.target, sdkBomIds.base))
    expect(typeof asObj(carried.carryOver).carriedCount).toBe('number')
    const carriedSession = asObj(carried.session)
    expect(String(carriedSession.id)).toMatch(/^[0-9a-f-]{36}$/)
    created.sessionIds.push(String(carriedSession.id))
    const opened = asObj(await client.createCompareSession(sdkBomIds.base, sdkBomIds.target))
    expect(asObj(opened.session).id).toBe(carriedSession.id)
    expect(asArr(asObj(opened.report).rows)).toHaveLength(comparedRows.length)
    const listed = await client.listCompareSessions({ baseBomId: sdkBomIds.base, targetBomId: sdkBomIds.target })
    expect(listed.data.map((item) => asObj(item).id)).toEqual([carriedSession.id])
    expect(asObj(await client.getCompareSession(String(carriedSession.id))).id).toBe(carriedSession.id)
    // 新增的行「保留原始」= 新版里不要它（按忽略处理），不需要候选
    const addedRowKey = String(comparedRows.find((row) => row.kind === 'added')?.rowKey)
    expect(addedRowKey.length).toBeGreaterThan(0)
    const decided = asObj(await client.decideCompareRow(String(carriedSession.id), addedRowKey, 'keep'))
    const decision = asObj(asObj(decided.decisions)[addedRowKey])
    expect(String(decision.id).length).toBeGreaterThan(0)
    const reverted = asObj(await client.revertCompareDecision(String(carriedSession.id), String(decision.id)))
    expect(asArr(reverted.history).map((item) => asObj(item).choice)[0]).toBe('revert')
    // 应定的行还没定完：定稿回 422（普通 AutoBOMError，不是认证错误）
    await expect(client.finalizeCompareSession(String(carriedSession.id))).rejects.toMatchObject({ status: 422 })
    const reader = new sdk.AutoBOMClient(serverURL, { apiKey: readOnlyKeyPlain })
    expect(asArr(asObj(await reader.compareBomVersions(sdkBomIds.base, sdkBomIds.target)).rows)).toHaveLength(comparedRows.length)
    await expect(reader.finalizeCompareSession(String(carriedSession.id))).rejects.toBeInstanceOf(sdk.AutoBOMAuthError)

    // 7. 服务端真实的 401 映射为 AutoBOMAuthError
    const invalid = new sdk.AutoBOMClient(serverURL, { apiKey: 'abk_live_invalid_key_for_e2e' })
    await expect(invalid.getJob(String(job.jobId))).rejects.toBeInstanceOf(sdk.AutoBOMAuthError)

    // 8. 文件库与两个上传文件的直接对比（v2.28.0+）：清单筛选 → 元数据 → 下载原件 → 仍被 BOM 引用的删不掉（422）；
    //    直接对比（JSON / xlsx）、save=1 存成对比记录、记录的 Excel 导出与按批撤销（这一批没有可撤销的取舍时 422）
    const listedFiles = await client.listFiles({ kind: 'bom', q: `e2e-sdk-${marker}` })
    expect(asArr(listedFiles.data).length).toBeGreaterThan(0)
    expect(Number(asObj(listedFiles.pagination).totalDocs)).toBeGreaterThan(0)
    const importedFile = asArr(listedFiles.data)
      .map(asObj)
      .find((item) => asArr(asObj(item.references).boms).some((bom) => asObj(bom).id === sdkBomIds.target))
    expect(importedFile, '文件库清单里应有导入的那份 BOM 的原始文件').toBeTruthy()
    const fileMeta = await client.getStoredFile(String(importedFile!.id))
    expect(fileMeta.filename).toBe(importedFile!.filename)
    expect(fileMeta.status).toBe('referenced')
    const fileBytes = await client.downloadStoredFile(String(importedFile!.id))
    expect(fileBytes.data.byteLength).toBeGreaterThan(0)
    expect(fileBytes.filename).toContain(`e2e-sdk-${marker}`)
    await expect(client.deleteStoredFile(String(importedFile!.id))).rejects.toMatchObject({ status: 422 })
    const compareInputs = [
      { name: `left-${marker}.xlsx`, data },
      { name: `right-${marker}.xlsx`, data },
    ] as const
    const comparedFiles = asObj(await client.compareBomFiles(compareInputs[0], compareInputs[1]))
    expect(comparedFiles.left).toBeTruthy()
    expect(comparedFiles.right).toBeTruthy()
    expect(asObj(comparedFiles.diff).summary).toBeTruthy()
    expect(comparedFiles.sessionId).toBeUndefined()
    const comparedXlsx = (await client.compareBomFiles(compareInputs[0], compareInputs[1], { format: 'xlsx' })) as Uint8Array
    expect(comparedXlsx.byteLength).toBeGreaterThan(0)
    const savedCompare = asObj(await client.compareBomFiles(compareInputs[0], compareInputs[1], { save: true }))
    const filesSessionId = String(savedCompare.sessionId ?? '')
    expect(filesSessionId).toMatch(/^[0-9a-f-]{36}$/)
    created.sessionIds.push(filesSessionId)
    expect(asObj(savedCompare.session).kind).toBe('files')
    const sessionExport = await client.exportCompareSession(filesSessionId)
    expect(sessionExport.data.byteLength).toBeGreaterThan(0)
    expect(sessionExport.filename.length).toBeGreaterThan(0)
    // 按批撤销：挂在一个复核批次上的取舍逐条追加「撤销」；这一条取舍直接建在记录上（页面与接口写出的批次取舍带的是同一个字段）
    const payloadForSdk = await getPayload({ config })
    await payloadForSdk.create({
      collection: 'compare-decisions',
      data: {
        session: filesSessionId,
        rowKey: `${filesSessionId}-extra`,
        rowKind: 'changed',
        choice: 'accept',
        origin: 'batch',
        reviewBatchId: `e2e-sdk-batch-${marker}`,
        customer: customerId,
        createdBy: created.userIds[0],
      },
      overrideAccess: true,
    })
    const revoked = asObj(await client.revokeCompareDecisionBatch(filesSessionId, `e2e-sdk-batch-${marker}`))
    expect(revoked.revokedCount).toBe(1)
    expect(asObj(revoked.session).id).toBe(filesSessionId)
    await expect(client.revokeCompareDecisionBatch(filesSessionId, `e2e-sdk-batch-${marker}`)).rejects.toMatchObject({ status: 422 })

    // 9. BOM 焊接（v2.28.0+）：建板（multipart 贴装坐标真解析）→ 列表搜标题 → 详情 → 视图数据 → 进度整行覆盖 →
    //    嵌入令牌 → 删板（自己建的，回 id）→ 再取按 404 回
    const placements = 'Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,10,0,Top,0,10k\nC1,20,5,Bottom,90,100n\n'
    const boardTitle = `e2e-sdk-board-${marker}`
    const board = asObj(await client.createSolderBoard({ placements: [{ name: 'pnp.csv', data: placements }], title: boardTitle, customerId }))
    const boardId = String(board.id ?? '')
    expect(boardId).toMatch(/^[0-9a-f-]{36}$/)
    created.boardIds.push(boardId)
    // 板子的原始文件与 pcbdata 都是 stored-files 的记录（接口删板只删板子与进度、不删对象）：删板之前记下编号，afterAll 按 ID 清记录
    const pool = getDbPool()
    const boardRows = await pool.query<{ pcbdata_file_id: string | null }>('SELECT pcbdata_file_id FROM solder_boards WHERE id = $1', [boardId])
    for (const row of boardRows.rows) if (row.pcbdata_file_id) created.storedFileIds.push(row.pcbdata_file_id)
    const relRows = await pool.query<{ stored_files_id: string | null }>('SELECT stored_files_id FROM solder_boards_rels WHERE parent_id = $1', [boardId])
    for (const row of relRows.rows) if (row.stored_files_id) created.storedFileIds.push(row.stored_files_id)
    const listedBoards = await client.listSolderBoards({ q: boardTitle })
    expect(asArr(listedBoards.data).map((item) => asObj(item).id)).toContain(boardId)
    const boardDetail = await client.getSolderBoard(boardId)
    expect(boardDetail.id).toBe(boardId)
    expect(boardDetail.stats.components).toBe(2)
    expect(boardDetail.refs).toEqual(expect.arrayContaining(['R1', 'C1']))
    const pcbdata = asObj(await client.getSolderBoardPcbdata(boardId))
    expect(asArr(pcbdata.footprints)).toHaveLength(2)
    expect(await client.getSolderProgress(boardId)).toEqual([])
    expect(await client.putSolderProgress(boardId, ['R1', 'NOPE'])).toEqual(['R1'])
    expect(await client.getSolderProgress(boardId)).toEqual(['R1'])
    const embedToken = await client.createSolderEmbedToken(boardId, { hours: 24 })
    expect(embedToken.token.length).toBeGreaterThan(0)
    expect(embedToken.url).toContain(`/embed/solder/${boardId}`)
    expect(new Date(embedToken.expiresAt).getTime()).toBeGreaterThan(Date.now())
    expect(asObj(await client.deleteSolderBoard(boardId)).id).toBe(boardId)
    await expect(client.getSolderBoard(boardId)).rejects.toMatchObject({ status: 404 })
  })

  test('官方 Python SDK 对运行中的应用验证契约（本机没有 Python 时跳过）', async () => {
    test.skip(!sdkBomIds.base || !sdkBomIds.target, '前序步骤没有生成 BOM')
    // CI 的 runner 自带 python3，Windows 上命令名是 python；脚本只用到标准库，不需要安装任何包
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const script = fileURLToPath(new URL('../../../../integrations/sdk/python/tests/e2e_contract.py', import.meta.url))
    const result = spawnSync(python, ['-I', script], {
      timeout: 90_000,
      encoding: 'utf8',
      env: {
        ...process.env,
        AUTOBOM_BASE_URL: serverURL,
        AUTOBOM_API_KEY: apiKeyPlain,
        AUTOBOM_CUSTOMER_CODE: customerCode,
        AUTOBOM_CUSTOMER_ID: customerId,
        AUTOBOM_BASE_BOM_ID: sdkBomIds.base,
        AUTOBOM_TARGET_BOM_ID: sdkBomIds.target,
      },
    })
    // 可执行文件不存在（ENOENT）说明这台机器上没有 Python：跳过而不是判失败；其它情况必须是退出码 0 且打印了成功标记
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') {
      test.skip(true, '本机没有 Python，跳过 Python SDK 契约验证')
      return
    }
    expect(result.error, 'Python 进程应能正常结束').toBeUndefined()
    expect(result.status, `Python SDK 契约脚本失败（退出码 ${result.status}）：\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain('PY SDK CONTRACT OK')
  })
})
