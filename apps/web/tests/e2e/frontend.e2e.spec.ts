import { test, expect, type Locator } from '@playwright/test'

import { login } from '../helpers/login'
import { chooseLanguage, openLanguageMenu } from '../helpers/languageSwitcher'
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

  // 窄屏（640px 及以下）官网页头只留品牌、语言与汉堡菜单：右上角的主题按钮收起来，主题切换在折叠菜单里仍可用，菜单开着也不出横向滚动
  test('官网窄屏的主题切换在折叠菜单里可用', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(serverURL)
    await expect(page.locator('.site-header .site-actions > .theme-toggle-wrap')).toBeHidden()
    await expect(page.locator('.site-header .site-actions > .lang-switch')).toBeVisible()

    await page.locator('.site-menu summary').click()
    const inMenu = page.locator('.site-menu .theme-toggle')
    await expect(inMenu).toBeVisible()
    await inMenu.click()
    await page.getByRole('menuitemradio', { name: '深色' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  // 主题按钮带着文字之后（第 195 节），文字最长的法文、德文里页头在中等宽度下曾经放不下（合并之后六种语言 × 二十四档宽度
  // 逐个量出来的：法文到 1200px、德文到 1150px 都出横向滚动）；现在 1280px 以下只留图标。这里在这两种语言下各量几档宽度，
  // 360px 那一档另管首页数字带里的长词
  test('官网在法文、德文下从手机到笔记本宽度都没有页面级横向溢出', async ({ page }) => {
    for (const locale of ['fr', 'de']) {
      await page.context().addCookies([
        { name: 'autobom-locale', value: locale, url: serverURL },
        { name: 'payload-lng', value: locale, url: serverURL },
      ])
      for (const width of [360, 390, 641, 981, 1100, 1200, 1279, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(serverURL)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        expect(overflow, `${locale} ${width}`).toBeLessThanOrEqual(0)
      }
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
    // 自绘的语言下拉列出全部六种语言，每种语言写成它自己的名字
    const menu = await openLanguageMenu(page)
    await expect(menu.locator('.lang-switch-option')).toHaveText(sixLanguages)

    // 切到英文之后这一节是英文，切换器仍列全部六种语言
    await chooseLanguage(page, 'en')
    await expect(page.locator('#co-create h2').first()).toHaveText(/open source/i)
    await expect(page.locator('#co-create .co-card h3').first()).toHaveText(/gets in the way/i)
    const menuAgain = await openLanguageMenu(page)
    await expect(menuAgain.locator('.lang-switch-option')).toHaveText(sixLanguages)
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

  // 页头统一（第 195 节）：官网与工作台的右上角是同一组组件——语言切换器、通知铃铛在两边的页头上，主题按钮官网在页头右上角、
  // 工作台在侧栏底栏。触发按钮的圆角与高度按 computed style 实测一致（官网不再给它们另配胶囊尺寸）。铃铛只在登录后出现。
  // 页头里的主题按钮有两份（右上角一份、窄屏的折叠菜单里一份，宽屏下后一份被样式表收起但一直在文档里），量的是右上角的那一份；
  // 尺寸在各自页面上量好再比对（离开页面之后定位器就找不到那一页的元素了）
  test('官网页头与工作台页头的右上角控件一致', async ({ page }) => {
    const boxOf = (locator: Locator) =>
      locator.evaluate((node) => {
        const style = getComputedStyle(node)
        return { radius: style.borderRadius, height: Math.round(node.getBoundingClientRect().height) }
      })

    // 官网（未登录）：语言、主题两组控件都在，铃铛与头像还没有
    await page.goto(serverURL)
    const siteLang = page.locator('.site-header .site-actions > .lang-switch .lang-switch-trigger')
    const siteTheme = page.locator('.site-header .site-actions > .theme-toggle-wrap .theme-toggle')
    await expect(siteLang).toBeVisible()
    await expect(siteTheme).toBeVisible()
    await expect(page.locator('.site-header .notif-bell')).toHaveCount(0)

    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    // 登录后官网：通知铃铛出现，与工作台页头的同一个组件；三处的尺寸在这里量好
    await page.goto(serverURL)
    const siteBell = page.locator('.site-header .notif-bell-button')
    await expect(siteBell).toBeVisible()
    const site = { lang: await boxOf(siteLang), theme: await boxOf(siteTheme), bell: await boxOf(siteBell) }

    await page.goto(`${serverURL}/dashboard`)
    const workLang = page.locator('.work-header .lang-switch-trigger')
    const workTheme = page.locator('.sidebar-footer .theme-toggle')
    const workBell = page.locator('.work-header .notif-bell-button')
    await expect(workLang).toBeVisible()
    await expect(workTheme).toBeVisible()
    await expect(workBell).toBeVisible()

    expect(await boxOf(workLang), '语言触发按钮的圆角与高度一致').toEqual(site.lang)
    expect(await boxOf(workTheme), '主题按钮的圆角与高度一致').toEqual(site.theme)
    expect(await boxOf(workBell), '通知铃铛的圆角与高度一致').toEqual(site.bell)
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
