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

type UsageReport = {
  timeZone: string
  today: string
  days: number
  quotaResetsAt: string
  limits: { rateLimitPerMinute: number; dailyConversionQuota: number | null }
  todayUsage: { requests: number; conversions: number; convertedRows: number; endpoints: Record<string, number> }
  history: Array<{ day: string }>
}

// v0.41.0 端到端（生产模式，真实 Worker 在跑）：开放 API 用量与每日转化额度。
// 后台签发密钥时设每日额度 → 额度用完的转化回 429（code、明细、Retry-After）→ GET /api/v1/usage 反映出来 →
// 异步转化受理即计数、重复提交不占额度 → 两套官方 SDK 对着运行中的应用把 getUsage 与额度超限的异常真实走一遍 →
// 后台密钥表显示每日额度与今日用量、用量面板按密钥汇总、就地调整额度并留审计、没有权限的账号改不了。
// 自建客户、两个账号与两把密钥；异步任务落库的记录按 ID 清理，全程零外网
test.describe('v0.41.0：开放 API 用量与每日转化额度', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = {
    userIds: [] as string[],
    customerIds: [] as string[],
    apiKeyIds: [] as string[],
    jobIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
  }
  let adminEmail = ''
  let engineerEmail = ''
  let customerCode = ''
  const rows = [{ refdes: 'C1', description: '贴片电容 100nF 0603', packageRaw: '0603', qty: 1 }]
  // 每日转化额度 2 的密钥：接口、SDK 与后台调整额度都用它
  let quotaKeyPlain = ''
  let quotaKeyId = ''
  let quotaKeyPrefix = ''
  // 在后台的签发表单里设额度 3 签出来的密钥：异步转化用它
  let uiKeyPlain = ''
  let uiKeyName = ''

  // 这几条用例按中文断言后台开放集成台上的文字。后台语言读 payload-lng（不设时随浏览器语言），在这里定成中文
  const signIn = async (page: import('@playwright/test').Page, email: string) => {
    await page.context().addCookies([{ name: 'payload-lng', value: 'zh', url: serverURL }])
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', email)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')
  }

  const readUsage = async (request: import('@playwright/test').APIRequestContext, plainTextKey: string, days = 3) => {
    const response = await request.get(`${serverURL}/api/v1/usage?days=${days}`, { headers: { Authorization: `Bearer ${plainTextKey}` } })
    expect(response.status(), await response.text()).toBe(200)
    return (await response.json()) as { success: boolean; data: UsageReport }
  }

  const convert = (request: import('@playwright/test').APIRequestContext, plainTextKey: string) =>
    request.post(`${serverURL}/api/v1/convert`, {
      headers: { Authorization: `Bearer ${plainTextKey}` },
      data: { customerCode, rows },
    })

  // 页面上的第一张表是密钥表（用量面板里还有一张按密钥的表，不限定就会同时匹配两行）
  const keyTableRow = (page: import('@playwright/test').Page, name: string) =>
    page.locator('table').first().locator('tbody tr', { hasText: name })

  test.beforeAll(async () => {
    const payload = await getPayload({ config })

    customerCode = `E2E-USAGE-${marker}`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 用量客户 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    created.customerIds.push(String(customer.id))

    for (const [slug, roleCode] of [
      ['admin', 'admin'],
      ['engineer', 'engineer'],
    ] as const) {
      const user = await payload.create({
        collection: 'users',
        data: {
          email: `e2e-usage-${marker}-${slug}@autobom.test`,
          username: `e2e_usage_${slug}_${marker}`,
          password: PASSWORD,
          role: await roleId(payload, roleCode),
          status: 'active',
          _verified: true,
        },
        overrideAccess: true,
      })
      created.userIds.push(String(user.id))
      if (slug === 'admin') adminEmail = String(user.email)
      else engineerEmail = String(user.email)
    }

    const adminActor = await payload.findByID({ collection: 'users', id: created.userIds[0]!, depth: 1, overrideAccess: true })
    const quotaKey = await createApiKey(payload, {
      name: `e2e-usage-key-${marker}`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: String(adminActor.id),
      rateLimitPerMinute: 300,
      dailyConversionQuota: 2,
      actor: adminActor as never,
    })
    created.apiKeyIds.push(quotaKey.id)
    quotaKeyId = quotaKey.id
    quotaKeyPlain = quotaKey.plainTextKey
    quotaKeyPrefix = quotaKey.keyPrefix
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    // 异步任务的来源文件与转化结果文件先记下来：stored_files 不级联，漏记会让收尾报错
    if (created.jobIds.length > 0) {
      const payload = await getPayload({ config })
      for (const jobId of created.jobIds) {
        const job = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 1, overrideAccess: true }).catch(() => null)
        const sourceFile = job?.sourceFile as { id?: string } | null | undefined
        if (sourceFile?.id) created.storedFileIds.push(String(sourceFile.id))
        const conversionFile = (job?.finalStats as { conversionFile?: string } | null | undefined)?.conversionFile
        if (conversionFile) created.storedFileIds.push(conversionFile)
      }
      // 任务跑出来的 BOM：用例中途失败时可能还没登记
      const produced = await pool.query<{ id: string }>('SELECT id FROM bom_files WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      for (const row of produced.rows) {
        if (!created.bomFileIds.includes(String(row.id))) created.bomFileIds.push(String(row.id))
      }
    }
    if (created.jobIds.length > 0) {
      await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...created.jobIds, ...created.bomFileIds]])
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      await pool.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [created.jobIds])
    }
    if (created.bomFileIds.length > 0) {
      const fileRows = await pool.query<{ file_id: string | null }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
      for (const row of fileRows.rows) if (row.file_id) created.storedFileIds.push(row.file_id)
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [created.bomFileIds])
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
    }
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      created.userIds,
      [...created.userIds, ...created.apiKeyIds, ...created.jobIds, ...created.bomFileIds],
    ])
    if (created.jobIds.length > 0) await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
    if (created.storedFileIds.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(created.storedFileIds)]])
    }
    if (created.apiKeyIds.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
    }
    if (created.userIds.length > 0) await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    if (created.customerIds.length > 0) await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
  })

  test('后台签发密钥时可以设每日转化额度；密钥表列出每日额度与今日用量', async ({ page }) => {
    await signIn(page, adminEmail)
    await page.goto(`${serverURL}/admin/integrations`)
    await expect(page.getByTestId('apikey-name-input')).toBeVisible()

    uiKeyName = `e2e-usage-ui-${marker}`
    await page.getByTestId('apikey-name-input').fill(uiKeyName)
    await page.getByTestId('apikey-daily-quota-input').fill('3')
    // 默认勾了 boms:read 与 materials:read；异步转化要落库，再勾上 boms:write
    await page.locator('label', { hasText: 'boms:write' }).locator('input').check()
    await page.getByTestId('apikey-issue-btn').click()
    await expect(page.getByTestId('issued-api-key-value')).toBeVisible()
    uiKeyPlain = (await page.getByTestId('issued-api-key-value').innerText()).trim()

    const payload = await getPayload({ config })
    const issued = await payload.find({ collection: 'api-keys', where: { name: { equals: uiKeyName } }, overrideAccess: true })
    expect(issued.docs).toHaveLength(1)
    const key = issued.docs[0] as { id: string; keyPrefix: string; dailyConversionQuota: number | null }
    expect(key.dailyConversionQuota).toBe(3)
    created.apiKeyIds.push(String(key.id))

    // 签发后表格刷新：新密钥这一行的每日额度是 3，今天还没用过
    const row = keyTableRow(page, uiKeyName)
    await expect(row).toBeVisible()
    await expect(row.locator('td').nth(4)).toHaveText('3')
    await expect(page.getByTestId(`apikey-usage-${key.keyPrefix}`)).toHaveText('今天还没有')
  })

  test('额度用完的转化回 429（code、明细、Retry-After），GET /api/v1/usage 反映出来；OpenAPI 列出了 /usage', async ({ request }) => {
    const spec = (await (await request.get(`${serverURL}/api/v1/openapi.json`)).json()) as { paths: Record<string, unknown> }
    expect(spec.paths['/usage']).toBeDefined()

    const before = await readUsage(request, quotaKeyPlain)
    expect(before.data.days).toBe(3)
    expect(before.data.history).toHaveLength(3)
    expect(before.data.limits.dailyConversionQuota).toBe(2)
    expect(before.data.timeZone).toBeTruthy()

    expect((await convert(request, quotaKeyPlain)).status()).toBe(200)
    expect((await convert(request, quotaKeyPlain)).status()).toBe(200)

    const exceeded = await convert(request, quotaKeyPlain)
    expect(exceeded.status()).toBe(429)
    const body = (await exceeded.json()) as {
      success: boolean
      message: string
      code: string
      details: { limit: number; used: number; day: string; timeZone: string; resetsAt: string; retryAfterSec: number }
    }
    expect(body.success).toBe(false)
    expect(body.code).toBe('quota_exceeded')
    expect(body.details.limit).toBe(2)
    expect(body.details.used).toBe(2)
    expect(body.details.retryAfterSec).toBeGreaterThan(0)
    expect(exceeded.headers()['retry-after']).toBe(String(body.details.retryAfterSec))

    const after = await readUsage(request, quotaKeyPlain)
    expect(after.data.todayUsage.conversions).toBe(2)
    expect(after.data.todayUsage.convertedRows).toBe(2)
    expect(after.data.todayUsage.endpoints['POST /api/v1/convert']).toBeGreaterThanOrEqual(3)
    // 被拒的那次也经过了鉴权：请求照记，额度不占
    expect(after.data.todayUsage.requests).toBeGreaterThanOrEqual(before.data.todayUsage.requests + 4)
  })

  test('幂等重放不占额度：异步 JSON、Odoo 同步落库、Excel 导入各受理一次，重复提交不占；用满之后回 429', async ({ request }) => {
    const headers = { Authorization: `Bearer ${uiKeyPlain}`, 'Idempotency-Key': `e2e-usage-async-${marker}` }
    const data = { customerCode, versionLabel: `e2e-usage-async-${marker}`, rows }

    const accepted = await request.post(`${serverURL}/api/v1/convert/async`, { headers, data })
    expect(accepted.status(), await accepted.text()).toBe(202)
    const acceptedBody = (await accepted.json()) as { data: { jobId: string } }
    created.jobIds.push(acceptedBody.data.jobId)

    const replay = await request.post(`${serverURL}/api/v1/convert/async`, { headers, data })
    expect(replay.status()).toBe(200)
    expect(((await replay.json()) as { duplicate: boolean }).duplicate).toBe(true)

    // Odoo 同步接口落库：同一个幂等键第二次是重放，返回同一份 BOM
    const odooHeaders = { Authorization: `Bearer ${uiKeyPlain}`, 'Idempotency-Key': `e2e-usage-odoo-${marker}` }
    const odooData = {
      customerCode,
      persist: true,
      bom: {
        bom_code: `E2E-USAGE-${marker}`,
        product_name: 'E2E mainboard',
        lines: [{ line_id: 501, description: '贴片电容 100nF 0603', product_qty: 1 }],
      },
    }
    const persisted = await request.post(`${serverURL}/api/v1/integrations/odoo/convert-bom`, { headers: odooHeaders, data: odooData })
    expect(persisted.status(), await persisted.text()).toBe(200)
    const persistedBody = (await persisted.json()) as { data: { bomFileId: string; idempotentReplay: boolean } }
    expect(persistedBody.data.idempotentReplay).toBe(false)
    created.bomFileIds.push(persistedBody.data.bomFileId)
    const replayOdoo = await request.post(`${serverURL}/api/v1/integrations/odoo/convert-bom`, { headers: odooHeaders, data: odooData })
    expect(replayOdoo.status()).toBe(200)
    expect(((await replayOdoo.json()) as { data: { bomFileId: string; idempotentReplay: boolean } }).data).toMatchObject({
      bomFileId: persistedBody.data.bomFileId,
      idempotentReplay: true,
    })

    // Excel 导入：同一个文件对同一客户第二次是重放，不创建新任务
    const buffer = await readFile(await makeFixtureBom())
    const multipart = {
      customerId: created.customerIds[0]!,
      file: {
        name: `e2e-usage-${marker}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      },
    }
    const imported = await request.post(`${serverURL}/api/v1/boms/import`, {
      headers: { Authorization: `Bearer ${uiKeyPlain}` },
      multipart,
    })
    expect(imported.status(), await imported.text()).toBe(202)
    const importedBody = (await imported.json()) as { data: { jobId: string; storedFileId: string } }
    created.jobIds.push(importedBody.data.jobId)
    created.storedFileIds.push(importedBody.data.storedFileId)
    // 导入接口判断重放的依据是「同一客户下同样内容的 BOM 已经落库」：等 Worker 把这次导入跑完再重放。
    // 任务还在排队时同一份文件会被当成新的导入——那时额度已满，会被拒
    await expect
      .poll(
        async () => {
          const job = await request.get(`${serverURL}/api/v1/jobs/${importedBody.data.jobId}`, { headers: { Authorization: `Bearer ${uiKeyPlain}` } })
          return ((await job.json()) as { data?: { status?: string } }).data?.status
        },
        { timeout: 150_000 },
      )
      .toBe('completed')
    const replayImport = await request.post(`${serverURL}/api/v1/boms/import`, {
      headers: { Authorization: `Bearer ${uiKeyPlain}` },
      multipart,
    })
    expect(replayImport.status()).toBe(200)
    expect(((await replayImport.json()) as { duplicate: boolean }).duplicate).toBe(true)

    const usage = await readUsage(request, uiKeyPlain)
    expect(usage.data.limits.dailyConversionQuota).toBe(3)
    expect(usage.data.todayUsage.conversions).toBe(3)
    expect(usage.data.todayUsage.endpoints['POST /api/v1/convert/async']).toBeGreaterThanOrEqual(2)
    expect(usage.data.todayUsage.endpoints['POST /api/v1/integrations/odoo/convert-bom']).toBe(2)
    expect(usage.data.todayUsage.endpoints['POST /api/v1/boms/import']).toBe(2)
    // 额度 3 已经用满：再受理一次会被拒
    const exceeded = await convert(request, uiKeyPlain)
    expect(exceeded.status()).toBe(429)
  })

  test('官方 Node SDK：getUsage 对得上；额度超限抛 AutoBOMQuotaExceededError，不自动重试', async () => {
    // SDK 若按 Retry-After（可能是几个小时）重试，这条用例会超时失败
    test.setTimeout(30_000)
    const sdk = await import('../../../../integrations/sdk/node/index')
    const client = new sdk.AutoBOMClient(serverURL, { apiKey: quotaKeyPlain })

    const usage = await client.getUsage({ days: 3 })
    expect(usage.days).toBe(3)
    expect(usage.history).toHaveLength(3)
    expect(usage.limits.dailyConversionQuota).toBe(2)
    expect(usage.todayUsage.conversions).toBe(2)
    expect(usage.quotaResetsAt).toMatch(/Z$/)

    let caught: unknown
    try {
      await client.convert({ customerCode, rows })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(sdk.AutoBOMQuotaExceededError)
    const quotaError = caught as InstanceType<typeof sdk.AutoBOMQuotaExceededError>
    expect(quotaError.status).toBe(429)
    expect(quotaError.limit).toBe(2)
    expect(quotaError.used).toBe(2)
    expect(quotaError.resetsAt).toBe(usage.quotaResetsAt)
    expect(quotaError.retryAfter).toBeGreaterThan(0)

    // v0.42.0：用量导出成 CSV（去掉 BOM 的文本、CRLF 换行，表头以 day 开头，最后一行是今天）
    const csv = await client.exportUsage({ days: 3 })
    expect(csv.startsWith('\uFEFF')).toBe(false)
    const lines = csv.split('\r\n')
    expect(lines[0]).toMatch(/^day,requests,conversions,converted_rows,rate_limited,denied(,|$)/)
    expect(lines).toHaveLength(5)
    expect(lines[3]?.startsWith(usage.today)).toBe(true)
  })

  test('官方 Python SDK：get_usage 与额度超限的异常（本机没有 Python 时跳过）', async () => {
    // CI 的 runner 自带 python3，Windows 上命令名是 python；脚本只用到标准库
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const script = fileURLToPath(new URL('../../../../integrations/sdk/python/tests/e2e_contract.py', import.meta.url))
    const result = spawnSync(python, ['-I', script], {
      timeout: 60_000,
      encoding: 'utf8',
      env: {
        ...process.env,
        AUTOBOM_USAGE_ONLY: '1',
        AUTOBOM_BASE_URL: serverURL,
        AUTOBOM_API_KEY: quotaKeyPlain,
        AUTOBOM_CUSTOMER_CODE: customerCode,
        AUTOBOM_QUOTA_LIMIT: '2',
      },
    })
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') {
      test.skip(true, '本机没有 Python，跳过 Python SDK 契约验证')
      return
    }
    expect(result.error, 'Python 进程应能正常结束').toBeUndefined()
    expect(result.status, `Python SDK 契约脚本失败（退出码 ${result.status}）：\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain('PY SDK USAGE CONTRACT OK')
  })

  test('后台密钥表与用量面板反映用量；就地调高额度后转化恢复，调整留审计', async ({ page, request }) => {
    await signIn(page, adminEmail)
    await page.goto(`${serverURL}/admin/integrations`)
    const row = keyTableRow(page, `e2e-usage-key-${marker}`)
    await expect(row).toBeVisible()
    // 列依次是名称、前缀、作用域、限流/分、每日额度、状态、最近使用、今日用量
    await expect(row.locator('td').nth(4)).toHaveText('2')
    await expect(page.getByTestId(`apikey-usage-${quotaKeyPrefix}`)).toContainText('/ 2 次转化')

    const panel = page.getByTestId('api-usage-panel')
    await expect(panel).toBeVisible()
    const panelRow = panel.locator('tbody tr', { hasText: quotaKeyPrefix })
    await expect(panelRow).toContainText(`e2e-usage-key-${marker}`)
    await expect(panelRow).toContainText('2 / 2')

    // 就地调整：额度改成 5
    await page.getByTestId(`apikey-quota-input-${quotaKeyId}`).fill('5')
    await page.getByTestId(`apikey-quota-save-${quotaKeyId}`).click()
    await expect(row.locator('td').nth(4)).toHaveText('5')

    expect((await readUsage(request, quotaKeyPlain)).data.limits.dailyConversionQuota).toBe(5)
    expect((await convert(request, quotaKeyPlain)).status()).toBe(200)

    const audit = await getDbPool().query<{ count: string }>(
      "SELECT count(*) FROM audit_logs WHERE action = 'update_api_key_quota' AND target_id = $1",
      [quotaKeyId],
    )
    expect(Number(audit.rows[0]?.count ?? 0)).toBeGreaterThanOrEqual(1)
  })

  test('没有「角色：管理」权限点的账号改不了额度', async ({ page }) => {
    await signIn(page, engineerEmail)
    const response = await page.request.patch(`${serverURL}/api/admin/api-keys/${quotaKeyId}`, {
      headers: { origin: serverURL, 'sec-fetch-site': 'same-origin' },
      data: { dailyConversionQuota: 99 },
    })
    expect(response.status()).toBe(403)
    // 用接口再读一次：额度仍是管理员改出来的 5
    const payload = await getPayload({ config })
    const key = await payload.findByID({ collection: 'api-keys', id: quotaKeyId, depth: 0, overrideAccess: true })
    expect(key.dailyConversionQuota).toBe(5)
  })
})
