import { test, expect } from '@playwright/test'

import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'

test.describe('守卫与公开页', () => {
  test('homepage 与认证入口可访问', async ({ page }) => {
    await page.goto(serverURL)
    await expect(page).toHaveTitle(/AutoBOM/)
    // 首屏是一句价值主张（h1），品牌名在顶栏
    await expect(page.getByRole('heading', { level: 1, name: /可追溯的标准物料清单/ })).toBeVisible()
    await expect(page.locator('.site-header .brand-name')).toHaveText('AutoBOM')
    // 官网的页脚链接到独立的文档站，而不是只有应用内的帮助页
    await expect(page.locator('.site-footer a[href^="/docs/"]').first()).toBeVisible()
    // 官网是一个整体的站点：顶栏列出三个子页面，当前页面的那一项带 aria-current
    const nav = page.locator('.site-nav')
    await expect(nav.getByRole('link', { name: '产品', exact: true })).toHaveAttribute('href', '/product')
    await expect(nav.getByRole('link', { name: '解决方案', exact: true })).toHaveAttribute('href', '/solutions')
    await expect(nav.getByRole('link', { name: '部署与支持', exact: true })).toHaveAttribute('href', '/deploy')
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(0)

    for (const [route, navLabel] of [
      ['/product', '产品'],
      ['/solutions', '解决方案'],
      ['/deploy', '部署与支持'],
    ] as const) {
      const response = await page.goto(`${serverURL}${route}`)
      expect(response?.status(), route).toBe(200)
      await expect(page.locator('main h1').first(), route).toBeVisible()
      await expect(nav.locator('[aria-current="page"]'), route).toHaveText(navLabel)
    }

    await page.goto(`${serverURL}/login`)
    await expect(page.getByRole('heading', { name: '登录 AutoBOM' })).toBeVisible()

    await page.goto(`${serverURL}/register`)
    await expect(page.getByRole('heading', { name: '注册账号' })).toBeVisible()
  })

  // 特色说明并进了「产品」页：旧地址永久重定向，书签、文档与外链照旧能到
  test('官网的旧地址 /features 永久重定向到 /product', async ({ page }) => {
    for (const [oldPath, newPath] of [
      ['/features', '/product'],
      ['/features/regex', '/product/regex'],
    ]) {
      const response = await page.goto(`${serverURL}${oldPath}`)
      expect(response?.request().redirectedFrom(), oldPath).not.toBeNull()
      await expect(page).toHaveURL(`${serverURL}${newPath}`)
      await expect(page.locator('main h1').first()).toBeVisible()
    }
    // 锚点由浏览器保留：带 #rules 的旧链接落到产品页的规则中心一组
    await page.goto(`${serverURL}/features#rules`)
    await expect(page).toHaveURL(`${serverURL}/product#rules`)
  })

  test('官网在手机宽度下没有页面级横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    for (const route of ['/', '/product', '/product/regex', '/solutions', '/deploy', '/login']) {
      await page.goto(`${serverURL}${route}`)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, route).toBeLessThanOrEqual(0)
    }
  })

  // 首页「一起共建」的四张入口卡各自到位；官网六种语言都有译文，语言切换器列全部六种
  test('首页的共建一节与官网的语言切换器', async ({ page }) => {
    const sixLanguages = ['中文', 'English', '日本語', 'Français', 'Deutsch', '한국어']
    await page.goto(serverURL)
    const cards = page.locator('#co-create .co-card')
    await expect(cards).toHaveCount(4)
    const hrefs = await cards.evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).getAttribute('href') ?? ''))
    expect(hrefs).toHaveLength(4)
    // 前两张到仓库（仓库地址可以用 REPO_URL 换掉，只核对路径），第三张到文档站，第四张到站内的路线图
    expect(hrefs[0]).toMatch(/\/issues\/new\/choose$/)
    expect(hrefs[1]).toMatch(/\/blob\/main\/CONTRIBUTING\.md$/)
    expect(hrefs.slice(2)).toEqual(['/docs/api/open-api', '/deploy#roadmap'])
    // 到仓库去的两张在新标签页打开，站内的两张不另开
    expect(await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('target')))).toEqual(['_blank', '_blank', null, null])
    for (const card of await cards.all()) {
      await expect(card.locator('h3')).not.toBeEmpty()
      await expect(card.locator('p')).not.toBeEmpty()
      await expect(card.locator('.more')).not.toBeEmpty()
    }
    await expect(page.locator('.site-header .lang-switch option')).toHaveText(sixLanguages)

    // 切到英文之后这一节是英文，切换器仍列全部六种语言
    await page.locator('.site-header .lang-switch select').selectOption('en')
    await expect(page.locator('#co-create h2').first()).toHaveText(/open source/i)
    await expect(page.locator('#co-create .co-card h3').first()).toHaveText(/gets in the way/i)
    await expect(page.locator('.site-header .lang-switch option')).toHaveText(sixLanguages)
  })

  test('未登录访问工作台/后台跳转登录页（P0-01）', async ({ page }) => {
    await page.goto(`${serverURL}/dashboard`)
    await page.waitForURL(`${serverURL}/login`)

    // 后台只有一个入口：没登录访问后台页面（含旧地址）转到工作台登录页，并带上原本要去的地址
    await page.goto(`${serverURL}/admin/users`)
    await expect(page).toHaveURL(`${serverURL}/login?next=%2Fadmin%2Fcollections%2Fusers`)
    await page.goto(`${serverURL}/admin`)
    await expect(page).toHaveURL(`${serverURL}/login?next=%2Fadmin`)
  })
})

test.describe('登录后工作台与后台', () => {
  test.beforeAll(async () => {
    await seedTestUser()
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  test('登录后可访问核心工作台页面', async ({ page }) => {
    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    await page.goto(`${serverURL}/dashboard`)
    await expect(page.getByRole('heading', { name: '工作台总览' })).toBeVisible()

    await page.goto(`${serverURL}/bom-import`)
    await expect(page.getByRole('heading', { name: 'BOM 转化' })).toBeVisible()

    await page.goto(`${serverURL}/materials`)
    await expect(page.getByRole('heading', { name: '物料检索' })).toBeVisible()

    await page.goto(`${serverURL}/matching-runs`)
    await expect(page.getByRole('heading', { name: '匹配记录' })).toBeVisible()
  })

  // 后台页面都在 Payload 后台里：账号、导入任务（含数据导入面板）、审计日志是三个集合页。
  // 浏览器默认语言是英文，后台跟随浏览器语言显示英文
  test('登录管理员可访问后台页面（含数据导入面板与创建用户）', async ({ page }) => {
    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    await page.goto(`${serverURL}/admin/collections/users`)
    await expect(page.locator('h1', { hasText: 'Users' }).first()).toBeVisible()
    await expect(page.locator('a[href="/admin/collections/users/create"]').first()).toBeVisible()

    await page.goto(`${serverURL}/admin/collections/import-jobs`)
    await expect(page.locator('h1', { hasText: 'Import Jobs' }).first()).toBeVisible()
    await expect(page.locator('.ab-upload')).toBeVisible()
    await expect(page.locator('.ab-upload').getByText('Data Import').first()).toBeVisible()

    await page.goto(`${serverURL}/admin/collections/audit-logs`)
    await expect(page.locator('h1', { hasText: 'Audit Logs' }).first()).toBeVisible()
  })
})
