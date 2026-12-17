import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import type { Permission } from '../../src/lib/access/permissions'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 报价单（平台蓝图 4.11、阶段 9）：BOM 详情页「生成报价单」→ 列表页的批量报价（Worker 处理）→ 详情页上的重新计价、
// 发布、接受 → 导出与下载 → 按角色用地址打开页面（权限点在页面与接口两处都查；范围外的与不存在一样是 404）。
// 夹具与集成用例共用 helpers/seedQuotableBom；用例自建的账号、角色、报价单与导出文件按 ID 清理
test.describe('报价单', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const track: QuotableTrack = emptyQuotableTrack()
  const ids = { engineer: '', viewer: '', outsider: '', plain: '' }
  const emailOf = (name: string) => `e2e-qt-${marker}-${name}@autobom.test`
  let payload: Payload
  // A：第一行有价、第二行缺价、第三行待确认、第四行忽略；B：四行都还待确认（只有候选）。两个不同的客户
  let fixtureA: QuotableSeed
  let fixtureB: QuotableSeed
  let quoteA = ''
  let quoteB = ''
  let exportA = ''
  let exportB = ''

  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  const addUser = async (email: string, role: string, accessibleCustomers: string[] = []) => {
    const user = await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true, accessibleCustomers }, overrideAccess: true })
    track.users.push(String(user.id))
    return String(user.id)
  }
  const addRole = async (name: string, permissions: Permission[], dataScope: 'all' | 'customers' = 'all') => {
    const role = await payload.create({ collection: 'roles', data: { name, code: `e2e-qt-${marker}-${name}`, permissions, dataScope, isSystem: false, status: 'active' }, overrideAccess: true })
    track.roles.push(String(role.id))
    return String(role.id)
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    ids.engineer = await addUser(emailOf('engineer'), await roleId(payload, 'engineer'))
    ids.plain = await addUser(emailOf('plain'), await roleId(payload, 'user'))
    // 只能看：报价单里有成本与毛利，看与做是两个权限点
    ids.viewer = await addUser(emailOf('viewer'), await addRole('viewer', ['quotes.read', 'bom.read', 'customers.read']))
    // 只看得到客户 A 的
    ids.outsider = await addUser(
      emailOf('outsider'),
      await addRole('outsider', ['quotes.read', 'quotes.create', 'quotes.issue', 'bom.read', 'customers.read'], 'customers'),
      [],
    )
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const a = await seedQuotableBom(payload, { marker: `e2e-qt-${marker}-a`, reviewedBy: ids.engineer, ruleVersionId })
    const b = await seedQuotableBom(payload, { marker: `e2e-qt-${marker}-b`, reviewedBy: ids.engineer, ruleVersionId, withReviews: false })
    fixtureA = a.seed
    fixtureB = b.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...a.track[key], ...b.track[key])
    // 范围受限的账号只授权客户 A
    await payload.update({ collection: 'users', id: ids.outsider, data: { accessibleCustomers: [fixtureA.customerId] }, overrideAccess: true })
  })

  test.afterAll(async () => {
    await cleanupQuotableBom(getDbPool(), track)
  })

  // 确认框要在点击之前注册处理器；顺带记下确认框里的话
  const confirmNext = (page: Page, messages: string[]) => {
    page.once('dialog', (dialog) => {
      messages.push(dialog.message())
      void dialog.accept()
    })
  }
  const badgeOf = (page: Page) => page.locator('.qd-header .status')
  const actionRow = (page: Page) => page.locator('.qd-actions')
  // 列表页下面那张报价单表（批量面板里也有一张表，不带「报价单号」表头）
  const listRows = (page: Page) => page.locator('table', { has: page.locator('th', { hasText: '报价单号' }) }).locator('tbody tr')
  const waitForExport = async (quotationId: string) => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const quotation = await payload.findByID({ collection: 'quotations', id: quotationId, depth: 0, overrideAccess: true })
      if (quotation.exportFile) return String(quotation.exportFile)
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    throw new Error(`报价单 ${quotationId} 的导出没有在限定时间内完成（Worker 没有在处理 quotation-queue？）`)
  }

  test('BOM 详情页「生成报价单」：跳到这份草稿的详情页，合计、明细与缺口的提示都在', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/bom/${fixtureB.bomFileId}`)
    await page.getByRole('button', { name: /生成报价单/ }).click()
    await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/, { timeout: 30_000 })
    quoteB = page.url().split('/').pop() as string
    track.quotations.push(quoteB)

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^QT-\d{4}-\d{5}$/)
    await expect(page.locator('.qd-header h2')).toHaveText(/^QT-\d{4}-\d{5}$/)
    await expect(badgeOf(page)).toHaveText('草稿')
    // 四行都还在待确认：发布被拦下，原因写在按钮上
    const issue = actionRow(page).getByRole('button', { name: '发布' })
    await expect(issue).toBeDisabled()
    await expect(issue).toHaveAttribute('title', /还有 4 行没有匹配结果/)
    await expect(actionRow(page)).toContainText('还有 4 行没有匹配结果')
    // 明细页签：按当前候选先算出来的一行有价、一行缺价，没有候选的两行是未匹配
    const items = page.locator('table.qd-items tbody tr')
    await expect(items).toHaveCount(4)
    await expect(page.locator('table.qd-items')).toContainText('已定价')
    await expect(page.locator('table.qd-items')).toContainText('缺价')
    await expect(page.locator('table.qd-items')).toContainText('未匹配')
    // 合计：材料成本 100（10 个 × 10 元）、加价 15% 后税前 115、含税 129.95
    const totals = page.locator('.qd-totals')
    await expect(totals).toContainText('材料成本')
    await expect(totals).toContainText('CNY 100.00')
    await expect(totals).toContainText('CNY 129.95')
    // 汇率日期就是今天（UTC 日期），不差一天
    const today = new Date().toISOString().slice(0, 10)
    await expect(page.locator('.qd-facts')).toContainText(today)
    // 页签切换
    await page.getByRole('tab', { name: '汇率与来源' }).click()
    await expect(page.getByRole('heading', { name: '计价时用的汇率（1 外币 = 多少人民币）' })).toBeVisible()
    await page.getByRole('tab', { name: '操作记录' }).click()
    await expect(page.locator('table').last()).toContainText('生成报价单')
    await page.getByRole('tab', { name: /缺价与降本/ }).click()
    await expect(page.locator('body')).toContainText('没有匹配结果的行')
    await expect(page.locator('body')).toContainText('缺价的行')
    await context.close()
  })

  test('列表页：批量报价勾选另一份 BOM，Worker 处理完出现新的草稿；顶部卡片与筛选可用', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/quotations`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('报价单')
    await expect(page.locator('.metric-grid')).toContainText('草稿')
    // B 已经有草稿，不出现在可报价的清单里；A 还没有
    const panel = page.locator('section.panel', { hasText: '批量报价' })
    const rowA = panel.locator('tbody tr', { hasText: `e2e-qt-${marker}-a-v1` })
    await expect(rowA).toHaveCount(1)
    await expect(panel.locator('tbody tr', { hasText: `e2e-qt-${marker}-b-v1` })).toHaveCount(0)
    await rowA.locator('input[type="checkbox"]').check()
    await expect(panel).toContainText('已选 1 份')
    await panel.getByRole('button', { name: '开始报价' }).click()
    // 地址上记下任务号；面板显示进度，Worker 处理完给出结果
    await expect(page).toHaveURL(/\/quotations\?run=[0-9a-f-]{36}$/)
    await expect(panel).toContainText('完成：新生成 1 份，已有草稿 0 份，失败 0 份。', { timeout: 90_000 })
    const open = panel.getByRole('link', { name: '打开' })
    await expect(open).toHaveAttribute('href', /^\/quotations\/[0-9a-f-]{36}$/)
    quoteA = ((await open.getAttribute('href')) as string).split('/').pop() as string
    track.quotations.push(quoteA)
    // 列表里出现这份草稿，带状态徽标与金额；A 的那一行缺价数是 2
    const row = listRows(page).filter({ hasText: `e2e-qt-${marker}-a-v1` })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('草稿')
    await expect(row.locator('a[href^="/quotations/"]').first()).toHaveAttribute('href', `/quotations/${quoteA}`)
    // 按状态筛选：只留草稿
    await page.locator('#qt-filter-status').selectOption('issued')
    await page.getByRole('button', { name: '筛选' }).click()
    await expect(listRows(page).filter({ hasText: '草稿' })).toHaveCount(0)
    await page.goto(`${serverURL}/quotations?status=draft`)
    await expect(listRows(page).filter({ hasText: `e2e-qt-${marker}-a-v1` })).toHaveCount(1)
    await context.close()
  })

  test('详情：发布被待确认的行拦下 → 确认那一行 → 重新计价 → 带着缺价发布 → 接受', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/quotations/${quoteA}`)
    const issue = actionRow(page).getByRole('button', { name: '发布' })
    const reprice = actionRow(page).getByRole('button', { name: '重新计价' })
    await expect(issue).toBeDisabled()
    await expect(issue).toHaveAttribute('title', /还有 1 行没有匹配结果/)

    // 待确认的第三行走真实的复核接口：确认第一候选
    const reviewed = await context.request.post(`${serverURL}/api/bom/${fixtureA.bomFileId}/review-batch`, { data: { action: 'confirm_top', rowIds: [fixtureA.rowIds.open] } })
    expect(reviewed.ok(), await reviewed.text()).toBe(true)

    const messages: string[] = []
    confirmNext(page, messages)
    await reprice.click()
    await expect(actionRow(page).getByRole('alert')).toHaveCount(0)
    await expect(actionRow(page)).not.toContainText('没有匹配结果', { timeout: 30_000 })
    await expect(issue).toBeEnabled()
    expect(messages).toEqual(['按现在的价格与汇率重算整份明细。确认重新计价？'])

    // 缺价的行要显式确认才带着发：确认框里写明有几行
    confirmNext(page, messages)
    await issue.click()
    await expect(badgeOf(page)).toHaveText('已发布', { timeout: 30_000 })
    expect(messages.at(-1)).toBe('有 2 行没有价格，发布之后这份报价单就是不完整的。仍然发布？')
    await expect(page.locator('.qd-facts')).toContainText('有效期至')
    const validUntil = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)
    await expect(page.locator('.qd-facts')).toContainText(validUntil)
    await expect(reprice).toHaveCount(0)
    await expect(actionRow(page).getByRole('button', { name: '接受' })).toBeVisible()
    await expect(actionRow(page).getByRole('button', { name: '作废' })).toBeVisible()

    confirmNext(page, messages)
    await actionRow(page).getByRole('button', { name: '接受' }).click()
    await expect(badgeOf(page)).toHaveText('已接受', { timeout: 30_000 })
    expect(messages.at(-1)).toBe('确认客户接受了这份报价单？')
    await expect(actionRow(page).getByRole('button', { name: '作废' })).toHaveCount(0)
    await expect(actionRow(page).getByRole('button', { name: '接受' })).toHaveCount(0)
    // 操作记录：生成、批量、重新计价、发布、接受
    await page.getByRole('tab', { name: '操作记录' }).click()
    const history = page.locator('table').last()
    await expect(history).toContainText('生成报价单')
    await expect(history).toContainText('发布报价单')
    await expect(history).toContainText('接受报价')
    await context.close()
  })

  test('导出：内部版与客户版各生成一个文件，下载得到 Excel；只有「报价单：查看」+ 客户在范围内才能下载', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/quotations/${quoteA}`)
    await actionRow(page).getByRole('button', { name: '导出 Excel' }).click()
    const download = page.locator('.qd-actions a[download]')
    await expect(download).toBeVisible({ timeout: 90_000 })
    exportA = ((await download.getAttribute('href')) as string).match(/[0-9a-f-]{36}/)?.[0] as string
    track.stored.push(exportA)
    const response = await context.request.get(`${serverURL}/api/stored-files/${exportA}/download`)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('spreadsheetml')
    expect(Buffer.from(await response.body()).subarray(0, 2).toString()).toBe('PK')

    // 按整句找：旁边还有一个「导出客户版 PDF」
    await actionRow(page).getByRole('button', { name: '导出客户版', exact: true }).click()
    await expect(page.locator('.qd-actions a[download]')).toHaveAttribute('href', new RegExp(`/(?!${exportA})[0-9a-f-]{36}/download$`), { timeout: 90_000 })
    const customerExport = ((await page.locator('.qd-actions a[download]').getAttribute('href')) as string).match(/[0-9a-f-]{36}/)?.[0] as string
    track.stored.push(customerExport)
    // 历次导出：两份都列着（最近的一份在上面），每一份都能下载
    const listed = page.locator('.qd-exports li')
    await expect(listed).toHaveCount(2)
    await expect(listed.nth(0)).toContainText('客户版')
    await expect(listed.nth(1)).toContainText('内部版')
    await expect(listed.nth(1)).toContainText('Excel')
    await expect(listed.nth(1).locator('a')).toHaveAttribute('href', `/api/stored-files/${exportA}/download`)

    // 客户版另可要 PDF：历次导出里多一份（标着 PDF），每一份都还能下载；下载得到的是 PDF
    await actionRow(page).getByRole('button', { name: '导出客户版 PDF' }).click()
    await expect(listed).toHaveCount(3, { timeout: 90_000 })
    await expect(listed.nth(0)).toContainText('客户版')
    await expect(listed.nth(0)).toContainText('PDF')
    await expect(listed.nth(1).locator('a')).toHaveAttribute('href', `/api/stored-files/${customerExport}/download`)
    const pdfExport = ((await page.locator('.qd-actions a[download]').getAttribute('href')) as string).match(/[0-9a-f-]{36}/)?.[0] as string
    track.stored.push(pdfExport)
    const pdf = await context.request.get(`${serverURL}/api/stored-files/${pdfExport}/download`)
    expect(pdf.status()).toBe(200)
    expect(pdf.headers()['content-type']).toContain('application/pdf')
    expect(Buffer.from(await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
    // 第二份 BOM 的导出经接口发起（页面上的按钮走的是同一条）
    const queued = await context.request.post(`${serverURL}/api/quotations/${quoteB}/export`, { data: { audience: 'internal' } })
    expect(queued.ok(), await queued.text()).toBe(true)
    exportB = await waitForExport(quoteB)
    track.stored.push(exportB)
    await context.close()

    // 只能看的账号：客户在范围内（全部）就能下载
    const viewer = await session(browser, emailOf('viewer'))
    expect((await viewer.request.get(`${serverURL}/api/stored-files/${exportA}/download`)).status()).toBe(200)
    // 没有「报价单：查看」的账号：403
    const plain = await session(browser, emailOf('plain'))
    expect((await plain.request.get(`${serverURL}/api/stored-files/${exportA}/download`)).status()).toBe(403)
    // 范围只有客户 A 的账号：A 的能下，B 的不能
    const outsider = await session(browser, emailOf('outsider'))
    expect((await outsider.request.get(`${serverURL}/api/stored-files/${exportA}/download`)).status()).toBe(200)
    expect((await outsider.request.get(`${serverURL}/api/stored-files/${exportB}/download`)).status()).toBe(403)
  })

  test('导出 PDF 只有客户版：内部版要 PDF 时接口拒绝并说明原因，不认识的格式也是 422', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const rejected = await context.request.post(`${serverURL}/api/quotations/${quoteA}/export`, { data: { audience: 'internal', format: 'pdf' } })
    expect(rejected.status()).toBe(422)
    expect(((await rejected.json()) as { message: string }).message).toBe('PDF 只能导出客户版。')
    // 不带版本时默认是内部版：只带格式也要拒绝
    expect((await context.request.post(`${serverURL}/api/quotations/${quoteA}/export`, { data: { format: 'pdf' } })).status()).toBe(422)
    expect((await context.request.post(`${serverURL}/api/quotations/${quoteA}/export`, { data: { audience: 'customer', format: 'docx' } })).status()).toBe(422)
    await context.close()
  })

  // 清单第 163 节：每算一次留一份计价记录，重新计价之后能逐行对比。B 的草稿里第三行按当前候选先算、候选物料缺价；
  // 给那个物料补上价再重新计价，这一行就有了价
  test('计价记录：重新计价之后页签里逐行列出变化、历次计价各一条，差异能导出；对比的两端记在地址栏上；英文界面', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    const item = await payload.create({
      collection: 'price-items',
      data: {
        priceList: fixtureB.priceListId,
        material: fixtureB.unpricedMaterialId,
        materialCode: `e2e-qt-${marker}-b-B`,
        manufacturerPN: `e2e-qt-${marker}-b-10K-B`,
        unit: 'PCS',
        moq: 100,
        leadTimeDays: 7,
        tiers: [{ minQty: 1, unitPrice: 7 }],
      },
      overrideAccess: true,
    })
    track.priceItems.push(String(item.id))

    await page.goto(`${serverURL}/quotations/${quoteB}`)
    const messages: string[] = []
    confirmNext(page, messages)
    await actionRow(page).getByRole('button', { name: '重新计价' }).click()
    // 第三行 3 个、成本 7 元、加价 15% 卖 8.05：税前从 115 变成 139.15
    await expect(page.locator('.qd-totals')).toContainText('CNY 139.15', { timeout: 30_000 })

    // 「计价记录」页签：数据在服务端读，地址栏上记下页签
    await page.getByRole('tab', { name: '计价记录' }).click()
    await expect(page.getByRole('tab', { name: '计价记录' })).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}\?tab=compare$/)
    const diff = page.getByTestId('quotation-compare')
    await expect(diff).toContainText('有变化: 1')
    await expect(diff).toContainText('未变: 3')
    await expect(diff).toContainText('补上价格: 1')
    await expect(diff).toContainText('缺价 → 已定价: 1')
    await expect(diff).toContainText('核对：小计的差与逐行之和一致。')
    // 合计的差：原先 115、现在 139.15
    const totals = diff.locator('table').first()
    await expect(totals).toContainText('原先（第 1 次）')
    await expect(totals).toContainText('现在（第 2 次）')
    await expect(totals).toContainText('CNY 115.00')
    await expect(totals).toContainText('CNY 139.15')
    await expect(totals).toContainText('+24.15')
    // 默认只看有变化的行：第三行从缺价变成有价
    const changedRows = diff.locator('table').nth(1).locator('tbody tr')
    await expect(changedRows).toHaveCount(1)
    await expect(changedRows.first()).toContainText('有变化')
    await expect(changedRows.first()).toContainText('计价结果')
    await expect(changedRows.first()).toContainText('缺价')
    await expect(changedRows.first()).toContainText('已定价')
    await expect(changedRows.first()).toContainText('+24.15')
    await diff.getByRole('button', { name: '显示未变的行' }).click()
    await expect(changedRows).toHaveCount(4)
    // 历次计价：生成、重新计价各一条；后一条较上一次含税合计多了 27.29（税前的 24.15 加上税）
    const runs = page.getByTestId('quotation-runs').locator('tbody tr')
    await expect(runs).toHaveCount(2)
    await expect(runs.nth(0)).toContainText('第 1 次计价')
    await expect(runs.nth(0)).toContainText('生成报价单')
    await expect(runs.nth(0)).not.toContainText('+27.29')
    await expect(runs.nth(1)).toContainText('第 2 次计价')
    await expect(runs.nth(1)).toContainText('重新计价')
    await expect(runs.nth(1)).toContainText('+27.29')

    // 导出差异：走操作栏那条导出任务的路；历次导出里写明对比的是哪两次，下载得到 Excel
    await diff.getByRole('button', { name: '导出差异' }).click()
    const listed = page.locator('.qd-exports li')
    await expect(listed.first()).toContainText('计价差异（第 1 次 → 第 2 次）', { timeout: 90_000 })
    const diffExport = ((await listed.first().locator('a').getAttribute('href')) as string).match(/[0-9a-f-]{36}/)?.[0] as string
    track.stored.push(diffExport)
    const file = await context.request.get(`${serverURL}/api/stored-files/${diffExport}/download`)
    expect(file.status()).toBe(200)
    expect(file.headers()['content-type']).toContain('spreadsheetml')
    expect(Buffer.from(await file.body()).subarray(0, 2).toString()).toBe('PK')

    // 对比的两端记在地址栏上：从历次计价里点「对比到最新」是那一次对最近的一次；给反了也是早的对晚的；给错了退回默认的对比
    await runs.nth(0).getByRole('link', { name: '对比到最新' }).click()
    await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}\?tab=compare&from=1$/)
    await expect(page.getByRole('tab', { name: '计价记录' })).toHaveAttribute('aria-selected', 'true')
    await page.goto(`${serverURL}/quotations/${quoteB}?tab=compare&from=2&to=1`)
    await expect(diff.locator('select').nth(0)).toHaveValue('1')
    await expect(diff.locator('select').nth(1)).toHaveValue('2')
    await page.goto(`${serverURL}/quotations/${quoteB}?tab=compare&from=99`)
    await expect(page.locator('.qd-header h2')).toHaveText(/^QT-\d{4}-\d{5}$/)
    await expect(diff).toContainText('补上价格: 1')

    // 接口：历次计价不带明细；对比默认是最近的一次对它上一次，给反了也是早的对晚的；没有的、同一次的、不合法的都报出原因
    const list = await context.request.get(`${serverURL}/api/quotations/${quoteB}/revisions`)
    expect(list.status()).toBe(200)
    const history = ((await list.json()) as { revisions: Array<Record<string, unknown>> }).revisions
    expect(history.map((revision) => [revision.revisionNo, revision.origin])).toEqual([
      [1, 'create'],
      [2, 'reprice'],
    ])
    expect(history[0]).not.toHaveProperty('items')
    const compared = (await (await context.request.get(`${serverURL}/api/quotations/${quoteB}/compare?from=2&to=1`)).json()) as {
      from: { revisionNo: number }
      to: { revisionNo: number }
      diff: { rows: unknown[]; summary: Record<string, unknown> }
    }
    expect([compared.from.revisionNo, compared.to.revisionNo]).toEqual([1, 2])
    expect(compared.diff.rows).toHaveLength(4)
    expect(compared.diff.summary).toMatchObject({ changed: 1, unchanged: 3, priced: 1, balanced: true, subtotal: { before: 115, after: 139.15, delta: 2415 }, rowSum: 2415 })
    const missing = await context.request.get(`${serverURL}/api/quotations/${quoteB}/compare?from=99`)
    expect(missing.status()).toBe(404)
    expect(((await missing.json()) as { message: string }).message).toBe('没有第 99 次计价记录。')
    const same = await context.request.get(`${serverURL}/api/quotations/${quoteB}/compare?from=1&to=1`)
    expect(same.status()).toBe(422)
    expect(((await same.json()) as { message: string }).message).toBe('要对比的两次计价不能是同一次。')
    expect((await context.request.get(`${serverURL}/api/quotations/${quoteB}/compare?from=0`)).status()).toBe(422)
    // 差异带着成本：只能导出内部版的 Excel
    const customer = await context.request.post(`${serverURL}/api/quotations/${quoteB}/export`, { data: { audience: 'customer', compare: { from: 1, to: 2 } } })
    expect(customer.status()).toBe(422)
    expect(((await customer.json()) as { message: string }).message).toBe('计价差异带着成本，只能导出内部版的 Excel。')
    await context.close()

    // 英文界面：页签、按钮、合计的差、各种变化的数量与核对说明都是英文；表体是数据，导出语言的下拉里是各种语言自己的名字，不采集
    const english = await session(browser, emailOf('engineer'))
    await english.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const englishPage = await english.newPage()
    await englishPage.goto(`${serverURL}/quotations/${quoteB}?tab=compare&from=1&to=2`)
    await expect(englishPage.getByRole('tab', { name: 'Pricing runs' })).toHaveAttribute('aria-selected', 'true')
    await expectEnglish(
      englishPage,
      'QT_COMPARE',
      { text: '.tabs .tab, [data-testid="quotation-compare"] thead th, [data-testid="quotation-compare"] .button, [data-testid="quotation-compare"] p, [data-testid="quotation-runs"] h3, [data-testid="quotation-runs"] thead th', notWithin: 'tbody, [data-testid="quotation-export-language"]' },
      20,
    )
    const englishDiff = englishPage.getByTestId('quotation-compare')
    await expect(englishDiff).toContainText('Now priced: 1')
    await expect(englishDiff).toContainText('No price → Priced: 1')
    await expect(englishDiff).toContainText('Before (run 1)')
    await expect(englishDiff).toContainText('After (run 2)')
    await expect(englishDiff).toContainText('Check: the change in subtotal equals the sum of the line differences.')
    const englishRow = englishDiff.locator('table').nth(1).locator('tbody tr').first()
    await expect(englishRow).toContainText('Changed')
    await expect(englishRow).toContainText('Pricing status')
    await expect(englishPage.locator('.qd-exports li').first()).toContainText('Pricing differences (run 1 → run 2)')
    await english.close()
  })

  test('按角色用地址打开：只能看的没有操作按钮、接口也拒绝；没有权限点的看到说明；范围受限的只看得到自己的客户', async ({ browser }) => {
    const viewer = await session(browser, emailOf('viewer'))
    const page = await viewer.newPage()
    await page.goto(`${serverURL}/quotations`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('报价单')
    await expect(page.locator('section.panel', { hasText: '批量报价' })).toHaveCount(0)
    // 打开一份草稿：只有查看权限的人看得到明细与合计，但看不到重新计价、发布、作废这些操作
    await page.goto(`${serverURL}/quotations/${quoteB}`)
    await expect(page.locator('.qd-header h2')).toHaveText(/^QT-\d{4}-\d{5}$/)
    await expect(badgeOf(page)).toHaveText('草稿')
    await expect(actionRow(page).getByRole('button', { name: /重新计价|发布|接受|拒绝|作废/ })).toHaveCount(0)
    await expect(actionRow(page).getByRole('button', { name: '导出 Excel' })).toBeVisible()
    // 计价记录与对比跟着报价单的查看权限走：能看报价单就能看历次计价、能导出差异
    await page.getByRole('tab', { name: '计价记录' }).click()
    await expect(page.getByTestId('quotation-compare')).toContainText('补上价格: 1')
    await expect(page.getByTestId('quotation-compare').getByRole('button', { name: '导出差异' })).toBeVisible()
    // 接口上同样拒绝，并点名缺的权限点
    const create = await viewer.request.post(`${serverURL}/api/quotations`, { data: { bomFileId: fixtureA.bomFileId } })
    expect(create.status()).toBe(403)
    expect(await create.text()).toContain('报价单：创建与计价')
    const issue = await viewer.request.post(`${serverURL}/api/quotations/${quoteB}/issue`, { data: { allowUnpriced: true } })
    expect(issue.status()).toBe(403)
    expect((await viewer.request.get(`${serverURL}/api/quotations/${quoteA}/revisions`)).status()).toBe(200)

    // 没有「报价单：查看」：页面说明原因；直接打开详情是 404
    const plain = await session(browser, emailOf('plain'))
    const plainPage = await plain.newPage()
    await plainPage.goto(`${serverURL}/quotations`)
    await expect(plainPage.getByRole('heading', { name: '没有查看报价单的权限' })).toBeVisible()
    await expect(plainPage.locator('body')).toContainText('只有「报价单：查看」权限点能看到')
    expect((await plainPage.goto(`${serverURL}/quotations/${quoteA}`))?.status()).toBe(404)
    const denied = await plain.request.post(`${serverURL}/api/quotations`, { data: { bomFileId: fixtureA.bomFileId } })
    expect(denied.status()).toBe(403)
    expect(await denied.text()).toContain('报价单：创建与计价')
    // 计价记录与对比的接口也是 403
    expect((await plain.request.get(`${serverURL}/api/quotations/${quoteA}/revisions`)).status()).toBe(403)
    expect((await plain.request.get(`${serverURL}/api/quotations/${quoteA}/compare`)).status()).toBe(403)

    // 范围只有客户 A：列表里只有 A 的报价单，B 的详情与接口都是 404
    const outsider = await session(browser, emailOf('outsider'))
    const scopedPage = await outsider.newPage()
    await scopedPage.goto(`${serverURL}/quotations`)
    await expect(listRows(scopedPage).filter({ hasText: `e2e-qt-${marker}-a-v1` })).toHaveCount(1)
    await expect(listRows(scopedPage).filter({ hasText: `e2e-qt-${marker}-b-v1` })).toHaveCount(0)
    expect((await scopedPage.goto(`${serverURL}/quotations/${quoteB}`))?.status()).toBe(404)
    const foreign = await outsider.request.post(`${serverURL}/api/quotations`, { data: { bomFileId: fixtureB.bomFileId } })
    expect(foreign.status()).toBe(404)
    // 范围外的计价记录与对比也是 404，不说明这份报价单存不存在
    expect((await outsider.request.get(`${serverURL}/api/quotations/${quoteB}/revisions`)).status()).toBe(404)
    expect((await outsider.request.get(`${serverURL}/api/quotations/${quoteB}/compare`)).status()).toBe(404)
  })
})
