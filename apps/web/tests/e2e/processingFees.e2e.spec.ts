import { getPayload, type Payload } from 'payload'
import { expect, test, type Browser, type BrowserContext } from '@playwright/test'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { seedGeneratedLibrary } from '../../src/modules/processingFee'

// 加工费规则库（清单第 197 节）的端到端：侧栏入口按权限点显示；版本从现行建草稿 → 整份编辑保存 → 统一上调 →
// 发布（确认框；发布之后列表里状态换成现行、原现行归档）；加工费代码的登记与人工映射；
// 手机宽度下页面不横向滚动。普通用户（没有 fees.read）没有入口、直接输入地址看到无权限卡。
// 环境要求与应用一致（数据库、对象存储）；自建的草稿按查出来的 ID 删（它的版本号是派生的、不带 marker），
// 发布会把现行切走，收尾把跑之前的现行恢复回去；映射、账号与审计记录按 marker 清理
const serverURL = 'http://localhost:3000'
const PASSWORD = 'ProcessingFee@123456'

let payload: Payload
const marker = `pfe-${Date.now().toString(36)}`
let adminEmail = ''
let userEmail = ''
// 跑之前的现行版本：发布会把现行切到用例的版本上，收尾删掉自建的、把它恢复回去（跑完恢复原样）
let originalActiveId = ''
const draftIds: string[] = []

const cleanup = async () => {
  const pool = getDbPool()
  // 映射行的键以 marker 开头，先查出来（登记与设映射的审计目标是这些行的 ID）
  const maps = await pool.query('SELECT id FROM processing_fee_code_maps WHERE fee_code_key LIKE $1', [`${marker}%`])
  if (maps.rows.length > 0) await pool.query('DELETE FROM processing_fee_code_maps WHERE id = ANY($1::uuid[])', [maps.rows.map((row) => row.id)])
  // 用例建出的草稿按收集到的 ID 删（先查后按 ID 删；不按版本号模式删，免得碰掉别人的草稿）
  if (draftIds.length > 0) {
    const versions = await pool.query('SELECT id FROM processing_fee_lists WHERE id = ANY($1::uuid[])', [draftIds])
    if (versions.rows.length > 0) await pool.query('DELETE FROM processing_fee_lists WHERE id = ANY($1::uuid[])', [versions.rows.map((row) => row.id)])
  }
  // 用例发布的那份已经删掉，把跑之前的现行设回 active
  if (originalActiveId) {
    const current = await pool.query('SELECT id FROM processing_fee_lists WHERE status = $1 LIMIT 1', ['active'])
    if (!current.rows[0] || String(current.rows[0].id) !== originalActiveId) {
      await pool.query('UPDATE processing_fee_lists SET status = $1 WHERE id = $2', ['active', originalActiveId])
    }
  }
  const targets = [...draftIds, ...maps.rows.map((row) => String(row.id))]
  const audits = await pool.query('SELECT id FROM audit_logs WHERE module = $1 AND (target_id = ANY($2::text[]) OR target_id LIKE $3)', ['processingFee', targets, `${marker}%`])
  if (audits.rows.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [audits.rows.map((row) => row.id)])
  await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [adminEmail, userEmail])
}

test.beforeAll(async () => {
  payload = await getPayload({ config })
  adminEmail = `${marker}-admin@autobom.test`
  userEmail = `${marker}-user@autobom.test`
  await payload.create({ collection: 'users', data: { email: adminEmail, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true }, overrideAccess: true })
  await payload.create({ collection: 'users', data: { email: userEmail, password: PASSWORD, role: await roleId(payload, 'user'), status: 'active', _verified: true }, overrideAccess: true })
  // 现行的规则库（seed:demo 的同一条路径：库里没有现行时建「基线 + 0.30」；有就原样用）
  await seedGeneratedLibrary(payload)
  const pool = getDbPool()
  const active = await pool.query('SELECT id FROM processing_fee_lists WHERE status = $1 LIMIT 1', ['active'])
  originalActiveId = active.rows[0] ? String(active.rows[0].id) : ''
})

test.afterAll(async () => {
  await cleanup()
})

const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
  const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
  const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
  expect(response.ok(), `login as ${email}`).toBe(true)
  return context
}

