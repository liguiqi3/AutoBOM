import { expect, test } from '@playwright/test'

const serverURL = 'http://localhost:3000'

// 主题三选一（浅色 / 自动（跟随系统）/ 深色，清单第 195 节，需求 R6）。
// 登录页右上角挂着同一个 ThemeToggle（工作台侧栏底栏与官网页头也是它），不用登录就能走完
// 全部交互。存储键 autobom-theme，取值 light / dark / auto；<html> 的 data-theme 写解析后的
// light / dark，另写 data-theme-preference 保存原始取值；前台切换顺手写 payload-theme 的
// Cookie（auto 时按 Payload 自己的做法删掉）。系统深浅用 emulateMedia 模拟，不碰系统设置。
// 前置：应用与数据库已在本机起好（同其余端到端用例）；界面语言按 Accept-Language 取 zh-CN
test.describe('主题三选一', () => {
  test.use({ locale: 'zh-CN' })

  test('选「深色」：data-theme 与存储值都是 dark，payload-theme 的 Cookie 跟着写，刷新后保持', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', /light|dark/)
    await page.locator('.theme-toggle').click()
    const menu = page.getByRole('menu', { name: '主题' })
    await expect(menu).toBeVisible()
    await page.getByRole('menuitemradio', { name: '深色' }).click()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-theme'))).toBe('dark')
    const cookies = await page.context().cookies(serverURL)
    expect(cookies.find((cookie) => cookie.name === 'payload-theme')?.value).toBe('dark')

    // 菜单收起后刷新：内联首屏脚本按存储值先把 data-theme 写回 dark（不闪白）
    await expect(menu).toBeHidden()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-theme'))).toBe('dark')
  })

  test('选「自动」后跟随系统：emulateMedia 切深浅实时切换，存储值保持 auto，payload-theme 的 Cookie 删掉', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    await page.locator('.theme-toggle').click()
    await page.getByRole('menuitemradio', { name: '自动（跟随系统）' }).click()

    // 系统深色：解析成 dark，但存储值是 auto
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'auto')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-theme'))).toBe('auto')
    // auto 在 Payload 那边没有取值：Cookie 被删掉（后台回退系统偏好）
    const cookies = await page.context().cookies(serverURL)
    expect(cookies.find((cookie) => cookie.name === 'payload-theme')).toBeUndefined()

    // 系统切浅：data-theme 实时变，存储值不被系统变化改掉
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-theme'))).toBe('auto')

    // 刷新后仍按 auto + 当时的系统（浅）渲染
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  })

  test('系统深色下选「浅色」仍是 light（不跟随系统）', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${serverURL}/login`)
    await page.locator('.theme-toggle').click()
    await page.getByRole('menuitemradio', { name: '浅色' }).click()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-theme'))).toBe('light')
  })

  test('键盘：方向键与 Home/End 移动焦点、回车选中、Esc 收起并回到按钮', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    const button = page.locator('.theme-toggle')
    await button.focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.getByRole('menu', { name: '主题' })
    await expect(menu).toBeVisible()
    // 打开时焦点落在当前项（默认 auto，跟随系统）
    const checked = page.locator('[role="menuitemradio"][aria-checked="true"]')
    await expect(checked).toHaveText(/自动/)
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-checked'))).toBe('true')

    // 从 auto 往上一格是浅色，再往上是第一项（环绕）；Home / End 直接到头尾
    await page.keyboard.press('ArrowUp')
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).textContent)).toContain('浅色')
    await page.keyboard.press('ArrowUp')
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).textContent)).toContain('深色')
    await page.keyboard.press('Home')
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).textContent)).toContain('浅色')
    await page.keyboard.press('End')
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).textContent)).toContain('深色')

    // 回车选中当前项：菜单收起、data-theme 变 dark、焦点回到按钮
    await page.keyboard.press('Enter')
    await expect(menu).toBeHidden()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await page.evaluate(() => document.activeElement?.classList.contains('theme-toggle'))).toBe(true)

    // 再打开，Esc 收起并回到按钮，页面不跟着滚/不把抽屉之类一起关掉
    await button.focus()
    await page.keyboard.press('ArrowDown')
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('theme-toggle'))).toBe(true)
  })

  test('两个标签页同步：另一页改成深色，这一页的 data-theme 也跟着变', async ({ browser }) => {
    const context = await browser.newContext()
    const page1 = await context.newPage()
    const page2 = await context.newPage()
    await page1.goto(`${serverURL}/login`)
    await page2.goto(`${serverURL}/login`)

    await page2.locator('.theme-toggle').click()
    await page2.getByRole('menuitemradio', { name: '深色' }).click()
    await expect(page2.locator('html')).toHaveAttribute('data-theme', 'dark')

    // storage 事件把 data-theme 也同步到第一页（此前只刷新按钮文案）
    await expect(page1.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page1.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
    await context.close()
  })
})
