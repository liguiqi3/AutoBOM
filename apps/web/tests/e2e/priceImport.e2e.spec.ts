import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const LIST_ROUTE = '/admin/collections/import-jobs'
const TEMPLATE_URL = `${serverURL}/api/admin/imports/template?type=price_import`
// 用接口带着登录会话发请求时要补来源与同站标记，会话才认
const sameOrigin = { origin: serverURL, 'sec-fetch-site': 'same-origin' }

// v0.44.0 端到端（生产模式，真实 Worker 在跑）：价格数据批量导入。
// 后台「导入任务」列表上方的数据导入栏里选「价格数据 Excel」→ 出现「下载模板」→ 把下载下来的模板填上数据 → 从同一个栏上传 →
// Worker 导入完成 → 任务详情里是一张按工作表分「新增 / 跳过 / 无效」的表，后台的价格表里出现导入的那张；
// 再经接口传一份带无效行的，详情页列出没有导入的行与原因；没有权限的账号上传不了、也拿不到模板，未登录一律 401。
// 自建客户、物料与两个账号；价格记录、暂存、任务与文件记录按 ID 清理，全程零外网

type JobRow = { id: string; status: string; source_file_id: string; final_stats: Record<string, unknown> | null }
type SheetCounts = { rows: number; total: number; committed: number; skipped: number; invalid: number }
type Summary = {
  total: number
  committed: number
  skipped: number
  invalid: number
  sheets: Record<'priceLists' | 'priceItems' | 'exchangeRates', SheetCounts>
  issues: { rowNo: number; field?: string; message: string }[]
  warnings: { sheet: string; rowNo: number; message: string }[]
}

