import { test, expect, type Locator, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { chooseLanguage, expectLanguageMenuAligned, measureLanguageMenu, openLanguageMenu } from '../helpers/languageSwitcher'
import {
  expectNoPageOverflow,
  expectSiteHeaderContained,
  expectSiteHeaderFit,
  expectSiteHeaderShape,
  widenPageText,
} from '../helpers/pageOverflow'
import { cleanupTestUser, seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
// 官网上不登录就能打开的页面（能力详情页拿正则与焊接两页代表）
const publicRoutes = ['/', '/product', '/product/regex', '/product/solder', '/solutions', '/deploy', '/devplan', '/demo', '/login', '/register']

// 给几种语言各下好语言 Cookie，逐档宽度、逐页量页面级的横向溢出；widen 为真时每页先把文字人为加宽。
// scripts 为假时（脚本文件被拦下来的那一遍）不等页头的分档、不量页头的高度与折行（那时按样式表的兜底排，账号区可以折行），
// 只量各块的内容在自己的盒子里、块与块不压叠
const checkSiteNoOverflow = async (page: Page, locales: string[], widths: number[], widen: boolean, scripts = true) => {
  for (const locale of locales) {
    await page.context().clearCookies()
    await page.context().addCookies([
      { name: 'autobom-locale', value: locale, url: serverURL },
      { name: 'payload-lng', value: locale, url: serverURL },
    ])
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      for (const route of publicRoutes) {
        await page.goto(`${serverURL}${route}`)
        const where = `${locale} ${route} ${width}px${widen ? '（文字加宽）' : ''}`
        // 先等页头的脚本量完分档（components/SiteHeaderFit.tsx），再加宽文字（它会让页头重量一次）、再量
        if (scripts) {
          await expectSiteHeaderFit(page, where)
        } else if (await page.locator('.site-header').count()) {
          // 脚本文件确实没有执行：页头上没有分档（否则这一遍量成了上一遍）
          expect(await page.locator('.site-header').getAttribute('data-fit'), `${where}：页头上不该有分档`).toBeNull()
        }
        if (widen) await widenPageText(page)
        await expectNoPageOverflow(page, where)
        if (scripts) await expectSiteHeaderShape(page, where)
        else await expectSiteHeaderContained(page, where)
      }
    }
  }
}

test.describe('守卫与公开页', () => {
  test('homepage 与认证入口可访问', async ({ page }) => {
    await page.goto(serverURL)
    await expect(page).toHaveTitle(/AutoBOM/)
    // 首屏是一句价值主张（h1），品牌名在顶栏
    await expect(page.getByRole('heading', { level: 1, name: /可追溯的标准物料清单/ })).toBeVisible()
    await expect(page.locator('.site-header .brand-name')).toHaveText('AutoBOM')
    // 官网的页脚链接到独立的文档站，而不是只有应用内的帮助页
    await expect(page.locator('.site-footer a[href^="/docs/"]').first()).toBeVisible()
    // 官网是一个整体的站点：顶栏列出四个子页面，当前页面的那一项带 aria-current
    const nav = page.locator('.site-nav')
    await expect(nav.getByRole('link', { name: '产品', exact: true })).toHaveAttribute('href', '/product')
    await expect(nav.getByRole('link', { name: '解决方案', exact: true })).toHaveAttribute('href', '/solutions')
    await expect(nav.getByRole('link', { name: '部署与支持', exact: true })).toHaveAttribute('href', '/deploy')
    await expect(nav.getByRole('link', { name: '发版计划', exact: true })).toHaveAttribute('href', '/devplan')
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(0)

    for (const [route, navLabel] of [
      ['/product', '产品'],
      ['/solutions', '解决方案'],
      ['/deploy', '部署与支持'],
      ['/devplan', '发版计划'],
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

  test('发版计划页：Windows 客户端优先推进与 Android 搁置为 TODO，已发布版本链到公开仓库的 tag', async ({ page }) => {
    const response = await page.goto(`${serverURL}/devplan`)
    expect(response?.status()).toBe(200)
    await expect(page.locator('[data-testid="devplan-page"]')).toBeVisible()
    await expect(page.locator('.site-nav [aria-current="page"]')).toHaveText('发版计划')
    // 推进中 / 规划中：Windows 桌面客户端（优先开发）与 Web 下一迭代；Windows 卡片带客户端仓库与下载链接
    const planned = page.getByTestId('devplan-planned')
    await expect(planned.locator('li.devplan-item')).toHaveCount(2)
    await expect(planned.locator('li.devplan-item').first()).toContainText('Windows 桌面客户端')
    await expect(planned).toContainText('离线本地模式')
    await expect(planned).toContainText('Setup.exe')
    await expect(planned).toContainText('Web 平台迭代')
    await expect(page.getByTestId('devplan-repo-windows')).toHaveAttribute('href', /github\.com\/.+\/AutoBOM-Windows$/)
    await expect(page.getByTestId('devplan-downloads-windows')).toHaveAttribute('href', '/assets/autobom/windows/')
    // 规划中 / 推进中的卡片没有 Release 版本标签链接（客户端仓库与下载是普通入口按钮）
    await expect(planned.locator('a[data-testid^="devplan-tag-"]')).toHaveCount(0)
    // 搁置（TODO）：Android APP 暂不启动、不做日期跟踪
    const todo = page.getByTestId('devplan-todo')
    await expect(todo.locator('li.devplan-item')).toHaveCount(1)
    await expect(todo).toContainText('Android APP 适配计划')
    await expect(todo).toContainText('暂不启动')
    await expect(todo).toContainText('TODO')
    await expect(page.getByTestId('devplan-todo-note-android')).toContainText('TODO')
    await expect(todo.locator('a.devplan-tag')).toHaveCount(0)
    // 已发布版本：倒序的主要版本，最新的 v2.40.0 链接到公开仓库的 Release 标签
    const released = page.getByTestId('devplan-released')
    await expect(released.locator('li.devplan-item').first()).toContainText('v2.40.0')
    const tag = page.getByTestId('devplan-tag-v2.40.0')
    await expect(tag).toBeVisible()
    await expect(tag).toHaveAttribute('href', /\/releases\/tag\/v2\.40\.0$/)
    await expect(tag).toHaveAttribute('target', '_blank')
    await expect(page.getByTestId('devplan-tag-v2.39.0')).toHaveAttribute('href', /\/releases\/tag\/v2\.39\.0$/)
    await expect(page.getByTestId('devplan-tag-v2.36.1')).toHaveAttribute('href', /\/releases\/tag\/v2\.36\.1$/)
    await expect(page.getByTestId('devplan-tag-v2.35.0')).toHaveAttribute('href', /\/releases\/tag\/v2\.35\.0$/)
    // 页脚的产品一组与顶栏取自同一份登记表
    await expect(page.locator('.site-footer a[href="/devplan"]')).toBeVisible()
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

  // 手机上每一页都不能出横向滚动（320px 那一档是最窄的一类手机）；中文的文字短，这一条主要守布局本身
  test('官网在手机宽度下没有页面级横向溢出', async ({ page }) => {
    await checkSiteNoOverflow(page, ['zh'], [320, 360, 390], false)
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
    // Playwright 的浏览器默认按浅色系统模拟：跟随系统时是浅色，点一下切到深色（自己选的，不再跟随系统）
    await expect(inMenu).toHaveAttribute('aria-pressed', 'false')
    await inMenu.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
    await expect(inMenu).toHaveAttribute('aria-pressed', 'true')
    await expectNoPageOverflow(page, '窄屏菜单开着')
  })

  // 语言下拉的左缘贴着按钮的左缘（v2.30.1 起；此前右缘对齐，菜单比按钮宽，向左伸出六七十像素，看着像偏到了一边），
  // 并且不伸出屏幕。官网与登录页右上角两处页头在四种语言下、五档宽度各量一次；工作台页头的那一处
  // 在登录后「官网页头与工作台页头的右上角控件一致」那条里量（按钮贴着屏幕右边时整体左移的一支只在这里量）
  test('语言下拉的左缘与按钮对齐，不伸出屏幕', async ({ page }) => {
    for (const locale of ['zh', 'en', 'fr', 'de']) {
      await page.context().clearCookies()
      await page.context().addCookies([
        { name: 'autobom-locale', value: locale, url: serverURL },
        { name: 'payload-lng', value: locale, url: serverURL },
      ])
      for (const width of [1280, 1024, 981, 641, 561]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(serverURL)
        await expectLanguageMenuAligned(page, `官网 ${locale} ${width}`)
        await page.goto(`${serverURL}/login`)
        await expectLanguageMenuAligned(page, `登录页 ${locale} ${width}`)
      }
    }

    // 按钮贴着屏幕右边（菜单左缘对齐之后伸出屏幕）：组件把菜单整体左移，右边留出边距。
    // 平时三处页头的按钮都离屏幕右边有一段距离，走不到这一支；登录页右上角只放着语言切换器与主题按钮，
    // 把主题按钮藏掉，语言按钮就落到离屏幕右边 16px 的地方
    await page.setViewportSize({ width: 640, height: 900 })
    await page.goto(`${serverURL}/login`)
    await page.addStyleTag({ content: '.auth-tools > .theme-toggle-wrap { display: none !important; }' })
    const trigger = page.locator('.auth-tools .lang-switch-trigger')
    const nearEdge = await trigger.evaluate((node) => document.documentElement.clientWidth - node.getBoundingClientRect().right)
    expect(nearEdge, '按钮要贴着屏幕右边才量得出整体左移').toBeLessThan(112)
    expect((await measureLanguageMenu(page)).fits, '菜单左缘对齐按钮时伸出屏幕').toBe(false)
    await page.keyboard.press('Escape')
    await expectLanguageMenuAligned(page, '登录页 按钮贴着屏幕右边')
  })

  // 页头里的控件带着文字的时候（第 195 节），文字最长的法文、德文里页头在中等宽度下曾经放不下（合并之后六种语言 × 二十四档宽度
  // 逐个量出来的：法文到 1200px、德文到 1150px 都出横向滚动）。v2.24.0 的这一条只量首页，云端检查的 Linux 机器上文字更宽、
  // 首页 360px 一档红了（见下一条）：现在每一页都量。页头按放不放得下分档（components/SiteHeaderFit.tsx）：v2.30.1 起主题按钮是
  // 不带文字的图标按钮，放不下时直接把导航收进右上角的菜单
  test('官网在法文、德文下从手机到笔记本宽度都没有页面级横向溢出', async ({ page }) => {
    test.setTimeout(240_000)
    await checkSiteNoOverflow(page, ['fr', 'de'], [320, 360, 641, 981, 1024, 1100, 1180, 1279, 1280], false)
  })

  // 云端检查的 Linux 机器上没有 Windows 的字体，文字落到更宽的 DejaVu Sans 上：v2.24.0 在开发机上怎么量都没有溢出，
  // 推上去却红了（首页德文 360px，横向溢出 25 像素）。开发机上把文字人为加宽两成上下，同一批页面与宽度再量一遍；
  // 页头另按这一行实际放不放得下分档（components/SiteHeaderFit.tsx），加宽之后它重量一次
  test('官网的文字加宽之后，法文、德文下从手机到笔记本宽度都没有页面级横向溢出', async ({ page }) => {
    test.setTimeout(300_000)
    await checkSiteNoOverflow(page, ['fr', 'de'], [320, 360, 641, 981, 1024, 1100, 1180, 1279, 1280], true)
  })

  // 页头的分档是脚本量的：脚本执行之前没有 data-fit，页头按样式表的兜底排——账号区在页头的高度里自己折行、导航条目里的文字
// 可以折行。每个访问者的首屏先看到的就是这一瞬，所以把应用的脚本文件全部拦下来（页面上没有脚本执行）再量一遍。
// 不用「禁用浏览器的脚本」那一种做法：那样 Playwright 自己也加不了样式、量不了尺寸
test.describe('脚本没有执行', () => {
  test('官网的脚本没有执行时，法文、德文在手机到笔记本宽度都没有页面级横向溢出', async ({ page }) => {
    test.setTimeout(300_000)
    await page.route((url) => url.pathname.startsWith('/_next/static/') && url.pathname.endsWith('.js'), (route) => route.abort())
    await checkSiteNoOverflow(page, ['fr', 'de'], [320, 360, 641, 981, 1024, 1100, 1180, 1279, 1280], true, false)
  })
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
    // 主题按钮的形状：整只按钮的宽高、里面的文字（图标按钮没有文字）与图标的枚数
    const shapeOf = (locator: Locator) =>
      locator.evaluate((node) => ({
        size: [Math.round(node.getBoundingClientRect().width), Math.round(node.getBoundingClientRect().height)],
        text: (node.textContent ?? '').trim(),
        icons: node.querySelectorAll('svg').length,
      }))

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

    // 登录后官网：通知铃铛出现，与工作台页头的同一个组件；三处的尺寸在这里量好。主题按钮是不带文字的图标按钮（v2.30.1）：
    // 32×28 的方块里只有一枚图标；登录后账号区变宽，语言下拉仍与按钮的左缘对齐
    await page.goto(serverURL)
    const siteBell = page.locator('.site-header .notif-bell-button')
    await expect(siteBell).toBeVisible()
    const site = { lang: await boxOf(siteLang), theme: await boxOf(siteTheme), bell: await boxOf(siteBell) }
    expect(await shapeOf(siteTheme), '官网页头的主题按钮是只有图标的 32×28 方块').toEqual({ size: [32, 28], text: '', icons: 1 })
    await expectLanguageMenuAligned(page, '登录后的官网页头')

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
    expect(await shapeOf(workTheme), '侧栏底栏的主题按钮与官网页头的是同一枚图标方块').toEqual({ size: [32, 28], text: '', icons: 1 })
    await expectLanguageMenuAligned(page, '工作台页头')
  })

  // 侧栏底栏的主题按钮改成不带文字的图标按钮之后（v2.30.1），它回到版本号的同一行、靠底栏的右边。v2.24.0 到 v2.30.0
  // 它带着当前档位的文字（法文 « Automatique » 最长）：起初与版本号同一行，中文 134px 刚好放得下、英日法德文放不下，按钮的右边
  // 被侧栏的边裁掉（v2.24.0 重截 README 截图时看出来的；之前六种语言的宽度扫描量的是页面级溢出，裁切发生在侧栏自己的滚动容器里，
  // 量不出来），后来独占一行。底栏钉在侧栏底部、只有导航自己滚动——管理员账号的导航在 900px 高的窗口里就超出首屏，原先整条侧栏
  // 一起滚，要滚动侧栏才找得到主题按钮。六种语言各量一次：按钮整只在底栏的内容盒里、图标没有被截断、与版本号同一行、底栏没有
  // 横向溢出、不用滚动就看得见；按钮上读得出来的名字与悬停说明按语言取词。手机宽度的抽屉（底栏里另有登出按钮）与收起的侧栏再量
  test('侧栏底栏的主题图标在六种语言里都与版本号同一行、不被裁掉、不用滚动就看得见', async ({ page }) => {
    const measure = () =>
      page.locator('.sidebar-footer').evaluate((footer) => {
        const toggle = footer.querySelector('.theme-toggle')
        const icon = toggle?.querySelector('svg')
        const version = footer.querySelector('.sidebar-version')
        if (!(toggle instanceof HTMLElement) || !(icon instanceof SVGElement) || !(version instanceof HTMLElement)) return null
        const foot = footer.getBoundingClientRect()
        const box = toggle.getBoundingClientRect()
        const iconBox = icon.getBoundingClientRect()
        const versionBox = version.getBoundingClientRect()
        const style = getComputedStyle(footer)
        return {
          // 按钮的右边越过底栏内容盒的右边，就是被侧栏裁掉了
          pastRight: box.right - (foot.right - parseFloat(style.paddingRight)),
          pastBottom: box.bottom - (foot.bottom - parseFloat(style.paddingBottom)),
          size: [Math.round(box.width), Math.round(box.height)],
          // 图标整只在按钮里
          iconInside: iconBox.left >= box.left && iconBox.right <= box.right && iconBox.top >= box.top && iconBox.bottom <= box.bottom,
          // 底栏自己没有横向溢出
          overflow: footer.scrollWidth - footer.clientWidth,
          // 底栏整条在窗口里：钉在侧栏底部，不用滚动就看得见
          inViewport: foot.top >= -0.5 && foot.bottom <= window.innerHeight + 0.5,
          // 版本号在按钮的左边、上下都在按钮的高度范围里：同一行
          sameRow: versionBox.right <= box.left && versionBox.top >= box.top - 0.5 && versionBox.bottom <= box.bottom + 0.5,
          // 收起后底栏竖排：版本圆点在按钮上方
          stacked: versionBox.bottom <= box.top + 0.5,
        }
      })

    const expectInside = async (name: string, layout: 'row' | 'stacked') => {
      await expect(page.locator('.sidebar-footer .theme-toggle')).toBeVisible()
      const result = await measure()
      if (!result) throw new Error(`${name}：底栏里没有找到主题按钮`)
      expect(result.size, `${name}：按钮是 32×28 的图标方块`).toEqual([32, 28])
      expect(result.pastRight, `${name}：按钮的右边在底栏里`).toBeLessThanOrEqual(0.5)
      expect(result.pastBottom, `${name}：按钮的下边在底栏里`).toBeLessThanOrEqual(0.5)
      expect(result.iconInside, `${name}：图标没有被截断`).toBe(true)
      expect(result.overflow, `${name}：底栏没有横向溢出`).toBeLessThanOrEqual(0)
      expect(result.inViewport, `${name}：底栏不用滚动就看得见`).toBe(true)
      if (layout === 'row') expect(result.sameRow, `${name}：主题图标与版本号同一行`).toBe(true)
      else expect(result.stacked, `${name}：收起后版本圆点在主题图标上方`).toBe(true)
    }

    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    // 没有选过就是跟随系统（Playwright 的浏览器默认按浅色系统模拟）：读屏用的名字与悬停的说明按六种语言各核一遍
    const texts: Record<string, [string, string]> = {
      zh: ['切换深色与浅色', '跟随系统：浅色，切换到深色主题'],
      en: ['Toggle dark and light theme', 'Following the system: Light — Switch to dark theme'],
      ja: ['ダークとライトを切り替え', 'システムに従う：ライト、ダークテーマに切り替え'],
      fr: ['Basculer entre le thème sombre et clair', 'Suit le système : Clair — Passer au thème sombre'],
      de: ['Zwischen dunklem und hellem Design wechseln', 'Folgt dem System: Hell — Zum dunklen Design wechseln'],
      ko: ['어두움과 밝음 전환', '시스템 설정을 따름: 밝음, 어두운 테마로 전환'],
    }
    const cookiesFor = (locale: string) => [
      { name: 'autobom-locale', value: locale, url: serverURL },
      { name: 'payload-lng', value: locale, url: serverURL },
    ]

    for (const [locale, [label, title]] of Object.entries(texts)) {
      await page.context().addCookies(cookiesFor(locale))
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`${serverURL}/dashboard`)
      const toggle = page.locator('.sidebar-footer .theme-toggle')
      await expect(toggle).toHaveAttribute('aria-label', label)
      await expect(toggle).toHaveAttribute('title', title)
      // 浅色下是太阳；跟随系统中，角上有小圆点
      await expect(toggle.locator('svg')).toHaveAttribute('data-icon', 'sun')
      await expect(toggle.locator('.theme-toggle-auto')).toBeVisible()
      await expectInside(`${locale} 1440`, 'row')
    }

    for (const locale of ['en', 'ja', 'fr', 'de']) {
      await page.context().addCookies(cookiesFor(locale))
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${serverURL}/dashboard`)
      await page.getByTestId('sidebar-menu').click()
      await expect(page.locator('#app-sidebar .sidebar-logout')).toBeVisible()
      await expectInside(`${locale} 390 抽屉`, 'row')
    }

    // 收起成只留图标的一条：底栏竖排，版本圆点在上、主题图标在下
    await page.context().addCookies(cookiesFor('fr'))
    await page.addInitScript(() => window.localStorage.setItem('autobom-sidebar', 'collapsed'))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'collapsed')
    await expectInside('fr 1440 收起', 'stacked')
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
