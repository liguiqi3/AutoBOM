import { expect, test, type Page } from '@playwright/test'

const serverURL = 'http://localhost:3000'

// 主题的图标切换（v2.30.1 起替代三选一菜单，清单第 202 节）：一个按钮，点一下在深色与浅色之间翻转。
// 没有手动选过（以及 Shift + 点击）时跟随系统，图标角上一个小圆点表示「跟随系统中」。
// 登录页右上角挂着同一个 ThemeToggle（工作台侧栏底栏与官网页头也是它），不用登录就能走完全部交互。
// 存储键 autobom-theme，取值 light / dark / auto；<html> 的 data-theme 写解析后的 light / dark，另写
// data-theme-preference 保存原始取值；前台切换顺手写 payload-theme 的 Cookie（auto 时按 Payload 自己的做法删掉）。
// 系统深浅用 emulateMedia 模拟，不碰系统设置。前置：应用与数据库已在本机起好（同其余端到端用例）；
// 界面语言按 Accept-Language 取 zh-CN，Playwright 的浏览器默认按浅色系统模拟
const toggleOf = (page: Page) => page.locator('.auth-tools .theme-toggle')
const storedPreference = (page: Page) => page.evaluate(() => window.localStorage.getItem('autobom-theme'))
const themeCookie = async (page: Page) => (await page.context().cookies(serverURL)).find((cookie) => cookie.name === 'payload-theme')?.value

test.describe('主题的图标切换', () => {
  test.use({ locale: 'zh-CN' })

  test('没有选过时跟随系统：系统深就显示月亮、按下态，系统切浅实时变，存储里不写值、Cookie 不写', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    const toggle = toggleOf(page)
    await expect(toggle).toBeVisible()
    // 读得出来的名字固定是「切换深色与浅色」；说明里写着当前跟随系统
    await expect(toggle).toHaveAttribute('aria-label', '切换深色与浅色')
    await expect(toggle).toHaveAttribute('title', '跟随系统：深色，切换到浅色主题')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'auto')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(toggle).toHaveAttribute('data-theme-preference', 'auto')
    await expect(toggle.locator('svg')).toHaveAttribute('data-icon', 'moon')
    await expect(toggle.locator('.theme-toggle-auto')).toBeVisible()
    expect(await storedPreference(page)).toBeNull()
    expect(await themeCookie(page)).toBeUndefined()

    // 系统切浅：页面、按钮与图标实时跟着变，仍然跟随系统（小圆点还在），存储里还是没有值
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle.locator('svg')).toHaveAttribute('data-icon', 'sun')
    await expect(toggle).toHaveAttribute('title', '跟随系统：浅色，切换到深色主题')
    await expect(toggle.locator('.theme-toggle-auto')).toBeVisible()
    expect(await storedPreference(page)).toBeNull()
  })

  test('点一下翻转：深色变浅色，存储值、Cookie 与图标一起变，刷新后保持；再点一下回到深色是自己选的，不跟随系统', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    const toggle = toggleOf(page)
    await toggle.click()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle).toHaveAttribute('data-theme-preference', 'light')
    await expect(toggle.locator('svg')).toHaveAttribute('data-icon', 'sun')
    // 不再跟随系统：小圆点收起，说明里改成怎么回到跟随系统
    await expect(toggle.locator('.theme-toggle-auto')).toHaveCount(0)
    await expect(toggle).toHaveAttribute('title', '浅色，切换到深色主题；按住 Shift 点击回到跟随系统')
    expect(await storedPreference(page)).toBe('light')
    expect(await themeCookie(page)).toBe('light')

    // 刷新：内联首屏脚本按存储值先把 data-theme 写回 light（不闪）
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await storedPreference(page)).toBe('light')

    // 再点一下是深色：这时系统也是深色，分不出来；把系统切浅，页面仍是深色才是自己选的
    await toggleOf(page).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
    await expect(toggleOf(page).locator('svg')).toHaveAttribute('data-icon', 'moon')
    expect(await themeCookie(page)).toBe('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await storedPreference(page)).toBe('dark')
  })

  test('系统深色下点一下是浅色（不跟随系统）', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    await toggleOf(page).click()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light')
    expect(await storedPreference(page)).toBe('light')
  })

  test('按住 Shift 点击回到跟随系统：存储值是 auto、Cookie 删掉、页面跟着系统，图标角上的小圆点回来', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    await toggleOf(page).click()
    expect(await storedPreference(page)).toBe('light')

    await toggleOf(page).click({ modifiers: ['Shift'] })
    const toggle = toggleOf(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'auto')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(toggle).toHaveAttribute('data-theme-preference', 'auto')
    await expect(toggle.locator('.theme-toggle-auto')).toBeVisible()
    await expect(toggle).toHaveAttribute('title', '跟随系统：深色，切换到浅色主题')
    expect(await storedPreference(page)).toBe('auto')
    // auto 在 Payload 那边没有取值：Cookie 被删掉（后台回退系统偏好）
    expect(await themeCookie(page)).toBeUndefined()

    // 已经在跟随时按住 Shift 点击不翻转：仍是跟随系统的深色
    await toggle.click({ modifiers: ['Shift'] })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await storedPreference(page)).toBe('auto')

    // 刷新后仍按 auto + 当时的系统渲染
    await page.emulateMedia({ colorScheme: 'light' })
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await storedPreference(page)).toBe('auto')
  })

  test('键盘：回车与空格翻转，Shift + 回车 / 空格回到跟随系统，焦点始终留在按钮上', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    const toggle = toggleOf(page)
    await toggle.focus()

    await page.keyboard.press('Enter')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await storedPreference(page)).toBe('dark')
    await page.keyboard.press('Space')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await storedPreference(page)).toBe('light')

    // 自己接住了组合键：只回到跟随系统，不再按普通点击翻转一次
    await page.keyboard.press('Shift+Enter')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'auto')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await storedPreference(page)).toBe('auto')
    await page.keyboard.press('Shift+Space')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'auto')
    expect(await storedPreference(page)).toBe('auto')
    expect(await page.evaluate(() => document.activeElement?.classList.contains('theme-toggle'))).toBe(true)
  })

  test('两个标签页同步：另一页点成深色，这一页的 data-theme 与按钮的按下态也跟着变', async ({ browser }) => {
    const context = await browser.newContext()
    const page1 = await context.newPage()
    const page2 = await context.newPage()
    await page1.goto(`${serverURL}/login`)
    await page2.goto(`${serverURL}/login`)

    await toggleOf(page2).click()
    await expect(page2.locator('html')).toHaveAttribute('data-theme', 'dark')

    // storage 事件把 data-theme 也同步到第一页，按钮按新的档位重画
    await expect(page1.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page1.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
    await expect(toggleOf(page1)).toHaveAttribute('aria-pressed', 'true')
    await expect(toggleOf(page1).locator('svg')).toHaveAttribute('data-icon', 'moon')

    // 第一页再点一下是浅色（从同步过来的深色翻转），第二页跟着变浅
    await toggleOf(page1).click()
    await expect(page2.locator('html')).toHaveAttribute('data-theme', 'light')
    await context.close()
  })
})