test.describe('v0.44.0：价格数据批量导入', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = { userIds: [] as string[], customerIds: [] as string[], materialIds: [] as string[], jobIds: [] as string[] }
  const emails: Record<'engineer' | 'basic', string> = { engineer: '', basic: '' }
  const listCode = `E2E-PL-${marker}`
  const materialCode = `E2E-MAT-${marker}`
  // 汇率按「币种 + 生效日」认重：取两个很久以后的日子
  const rateDay = '2033-05-19'
  const secondRateDay = '2033-05-20'

  const signIn = async (page: import('@playwright/test').Page, email: string) => {
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', email)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')
  }

  // 等真实 Worker 把任务跑完，拿回任务那一行
  const waitJob = async (id: string) => {
    let row: JobRow | undefined
    await expect
      .poll(
        async () => {
          const found = await getDbPool().query<JobRow>('SELECT id, status, source_file_id, final_stats FROM import_jobs WHERE id = $1::uuid', [id])
          row = found.rows[0]
          return row?.status ?? ''
        },
        { timeout: 90_000, intervals: [500, 1000, 2000] },
      )
      .toBe('completed')
    return row!
  }
  const ratesOn = async (day: string) =>
    getDbPool().query<{ n: string }>(
      "SELECT count(*)::text AS n FROM exchange_rates WHERE currency::text = 'EUR' AND effective_on >= $1::date AND effective_on < ($1::date + interval '1 day')",
      [day],
    )

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `端到端价格导入客户 ${marker}`, code: `E2E-PI-${marker}`, status: 'active' },
      overrideAccess: true,
    })
    created.customerIds.push(String(customer.id))
    const material = await payload.create({
      collection: 'materials',
      data: { materialCode, normalizedName: `贴片电阻 10kΩ 1% 0603 ${marker}`, category: '贴片电阻', manufacturer: 'Yageo' },
      overrideAccess: true,
    })
    created.materialIds.push(String(material.id))
    for (const slug of ['engineer', 'basic'] as const) {
      const email = `e2e-price-${marker}-${slug}@autobom.test`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `e2e_price_${slug}_${marker}`, password: PASSWORD, role: await roleId(payload, slug === 'basic' ? 'user' : slug), status: 'active', _verified: true },
        overrideAccess: true,
      })
      created.userIds.push(String(user.id))
      emails[slug] = email
    }
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    if (created.jobIds.length > 0) {
      await pool.query('DELETE FROM staging_price_records WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      // 上传时登记的文件记录：先取出 ID 再删任务，再按 ID 删
      const stored = await pool.query<{ source_file_id: string }>('SELECT source_file_id FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
      await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
      const storedIds = stored.rows.map((row) => row.source_file_id).filter(Boolean)
      if (storedIds.length > 0) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
    }
    // 这张价格表与它下面的条目
    const lists = await pool.query<{ id: string }>('SELECT id FROM price_lists WHERE code = $1', [listCode])
    const listIds = lists.rows.map((row) => row.id)
    if (listIds.length > 0) {
      await pool.query('DELETE FROM price_items WHERE price_list_id = ANY($1::uuid[])', [listIds])
      await pool.query('DELETE FROM price_lists WHERE id = ANY($1::uuid[])', [listIds])
    }
    for (const day of [rateDay, secondRateDay]) {
      await pool.query(
        "DELETE FROM exchange_rates WHERE currency::text IN ('EUR', 'CNY') AND effective_on >= $1::date AND effective_on < ($1::date + interval '1 day')",
        [day],
      )
    }
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [created.userIds])
    if (created.userIds.length > 0) await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    if (created.materialIds.length > 0) await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
    if (created.customerIds.length > 0) await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
  })

  test('下载模板 → 填上数据 → 从数据导入栏上传 → Worker 导入完成 → 任务详情是分工作表的结果，价格表出现在后台', async ({ page }) => {
    test.setTimeout(180_000)
    await signIn(page, emails.engineer)
    // 后台语言读 payload-lng cookie：钉成中文，下面的文案按中文断言
    await page.context().addCookies([{ name: 'payload-lng', value: 'zh', url: serverURL }])
    await page.goto(`${serverURL}${LIST_ROUTE}`)
    const bar = page.locator('form.ab-upload')
    await expect(bar).toBeVisible()
    const templateLink = bar.locator('a[href="/api/admin/imports/template?type=price_import"]')
    // 模板链接跟着所选的类型走：默认选中的规则库没有模板
    await expect(templateLink).toHaveCount(0)
    await bar.locator('select[name="jobType"]').selectOption('price_import')
    await expect(templateLink).toHaveText('下载模板')

    const waiting = page.waitForEvent('download')
    await templateLink.click()
    const download = await waiting
    expect(download.suggestedFilename()).toBe('autobom-price_import-template.xlsx')
    const templatePath = await download.path()
    expect(templatePath).toBeTruthy()
    const template = new ExcelJS.Workbook()
    await template.xlsx.load(await readFile(templatePath!))
    expect(template.worksheets.map((sheet) => sheet.name)).toEqual(['价格表', '价格条目', '汇率', '说明'])

    // 模板填上数据：表头照抄下载下来的模板（导入器认的就是这些表头），示例行换成自己的。
    // 不在下载的工作簿上删行：ExcelJS 的 spliceRows 对稀疏行不可靠（第一次跑时示例行没删干净，被一起导了进去）
    const workbook = new ExcelJS.Workbook()
    for (const name of ['价格表', '价格条目', '汇率']) {
      const source = template.getWorksheet(name)!
      const sheet = workbook.addWorksheet(name)
      const headers = (source.getRow(1).values as unknown[]).slice(1).map((value) => (value == null ? '' : typeof value === 'object' ? String((value as { text?: unknown }).text ?? '') : String(value)))
      sheet.addRow(headers)
    }
    workbook.getWorksheet('价格表')!.addRow([listCode, '端到端导入的供应商价', '供应商价', '示例供应商', '', 'CNY', '2026-01-01', '', '启用', ''])
    workbook.getWorksheet('价格条目')!.addRow([listCode, materialCode, '', 'PCS', 100, 7, '2026-01-01', '', 1, 0.12, ''])
    workbook.getWorksheet('价格条目')!.addRow(['', '', '', '', '', '', '', '', 1000, 0.09, ''])
    workbook.getWorksheet('汇率')!.addRow(['EUR', 7.81, rateDay, ''])
    const filled = test.info().outputPath('prices.xlsx')
    await writeFile(filled, Buffer.from((await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer))

    await bar.locator('input[name="file"]').setInputFiles(filled)
    await bar.locator('button[type="submit"]').click()
    await expect(bar.locator('.ab__check-state')).toContainText('任务已入队')
    const pool = getDbPool()
    let job = await waitJob(
      (
        await pool.query<{ id: string }>(
          "SELECT id FROM import_jobs WHERE job_type = 'price_import' AND triggered_by_id = $1::uuid ORDER BY created_at DESC LIMIT 1",
          [created.userIds[0]],
        )
      ).rows[0]!.id,
    )
    created.jobIds.push(job.id)
    // 两张表里的三样记录（价格表、一条阶梯价、一天的汇率）都新增，没有跳过与无效
    expect(job.final_stats).toMatchObject({ total: 3, committed: 3, skipped: 0, invalid: 0 })
    const staged = await pool.query<{ status: string; n: string }>(
      'SELECT validation_status::text AS status, count(*)::text AS n FROM staging_price_records WHERE import_job_id = $1::uuid GROUP BY 1',
      [job.id],
    )
    expect(staged.rows).toEqual([{ status: 'committed', n: '4' }])
    const lists = await pool.query<{ id: string; source: string | null }>('SELECT id, source FROM price_lists WHERE code = $1', [listCode])
    expect(lists.rows).toHaveLength(1)
    // 阶梯价是一个数组字段（另有一张表），经 Payload 读
    const payload = await getPayload({ config })
    const itemDocs = await payload.find({ collection: 'price-items', where: { priceList: { equals: lists.rows[0]!.id } }, depth: 0, overrideAccess: true })
    expect(itemDocs.docs).toHaveLength(1)
    expect(
      (itemDocs.docs[0]!.tiers as Array<{ minQty: number; unitPrice: number }>).map((tier) => [tier.minQty, tier.unitPrice]),
    ).toEqual([
      [1, 0.12],
      [1000, 0.09],
    ])
    expect((await ratesOn(rateDay)).rows[0]!.n).toBe('1')

    // 任务详情：类型显示成「价格导入」，结果是一张按工作表分新增 / 跳过 / 无效的表（三张表加合计），不再让人读 JSON
    await page.goto(`${serverURL}${LIST_ROUTE}/${job.id}`)
    await expect(page.getByText('价格导入').first()).toBeVisible()
    const sheetRows = page.getByTestId('job-price-sheets').locator('tr')
    await expect(sheetRows).toHaveCount(4)
    await expect(sheetRows.nth(0)).toContainText('价格表')
    await expect(sheetRows.nth(1)).toContainText('价格条目')
    await expect(sheetRows.nth(2)).toContainText('汇率')
    await expect(sheetRows.nth(3)).toContainText('合计')
    await expect(page.getByTestId('job-price-issues')).toHaveCount(0)
    // 后台的价格表列表里找得到这张表
    await page.goto(`${serverURL}/admin/collections/price-lists?where[code][equals]=${encodeURIComponent(listCode)}`)
    await expect(page.getByText(listCode).first()).toBeVisible()

    // 再经接口传一份有问题的：已有的价格表被跳过，客户价没填客户编码、人民币不用填汇率都是无效——详情页逐行列出原因
    const again = new ExcelJS.Workbook()
    again.addWorksheet('价格表').addRows([
      ['编码', '名称', '类型', '供应商', '客户编码', '币种', '生效日期', '失效日期', '状态', '备注'],
      [listCode, '端到端导入的供应商价', '供应商价', '示例供应商', '', 'CNY', '2026-01-01', '', '启用', ''],
      [`E2E-PL-${marker}-C`, '没填客户编码的客户价', '客户价', '', '', 'CNY', '2026-01-01', '', '启用', ''],
    ])
    again.addWorksheet('汇率').addRows([
      ['币种', '汇率', '生效日期', '备注'],
      ['CNY', 1, secondRateDay, ''],
    ])
    const response = await page.request.post(`${serverURL}/api/admin/imports`, {
      headers: sameOrigin,
      multipart: { jobType: 'price_import', file: { name: `prices-${marker}-again.xlsx`, mimeType: XLSX_MIME, buffer: Buffer.from((await again.xlsx.writeBuffer()) as unknown as ArrayBuffer) } },
    })
    expect(response.status()).toBe(200)
    const accepted = (await response.json()) as { success: boolean; importJobId: string }
    expect(accepted.success).toBe(true)
    job = await waitJob(accepted.importJobId)
    created.jobIds.push(job.id)
    const summary = job.final_stats as unknown as Summary
    expect(summary).toMatchObject({ committed: 0, skipped: 1, invalid: 2 })
    // 没有导入的行里既有无效的，也有跳过的（已存在）
    expect(summary.issues).toHaveLength(3)
    await page.goto(`${serverURL}${LIST_ROUTE}/${job.id}`)
    // 合计那一行：新增 0、跳过 1、无效 2（最后一格）
    await expect(page.getByTestId('job-price-sheets').locator('tr').nth(3).locator('td').last()).toHaveText('2')
    const issues = page.getByTestId('job-price-issues').locator('li')
    await expect(issues).toHaveCount(3)
    await expect(issues.first()).toContainText('第 2 行')
    await expect(issues.first()).toContainText('已存在，未改动')
    await expect(issues.nth(1)).toContainText('第 3 行')
    await expect(issues.nth(1)).toContainText('客户编码')
    await expect(issues.nth(2)).toContainText('CNY 是基准币种，不用填汇率')
    // 「查看全部逐行结果」指向这次任务的暂存记录（查询串的写法与后台列表同步到地址栏的一致）
    const allRows = new URLSearchParams()
    allRows.append('where[importJob][equals]', job.id)
    await expect(page.getByRole('link', { name: '查看全部逐行结果' })).toHaveAttribute('href', `/admin/collections/staging-price-records?${allRows.toString()}`)
    expect((await ratesOn(rateDay)).rows[0]!.n).toBe('1')
  })

  // 带会话的接口请求一律用 page.request：测试夹具 request 的 Cookie 罐不跟界面登录同步（实测 401），page.request 与浏览器请求才带着会话
  test('有权限的账号经接口拿模板：是 xlsx 附件；没有模板的类型 404', async ({ page }) => {
    // 每条用例的浏览器上下文是新的：先登录，接口请求才带着会话
    await signIn(page, emails.engineer)
    const response = await page.request.get(TEMPLATE_URL, { headers: sameOrigin })
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('spreadsheetml')
    expect(response.headers()['content-disposition']).toContain('attachment')
    expect(Buffer.from(await response.body()).subarray(0, 2)).toEqual(Buffer.from([0x50, 0x4b]))
    const missing = await page.request.get(`${serverURL}/api/admin/imports/template?type=rule_import`, { headers: sameOrigin })
    expect(missing.status()).toBe(404)
  })

  test('没有权限的账号看不到导入栏，上传与下载模板都被拒绝；未登录一律 401', async ({ page, browser }) => {
    const body = { jobType: 'price_import', file: { name: 'prices.xlsx', mimeType: XLSX_MIME, buffer: Buffer.from('PK') } }
    await signIn(page, emails.basic)
    await page.goto(`${serverURL}${LIST_ROUTE}`)
    await expect(page.locator('form.ab-upload')).toHaveCount(0)
    expect((await page.request.post(`${serverURL}/api/admin/imports`, { headers: sameOrigin, multipart: body })).status()).toBe(403)
    expect((await page.request.get(TEMPLATE_URL, { headers: sameOrigin })).status()).toBe(403)

    const anonymous = await browser.newContext()
    try {
      expect((await anonymous.request.get(TEMPLATE_URL)).status()).toBe(401)
      expect((await anonymous.request.post(`${serverURL}/api/admin/imports`, { multipart: body })).status()).toBe(401)
    } finally {
      await anonymous.close()
    }
  })
})
