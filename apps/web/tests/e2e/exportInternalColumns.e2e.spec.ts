import { readFile } from 'node:fs/promises'
import { expect, test, type Browser, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'
import { translate } from '@/i18n/dictionaries'
import { LEGACY_INTERNAL_COLUMNS } from '@/modules/bom'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject } from '@/lib/storage/objectStorage'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 导出的内部列（清单第 194 节）：
//   BOM 详情页导出面板：「显示内部列」勾选框在、默认不勾；不勾导出，传统 30 列的六个内部列（客户名、标准化性能参数、厂商PN列、
//   物料编号、物料名称(第二页)、品牌/规格）是 Excel 隐藏列（数据还在文件里、outlineLevel 让 Excel 能一键展开）；勾上导出，六列照常显示，
//   导出请求与响应带上 showInternalColumns。下载用仓库现有的办法：等 Worker 生成、刷新后点真实下载链接接 download 事件
//   （不在页面里伪造下载——那样会被浏览器取消）；
//   导出模板编辑器：从预置新建时内部数据源的列默认勾上「隐藏此列」，把一列的数据源换成物料编号（resolved.materialCode）→ 自动勾选，
//   换成非内部的数据源 → 自动取消，自己勾过的不被覆盖；
//   390 宽：详情页的导出面板不横向滚动；
//   没有导出权限的账号（只读审计员，bom.read 没有 bom.export）看不到「显示内部列」勾选框——这一条是本轮顺手补的产品行为：
//   勾选框此前与导出按钮一样对无权限账号也渲染，现在按 canExport 条件渲染（导出按钮的可见性是既有行为，不在本轮改动里）。
test.describe('Export internal columns', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = `e2e-intcol-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  let payload: Payload
  let seed: QuotableSeed
  let bomFileId = ''
  let engineerEmail = ''
  let auditorEmail = ''
  let engineerId = ''
  let auditorId = ''
  let browserRef: Browser
  let page: Page
  // 两次导出生成的文件记录：收尾时先查 bucket/storage_key 删对象，再删记录
  const exportFileIds: string[] = []

  const session = async (browser: Browser, email: string) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(base) })
    const res = await context.request.post(`${base}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(res.ok(), `login as ${email}`).toBe(true)
    return context
  }

  // 表头那一行是稀疏数组（0 位空着）：切成 1 起始顺序的数组，下标就是列号
  const headersOf = (sheet: ExcelJS.Worksheet) => (sheet.getRow(1).values as unknown[]).slice(1).map((value) => String(value ?? ''))

  // 点导出按钮，等 Worker 生成好，刷新后接住页面下载入口的真实点击，把工作簿读回来。
  // 整份导出的下载入口要等运行统计写回（Worker 完成之后）再刷新页面才出现
  const exportAndDownload = async (options: { showInternalColumns: boolean }) => {
    const checkbox = page.getByTestId('export-show-internal').locator('input')
    await expect(checkbox).toBeVisible()
    if ((await checkbox.isChecked()) !== options.showInternalColumns) await checkbox.click()
    const queued = page.waitForResponse((response) => response.url().endsWith(`/api/bom/${bomFileId}/export`) && response.request().method() === 'POST')
    await page.locator('.inline-action button', { hasText: 'Generate export' }).click()
    const accepted = (await (await queued).json()) as { exportJobId?: string; showInternalColumns?: boolean }
    expect(accepted.showInternalColumns, '导出请求的参数跟着勾选框走').toBe(options.showInternalColumns)
    // 任务状态只有发起人能查：在页面里发这个请求（带会话 Cookie 的请求要带来源头）；等 Worker 完成拿到文件 ID
    const statusUrl = `${base}/api/bom/${bomFileId}/export?jobId=${encodeURIComponent(String(accepted.exportJobId))}`
    let storedFileId = ''
    for (let attempt = 0; attempt < 90 && !storedFileId; attempt += 1) {
      const state = (await page.evaluate(async (url) => (await fetch(url)).json(), statusUrl)) as {
        state?: string
        failedReason?: string | null
        result?: { storedFileId?: string } | null
      }
      if (state.state === 'failed') throw new Error(`导出任务失败：${state.failedReason ?? '未知原因'}`)
      if (state.state === 'completed' && state.result?.storedFileId) storedFileId = String(state.result.storedFileId)
      else await page.waitForTimeout(1500)
    }
    expect(storedFileId, '两分多钟内应生成好导出文件').not.toBe('')
    exportFileIds.push(storedFileId)
    // 运行统计写回、下载入口换成这一份文件之后，接住真实点击的下载（伪造的下载会被浏览器取消）
    await page.reload()
    const link = page.locator('a.button[href^="/api/stored-files/"]')
    await expect(link).toHaveAttribute('href', new RegExp(`/api/stored-files/${storedFileId}/download$`), { timeout: 30_000 })
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), link.click()])
    const saved = await download.path()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await readFile(saved ?? ''))
    const sheet = workbook.getWorksheet(translate('en', 'exp.conversionName'))
    if (!sheet) throw new Error('导出里没有「BOM conversion result」页')
    return { sheet, headers: headersOf(sheet), downloadName: download.suggestedFilename() }
  }

  const columnOf = (headers: string[], key: string) => {
    const index = headers.indexOf(translate('en', key))
    if (index < 0) throw new Error(`导出里没有「${translate('en', key)}」这一列`)
    return index + 1
  }

  test.beforeAll(async ({ browser }) => {
    browserRef = browser
    await seedTestUser()
    payload = await getPayload({ config })
    const admin = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const reviewerId = String(admin.docs[0].id)
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const seeded = await seedQuotableBom(payload, { marker, reviewedBy: reviewerId, ruleVersionId })
    seed = seeded.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...seeded.track[key])
    bomFileId = seed.bomFileId
    // 两类账号：工程师（模板编辑器那条用）与只读审计员（bom.read 没有 bom.export，「看不到勾选框」那条用）
    const addUser = async (name: string, role: string) => {
      const email = `e2e-intcol-${marker}-${name}@autobom.test`
      const user = await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })
      return { email, id: String(user.id) }
    }
    const engineer = await addUser('eng', await roleId(payload, 'engineer'))
    const auditor = await addUser('aud', await roleId(payload, 'auditor'))
    engineerEmail = engineer.email
    engineerId = engineer.id
    auditorEmail = auditor.email
    auditorId = auditor.id

    const context = await browser.newContext()
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    const loginResponse = await context.request.post(`${base}/api/auth/login`, { data: { identifier: testUser.email, password: testUser.password } })
    expect(loginResponse.ok(), 'login as test admin').toBe(true)
    page = await context.newPage()
    // 整份导出还有待处理行时会先弹确认（草稿结果），一律接受
    page.on('dialog', (dialog) => void dialog.accept())
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    // 整份导出完成时给发起人的通知：先删掉（它记着 BOM）
    await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[bomFileId]]).catch(() => undefined)
    for (const id of exportFileIds) {
      const stored = await pool.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = $1::uuid', [id])
      for (const object of stored.rows) await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [id]).catch(() => undefined)
    }
    await cleanupQuotableBom(pool, track)
    for (const id of [engineerId, auditorId].filter(Boolean)) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id]).catch(() => undefined)
    await cleanupTestUser()
  })

  test('导出面板：「显示内部列」默认不勾，不勾导出时六个内部列是隐藏列（数据还在文件里）', async () => {
    await page.goto(`${base}/bom/${bomFileId}`)
    const checkbox = page.getByTestId('export-show-internal')
    await expect(checkbox).toBeVisible()
    await expect(checkbox.locator('input')).not.toBeChecked()
    await expect(checkbox).toContainText('Show internal columns')

    const { sheet, headers, downloadName } = await exportAndDownload({ showInternalColumns: false })
    expect(downloadName).toMatch(/-BOM conversion result\.xlsx$/)
    expect(LEGACY_INTERNAL_COLUMNS).toHaveLength(6)
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      const index = columnOf(headers, column)
      expect(sheet.getColumn(index).hidden, column).toBe(true)
      expect(sheet.getColumn(index).outlineLevel, column).toBe(1)
      // 表头照旧写出
      expect(headers[index - 1], column).toBe(translate('en', column))
    }
    // 非内部列不受影响
    expect(sheet.getColumn(columnOf(headers, 'exp.col.no')).hidden).not.toBe(true)
    expect(sheet.getColumn(columnOf(headers, 'exp.col.no')).outlineLevel).not.toBe(1)
    // 数据还在文件里：客户名在基础行（第 2 行）就能取消隐藏看到
    expect(sheet.getCell(2, columnOf(headers, 'exp.col.customer')).value).toBe(marker)
  })

  test('勾上「显示内部列」导出：请求带上 showInternalColumns: true，六个内部列照常显示', async () => {
    const { sheet, headers } = await exportAndDownload({ showInternalColumns: true })
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(sheet.getColumn(columnOf(headers, column)).hidden, column).not.toBe(true)
      expect(sheet.getColumn(columnOf(headers, column)).outlineLevel, column).not.toBe(1)
    }
  })

  test('导出模板编辑器：从预置新建时「隐藏此列」在、内部数据源的列默认勾上；换数据源跟着内部数据源的默认走', async () => {
    const eng = await session(browserRef, engineerEmail)
    await eng.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    const editor = await eng.newPage()
    await editor.goto(`${base}/export-templates`)
    // 从 ERP 精简交付预设进入可视化设计器
    await editor.getByTestId('et-preset-erp-delivery').click()
    await expect(editor.getByTestId('et-name')).toBeVisible()
    // 第 1 列（行号，row.rowNo）的开关存在且不勾；第 5、6 列（物料编号 / 物料名称，内部数据源）默认勾上
    await expect(editor.getByTestId('et-col-hidden-0')).toBeVisible()
    await expect(editor.getByTestId('et-col-hidden-0')).not.toBeChecked()
    await expect(editor.getByTestId('et-col-hidden-4')).toBeChecked()
    await expect(editor.getByTestId('et-col-hidden-5')).toBeChecked()
    // 把第 1 列的数据源换成「物料编号」（resolved.materialCode）→ 开关自动勾上
    await editor.getByTestId('et-col-source-0').selectOption('resolved.materialCode')
    await expect(editor.getByTestId('et-col-hidden-0')).toBeChecked()
    // 换成非内部的数据源（位号）→ 自动取消
    await editor.getByTestId('et-col-source-0').selectOption('row.refdes')
    await expect(editor.getByTestId('et-col-hidden-0')).not.toBeChecked()
    // 使用者自己勾过的不被换数据源覆盖：勾上第 1 列再换数据源，勾选保留
    await editor.getByTestId('et-col-hidden-0').click()
    await expect(editor.getByTestId('et-col-hidden-0')).toBeChecked()
    await editor.getByTestId('et-col-source-0').selectOption('row.qty')
    await expect(editor.getByTestId('et-col-hidden-0')).toBeChecked()
    await eng.close()
  })

  test('390 宽：BOM 详情页的导出面板不横向滚动', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/bom/${bomFileId}`)
    await expect(page.getByTestId('export-show-internal')).toBeVisible()
    await page.waitForTimeout(300)
    const size = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))
    expect(size.scroll, '页面本身不该横向滚动').toBeLessThanOrEqual(size.client + 1)
    // 导出面板（操作工具栏）自己的内容也不横着溢出：控件多时换行排
    const toolbar = await page.locator('.inline-action').first().evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }))
    expect(toolbar.scroll, '导出面板不该横向滚动').toBeLessThanOrEqual(toolbar.client + 1)
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('没有导出权限的账号（只读审计员）看不到「显示内部列」勾选框', async () => {
    const aud = await session(browserRef, auditorEmail)
    const view = await aud.newPage()
    const response = await view.goto(`${base}/bom/${bomFileId}`)
    expect(response?.status(), '只读审计员能打开 BOM 详情页（bom.read）').toBe(200)
    await expect(view.locator('main').first()).toBeVisible()
    await expect(view.getByTestId('export-show-internal')).toHaveCount(0)
    await aud.close()
  })
})