test('普通用户（没有加工费：查看）：侧栏没有入口，直接输入地址看到无权限说明', async ({ browser }) => {
  const context = await session(browser, userEmail)
  const page = await context.newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${serverURL}/dashboard`)
  await expect(page.locator('#app-sidebar nav a[href="/processing-fees"]')).toHaveCount(0)
  await page.goto(`${serverURL}/processing-fees`)
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible()
  // 返回工作台的链接在无权限卡里：侧栏的「总览」也是 a[href="/dashboard"]，要限定在卡片里（否则严格模式撞车）
  await expect(page.locator('section.card a[href="/dashboard"]')).toBeVisible()
  await page.close()
  await context.close()
})

test('管理员：入口、版本列表、从现行建草稿、编辑保存、统一上调、发布（确认框）', async ({ browser }) => {
  const context = await session(browser, adminEmail)
  const page = await context.newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${serverURL}/dashboard`)
  // 侧栏入口（加工费分组与价格表同一组）
  await page.locator('#app-sidebar nav a[href="/processing-fees"]').click()
  await expect(page).toHaveURL(/\/processing-fees$/)
  await expect(page.getByTestId('fee-tab-versions')).toBeVisible()
  // seed:demo 路径建出来的现行版本在列表里，状态是现行
  await expect(page.getByTestId('fee-version-row').filter({ hasText: 'generated-1-uplift-0.30' })).toBeVisible()

  // 从现行版本建草稿：草稿建好并自动打开、处于可编辑状态。
  // 草稿的版本号是派生的（来源版本 +draftN），不带用例标记——按刚建出来的那份查 ID 与版本号：
  // 发布那一步靠版本号定位行（hasText marker 定位不到），收尾按 ID 删
  await page.getByTestId('fee-create-draft').click()
  await expect(page.getByTestId('fee-detail')).toBeVisible()
  await expect(page.getByTestId('fee-save-draft')).toBeVisible()
  const pool = getDbPool()
  const draft = await pool.query("SELECT id, version FROM processing_fee_lists WHERE status = 'draft' AND created_from_id = $1 ORDER BY created_at DESC LIMIT 1", [originalActiveId])
  const draftId = String(draft.rows[0].id)
  const draftVersion = String(draft.rows[0].version)
  draftIds.push(draftId)

  // 整份编辑：把第一条基线的单件加工费改一个数，保存
  const feeInput = page.getByTestId('fee-detail').locator('input[inputmode="decimal"]').first()
  await feeInput.fill('9.99')
  await page.getByTestId('fee-save-draft').click()
  await expect(page.locator('p[style*="var(--ok"]').first()).toBeVisible()

  // 统一上调：金额与原因
  await page.getByTestId('fee-uplift').click()
  // 原因没填会被前端拦下
  await expect(page.locator('p[role="alert"]')).toBeVisible()
  await page.getByTestId('fee-detail').locator('form input[aria-label]').nth(1).fill('端到端核对的统一上调')
  await page.getByTestId('fee-uplift').click()

  // 发布：确认框（发布之后不可改），确认后列表里这份草稿变成现行
  page.once('dialog', (dialog) => dialog.accept())
  const draftRow = page.getByTestId('fee-version-row').filter({ hasText: draftVersion }).first()
  await draftRow.getByRole('button', { name: /发布|Publish/ }).click()
  await expect(draftRow.filter({ hasText: /现行|Active/ })).toBeVisible()
  await page.close()
  await context.close()
})

test('管理员：加工费代码的登记与人工映射', async ({ browser }) => {
  const context = await session(browser, adminEmail)
  const page = await context.newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${serverURL}/processing-fees`)
  await page.getByTestId('fee-tab-codes').click()
  // 登记一批（幂等接口；页面提示登记条数）
  await page.getByTestId('fee-register-codes').locator('xpath=preceding::textarea[1]').fill(`${marker}-SMT-0603, ${marker}-fee2`)
  await page.getByTestId('fee-register-codes').click()
  await expect(page.locator('td.mono').filter({ hasText: `${marker}-SMT-0603` })).toBeVisible()
  // 设映射：规则下拉选「人工确认对不上」之外的某条，保存后该行当前映射换掉
  const row = page.locator('tr').filter({ has: page.locator('td.mono', { hasText: `${marker}-SMT-0603` }) })
  await row.locator('select').selectOption({ index: 1 })
  await row.getByRole('button', { name: /保存|Save/ }).click()
  await expect(page.locator('p[style*="var(--ok"]').first()).toBeVisible()
  await page.close()
  await context.close()
})

test('手机宽度：加工费规则库的两个页签都不横向滚动', async ({ browser }) => {
  const context = await session(browser, adminEmail)
  const page = await context.newPage()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${serverURL}/processing-fees`)
  await expect(page.getByTestId('fee-tab-versions')).toBeVisible()
  const noHorizontalScroll = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.clientWidth))
  await noHorizontalScroll()
  await page.getByTestId('fee-tab-codes').click()
  await expect(page.getByTestId('fee-register-codes')).toBeVisible()
  await noHorizontalScroll()
  await page.close()
  await context.close()
})
