import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { seedComparePair } from '../helpers/seedComparePair'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'
import { login } from '../helpers/login'

const base = 'http://localhost:3000'

// 蓝图阶段 5 第二轮（N5-02 换版对比与结论沿用）：对比页识别五类差异，一键沿用把旧版未变化行的人工结论写进新版
test.describe('BOM version compare & carry-over', () => {
  let page: Page
  let cleanup: (() => Promise<void>) | null = null
  let baseBomId = ''
  let targetBomId = ''

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const seeded = await seedComparePair(`e2e-cmp-${Date.now().toString(36)}`, String(reviewer.docs[0].id))
    cleanup = seeded.cleanup
    baseBomId = seeded.seed.baseBomId
    targetBomId = seeded.seed.targetBomId

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    await cleanup?.()
    await cleanupTestUser()
  })

  test('the compare page shows diff KPIs and rows for two revisions', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await expect(page.locator('h1').first()).toContainText('BOM version compare')
    // 未变化 1、位号移动 0、变更 1、新增 1、删除 1、可沿用 1
    const cards = page.locator('.metric-grid .card')
    await expect(cards).toHaveCount(6)
    await expect(cards.nth(0).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(2).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(3).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(4).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(5).locator('.metric-value')).toHaveText('1')
    // 默认只看差异：变更 1 行 + 新增 1 行 + 删除 1 行
    const table = page.getByTestId('cmp-table')
    await expect(table.locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="removed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="unchanged"]')).toHaveCount(0)
    // 勾掉「仅看差异」后未变化行出现，并带可沿用标记
      await page.getByTestId('cmp-only-diff').uncheck()
      await expect(table.locator('tbody tr[data-kind="unchanged"]')).toHaveCount(1)
      // 数量是 1：英文用单数（1 row），不再是「1 rows」
      await expect(page.getByTestId('cmp-carry')).toContainText('(1 row)')
      await expect(page.getByTestId('cmp-carry')).not.toContainText('(1 rows)')
    })

  test('carry-over writes the baseline decision onto the unchanged target row', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    const carry = page.getByTestId('cmp-carry')
    await expect(carry).toContainText('(1 row)')
    page.once('dialog', (dialog) => dialog.accept())
    await carry.click()
    await expect(page.getByRole('status')).toContainText('Carried over — decisions: 1')
    // 沿用后可沿用数归零、按钮置灰
    await expect(carry).toBeDisabled()

    // 数据库里：新版 R1 已有人工结论、状态已确认
    const payload = await getPayload({ config })
    const rows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: targetBomId } }, limit: 10, depth: 0, overrideAccess: true })
    const r1 = rows.docs.find((row) => row.refdes === 'R1')
    expect(r1?.currentStatus).toBe('confirmed')
    const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: String(r1?.id) } }, limit: 5, depth: 0, overrideAccess: true })
    expect(reviews.totalDocs).toBe(1)
    expect(reviews.docs[0].action).toBe('confirm_candidate')
    // 变更行（R2）与新增行（L1）没有被沿用
    const r2 = rows.docs.find((row) => row.refdes === 'R2')
    expect(r2?.currentStatus).toBe('matched')
  })

  test('anonymous compare API returns 401 and a scoped-out BOM is 404', async () => {
    const anonymous = await page.context().browser()!.newContext()
    const res = await anonymous.request.get(`${base}/api/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    expect(res.status()).toBe(401)
    const carry = await anonymous.request.post(`${base}/api/bom/${targetBomId}/carry-over`, { headers: { Origin: base }, data: { baseBomId: baseBomId } })
    expect(carry.status()).toBe(401)
    await anonymous.close()

    // 登录态下，不存在的 BOM 返回 404（带 cookie 的接口请求要带 Origin：应用校验请求来源）
    const missing = await page.context().request.get(`${base}/api/bom/compare?base=00000000-0000-4000-8000-000000000000&target=${targetBomId}`, {
      headers: { Origin: base },
    })
    expect(missing.status()).toBe(404)
  })
})
