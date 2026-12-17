import { expect, test, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { cleanupDraft, seedDraft } from '../helpers/seedDraftVersion'
import { seedTestUser, cleanupTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 蓝图阶段 4 收官（N4-03 / N4-04）的后台界面：基准与规则质量视图、规则版本编辑页的「发布前仿真」。
// 黄金基准不依赖数据库，空库上也一定通过；仿真在没有已发布版本时按钮置灰，接口侧按 403 / 404 把关
test.describe('Benchmarks & pre-publish simulation', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    // 后台语言钉成英文：下面按英文文案断言（默认跟随浏览器 Accept-Language，这里不让它依赖运行环境）
    await context.addCookies([{ name: 'payload-lng', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  test('the benchmark view shows the golden gate and the rule-quality tables', async () => {
    await page.goto(`${base}/admin/benchmark`)
    await expect(page.locator('h1').first()).toContainText('Benchmarks & rule quality')
    // 黄金基准闸门：12 条锁定样本在空库上也全部通过
    const gate = page.locator('.ab__kpi', { hasText: 'Benchmark gate' })
    await expect(gate.locator('.ab-pill')).toHaveText('Passed')
    await expect(page.locator('.ab-pill', { hasText: 'Failed' })).toHaveCount(0)
    // 12 条样本逐行列出，每条都标 Pass
    await expect(page.locator('.ab-table tbody tr').first()).toBeVisible()
    const rows = page.locator('.ab__card', { hasText: 'Golden benchmark' }).locator('tbody tr')
    await expect(rows).toHaveCount(12)
    // 规则有效性两张表（分类规则、按来源）与口径说明。CI 是空库、规则表是空态：
    // 「同名规则合并成一行、命中不摊到每一条」这条口径由集成用例与反向验证守，这里只核对骨架与口径说明
    const effectiveness = page.locator('.ab__card', { hasText: 'Classification rule effectiveness' })
    await expect(effectiveness).toBeVisible()
    await expect(effectiveness).toContainText('a hit means the candidate')
    await expect(page.locator('.ab__card', { hasText: 'By match source' })).toBeVisible()
  })

  test('the benchmark view is unreachable without the admin session', async () => {
    const anonymous = await page.context().browser()!.newContext()
    const res = await anonymous.request.get(`${base}/admin/benchmark`, { maxRedirects: 0 }).catch(() => null)
    // 统一入口把未登录访问 /admin/… 转到登录页
    expect(res === null || res.status() === 307 || res.status() === 302 || res.status() === 401).toBe(true)
    await anonymous.close()
  })

  test('pre-publish simulation: button present on a draft, API answers 404 for unknown versions', async () => {
    const draftId = await seedDraft()
    try {
      await page.goto(`${base}/admin/collections/rule-versions/${draftId}`)
      const bar = page.locator('.ab-life')
      await expect(bar).toBeVisible()
      // 仿真入口在生命周期条里（没有已发布版本可比时置灰，但入口本身必须在）
      await expect(bar.getByTestId('simulate-open')).toBeAttached()

      // 接口：不存在的草稿 404；规则有效性与仿真接口都能在登录态下访问
      const missing = await page.context().request.post(`${base}/api/rule-versions/00000000-0000-4000-8000-000000000000/simulate`, {
        headers: { Origin: base },
        data: {},
      })
      expect(missing.status()).toBe(404)

      const effectiveness = await page.context().request.get(`${base}/api/rules/effectiveness`, { headers: { Origin: base } })
      expect(effectiveness.status()).toBe(200)
      const body = (await effectiveness.json()) as { summary: { totalRules: number }; classificationRules: unknown[] }
      expect(body.summary).toBeDefined()
      expect(Array.isArray(body.classificationRules)).toBe(true)
    } finally {
      await cleanupDraft(draftId)
    }
  })

  test('pre-publish simulation: without permission the APIs answer 403', async () => {
    // 匿名上下文：没有登录态 → 401（仿真 / 有效性 / 视图都要求登录）
    const anonymous = await page.context().browser()!.newContext()
    const res = await anonymous.request.post(`${base}/api/rule-versions/00000000-0000-4000-8000-000000000000/simulate`, {
      headers: { Origin: base },
      data: {},
    })
    expect(res.status()).toBe(401)
    const eff = await anonymous.request.get(`${base}/api/rules/effectiveness`, { headers: { Origin: base } })
    expect(eff.status()).toBe(401)
    await anonymous.close()
  })
})
