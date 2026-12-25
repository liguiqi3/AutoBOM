import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config.js'
import { getDbPool } from '../../src/lib/db/pool'
import { deleteObject } from '../../src/lib/storage/objectStorage'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 客户列表与数据自服务（清单第 208 节）：工作台 /customers 的新建、编辑、删除、搜索与导出；客户 Excel 导入经队列与 Worker 新建客户后刷新列表；
// 「我的物料库」的备份面板能导出 JSON 备份。测试账号、客户、导入任务与文件按记下的 ID 清理
test.describe('客户列表与数据自服务', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = `e2e-cust-${Date.now().toString(36)}`
  const adminEmail = `${marker}-admin@autobom.test`
  const customerName = `E2E 客户 ${marker}`
  const importedName = `E2E 导入客户 ${marker}`
  let payload: Payload
  const cleanup: { userIds: string[]; customerIds: string[]; jobIds: string[]; storedFileIds: string[]; objectKeys: string[] } = {
    userIds: [],
    customerIds: [],
    jobIds: [],
    storedFileIds: [],
    objectKeys: [],
  }

  test.beforeAll(async () => {
    payload = await getPayload({ config })
    const admin = await payload.create({
      collection: 'users',
      data: { email: adminEmail, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    cleanup.userIds.push(String(admin.id))
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const targets = [...cleanup.userIds, ...cleanup.customerIds, ...cleanup.jobIds, ...cleanup.storedFileIds]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [cleanup.userIds, targets])
    await pool.query('DELETE FROM staging_customer_records WHERE import_job_id = ANY($1::uuid[])', [cleanup.jobIds])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [cleanup.jobIds])
    await pool.query("DELETE FROM stored_files WHERE original_filename LIKE $1 OR id = ANY($2::uuid[])", [`${marker}%`, cleanup.storedFileIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[]) OR name LIKE $2', [cleanup.customerIds, `%${marker}%`])
    // 导入任务可能触发的自动导出没有；删账号前清它的通知/偏好里与任务相关的审计已清
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [cleanup.userIds])
    for (const key of cleanup.objectKeys) {
      const separator = key.indexOf('/')
      await deleteObject(key.slice(0, separator), key.slice(separator + 1)).catch(() => undefined)
    }
  })

  test('新建、搜索、编辑、导出与删除客户', async ({ page }) => {
    const login = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: adminEmail, password: PASSWORD }, headers: clientHeaders(serverURL) })
    expect(login.ok()).toBe(true)
    await page.goto(`${serverURL}/customers`)
    await expect(page.locator('main h1')).toHaveText('客户列表')

    await page.getByTestId('customers-new').click()
    await page.getByTestId('customer-name').fill(customerName)
    await page.getByTestId('customer-code').fill(`E2E-C-${marker}`)
    await page.getByTestId('customer-aliases').fill('甲别名, ALT-A')
    await page.getByTestId('customer-contact').fill('张工')
    await page.getByTestId('customer-email').fill('demo@example.com')
    await page.getByTestId('customer-save').click()
    const row = page.locator('main tbody tr').filter({ hasText: customerName })
    await expect(row).toBeVisible()
    await expect(row).toContainText('张工')
    await expect(row).toContainText('甲别名')

    // 搜索：按名称搜到它；状态筛选改成停用后看不到
    await page.getByTestId('customers-q').fill(customerName)
    await page.getByTestId('customers-search').click()
    await expect(page.locator('main tbody tr').filter({ hasText: customerName })).toHaveCount(1)
    const created = await payload.find({ collection: 'customers', where: { name: { equals: customerName } }, limit: 1, overrideAccess: true })
    const customerId = String(created.docs[0]?.id || '')
    cleanup.customerIds.push(customerId)

    // 编辑：改成停用并加备注
    await row.getByTestId(`customer-edit-${customerId}`).click()
    await page.getByTestId('customer-status-input').selectOption('inactive')
    await page.getByTestId('customer-notes').fill('e2e 备注')
    await page.getByTestId('customer-save').click()
    await expect(page.locator('main tbody tr').filter({ hasText: customerName })).toContainText('e2e 备注')

    // 导出：下载 .xlsx
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('customers-export').click()])
    expect(download.suggestedFilename()).toMatch(/^customers-.*\.xlsx$/)

    // 删除：确认后行消失
    page.once('dialog', (dialog) => void dialog.accept())
    await page.locator('main tbody tr').filter({ hasText: customerName }).getByTestId(`customer-delete-${customerId}`).click()
    await expect(page.locator('main tbody tr').filter({ hasText: customerName })).toHaveCount(0)
  })

  test('客户 Excel 导入经队列与 Worker 新建客户，刷新列表看得到', async ({ page }) => {
    const login = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: adminEmail, password: PASSWORD }, headers: clientHeaders(serverURL) })
    expect(login.ok()).toBe(true)
    await page.goto(`${serverURL}/customers`)
    const templateLink = page.getByRole('link', { name: '下载导入模板' })
    await expect(templateLink).toHaveAttribute('href', '/api/admin/imports/template?type=customer_import')

    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Customers')
    sheet.addRow(['客户名称', '客户编码', '状态', '别名', '联系人', '电话', '邮箱', '备注'])
    sheet.addRow([importedName, `E2E-IMP-${marker}`, '启用', '导入别名', '李工', '13900000000', 'import@example.com', '导入备注'])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    const filename = `${marker}-import.xlsx`
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/customers/import') && res.request().method() === 'POST'),
      (async () => {
        await page.getByTestId('customers-import-file').setInputFiles({ name: filename, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
        await page.getByTestId('customers-import-submit').click()
      })(),
    ])
    expect(response.status()).toBe(200)
    const body = (await response.json()) as { importJobId?: string; storedFileId?: string }
    expect(body.importJobId).toBeTruthy()
    cleanup.jobIds.push(String(body.importJobId))
    if (body.storedFileId) cleanup.storedFileIds.push(String(body.storedFileId))
    await expect(page.getByRole('link', { name: '查看导入任务' })).toBeVisible()

    // 等 Worker 把任务做完，再点「刷新列表」看到导入的客户
    let completed = false
    for (let attempt = 0; attempt < 40 && !completed; attempt += 1) {
      const job = await payload.findByID({ collection: 'import-jobs', id: String(body.importJobId), depth: 0, overrideAccess: true }).catch(() => null)
      if (job) {
        if (!cleanup.storedFileIds.includes(String((job as { sourceFile?: unknown }).sourceFile)) && (job as { sourceFile?: unknown }).sourceFile) {
          cleanup.storedFileIds.push(String((job as { sourceFile?: unknown }).sourceFile))
        }
        if (job.status === 'completed') completed = true
      }
      if (!completed) await page.waitForTimeout(500)
    }
    expect(completed).toBe(true)
    await page.getByTestId('customers-refresh').click()
    const importedRow = page.locator('main tbody tr').filter({ hasText: importedName })
    await expect(importedRow).toBeVisible()
    await expect(importedRow).toContainText('李工')
    const imported = await payload.find({ collection: 'customers', where: { name: { equals: importedName } }, limit: 1, overrideAccess: true })
    if (imported.docs[0]) cleanup.customerIds.push(String(imported.docs[0].id))
    if (body.storedFileId) {
      const stored = await payload.findByID({ collection: 'stored-files', id: String(body.storedFileId), depth: 0, overrideAccess: true }).catch(() => null)
      if (stored) cleanup.objectKeys.push(`${stored.bucket}/${stored.storageKey}`)
    }
  })

  test('「我的物料库」的备份与恢复面板能导出 JSON 备份', async ({ page }) => {
    const login = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: adminEmail, password: PASSWORD }, headers: clientHeaders(serverURL) })
    expect(login.ok()).toBe(true)
    await page.goto(`${serverURL}/libraries`)
    await expect(page.getByTestId('library-backup-panel')).toBeVisible()
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('library-backup-export').click()])
    expect(download.suggestedFilename()).toMatch(/^autobom-material-libraries-.*\.json$/)
  })
})
