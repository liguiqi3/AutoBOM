import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { seedComparePair } from '../helpers/seedComparePair'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 侧栏与手机宽度（清单第 190 节），外加「BOM 对比」的入口：
//   桌面（1440）：侧栏能收成只留图标的一条，记在本机，刷新后还是收着的
//   1200 及以下（1024、390）：侧栏是抽屉，默认收着、不占页面的宽度；页头的菜单按钮打开，换页、Esc、点遮罩关上
//   390：几个主要的工作台页面不出现横向滚动（表格在自己的容器里滚）；总览的指标卡一行两张；并排差异表改成两列的格子；
//        页头里放不下的页名带省略号收住；对比页选版本的下拉里只有短的一句占位，整句说明在表单底下
//   入口：侧栏里有「BOM 对比」，总览与对比页的起始面板里列出现成可对比的版本，点一下就并排看差异
test.describe('Sidebar, narrow screens and the BOM compare entry', () => {
  let page: Page
  let cleanup: (() => Promise<void>) | null = null
  let projectId = ''
  let baseBomId = ''
  let targetBomId = ''
  const marker = `e2e-shell-${Date.now().toString(36)}`
  const oldLabel = `${marker}-old.xlsx`
  const newLabel = `${marker}-new.xlsx`

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const seeded = await seedComparePair(marker, String(reviewer.docs[0].id))
    cleanup = seeded.cleanup
    baseBomId = seeded.seed.baseBomId
    targetBomId = seeded.seed.targetBomId
    // 把这一对归到同一个项目下：总览与对比页的「现成可对比的版本」只认项目下的版本（没归项目的 BOM 可能是几块不同的板子）
    const project = await payload.create({
      collection: 'projects',
      data: { name: `${marker}-Project`, code: `${marker.toUpperCase()}-P`, customer: seeded.seed.customerId, status: 'active' },
      overrideAccess: true,
    })
    projectId = String(project.id)
    // BOM 的项目在工作台只能经复核队列（分诊）改，集合的钩子会拦下直接改项目的调用；夹具不走过场，直接写库
    await getDbPool().query('UPDATE bom_files SET project_id = $1 WHERE id = ANY($2::uuid[])', [projectId, [baseBomId, targetBomId]])

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    page = await context.newPage()
    await login({ page, user: testUser })
  })

  test.afterAll(async () => {
    // 只按记下来的 ID 清：先把两份 BOM 从项目里摘出来、删项目，再清夹具（它挂着客户）与账号
    const payload = await getPayload({ config })
    await getDbPool().query('UPDATE bom_files SET project_id = NULL WHERE id = ANY($1::uuid[])', [[baseBomId, targetBomId]]).catch(() => undefined)
    if (projectId) await payload.delete({ collection: 'projects', id: projectId, overrideAccess: true }).catch(() => undefined)
    await cleanup?.()
    await cleanupTestUser()
  })

  // 侧栏抽屉此刻在屏幕外（关上有一段过渡，所以要等它停住再量）
  const expectDrawerClosed = async () => {
    await expect
      .poll(async () => Math.round(await page.locator('#app-sidebar').evaluate((node) => node.getBoundingClientRect().right)), { message: '抽屉关着时整个侧栏在屏幕外', timeout: 5000 })
      .toBeLessThanOrEqual(1)
    await expect(page.locator('#app-sidebar')).toHaveAttribute('inert', /.*/)
  }

  const openDrawer = async () => {
    await page.getByTestId('sidebar-menu').click()
    await expect(page.locator('#app-sidebar')).toBeInViewport()
    await expect(page.locator('#app-sidebar')).toHaveAttribute('role', 'dialog')
    await expect(page.locator('.sidebar-backdrop.is-open')).toBeVisible()
  }

  test('desktop: the sidebar collapses to an icon rail, remembers it across reloads, and expands again', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${base}/dashboard`)
    await expect(page.locator('html')).not.toHaveAttribute('data-sidebar', 'collapsed')
    const expanded = await page.locator('#app-sidebar').evaluate((node) => node.getBoundingClientRect().width)
    expect(expanded).toBeGreaterThan(180)

    await page.getByTestId('sidebar-collapse').click()
    await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'collapsed')
    await expect.poll(() => page.locator('#app-sidebar').evaluate((node) => node.getBoundingClientRect().width)).toBeLessThan(80)
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare"]')).toBeVisible()
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-sidebar'))).toBe('collapsed')

    // 刷新后还是收着的：首屏之前由一段内联脚本按本机记下的状态设好，不闪一下展开的侧栏
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'collapsed')
    await expect.poll(() => page.locator('#app-sidebar').evaluate((node) => node.getBoundingClientRect().width)).toBeLessThan(80)

    // 收着的时候点一个图标照样换页
    await page.locator('#app-sidebar nav a[href="/materials"]').click()
    await expect(page).toHaveURL(/\/materials$/)

    await page.getByTestId('sidebar-collapse').click()
    await expect(page.locator('html')).not.toHaveAttribute('data-sidebar', 'collapsed')
    await expect.poll(() => page.locator('#app-sidebar').evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(180)
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-sidebar'))).not.toBe('collapsed')
  })

  for (const width of [1024, 390]) {
    test(`${width}px: the sidebar is a drawer that starts closed, opens from the header, and closes on navigation, Escape and backdrop`, async () => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.goto(`${base}/dashboard`)
      await expect(page.locator('main').first()).toBeVisible()
      // 桌面上记下的「展开 / 收起」不影响窄屏：窄屏一律是抽屉，内容从页面左边开始
      const contentLeft = await page.locator('main').evaluate((node) => node.getBoundingClientRect().left)
      expect(contentLeft, '内容紧贴页面左边').toBeLessThan(24)
      await expectDrawerClosed()
      await expect(page.getByTestId('sidebar-menu')).toBeVisible()

      await openDrawer()
      // 换页：点侧栏里的链接之后抽屉自己关上
      await page.locator('#app-sidebar nav a[href="/materials"]').first().click()
      await expect(page).toHaveURL(/\/materials$/)
      await expectDrawerClosed()

      // Esc 关上
      await openDrawer()
      await page.keyboard.press('Escape')
      await expectDrawerClosed()
      await expect(page.locator('.sidebar-backdrop.is-open')).toHaveCount(0)

      // 点遮罩关上
      await openDrawer()
      await page.locator('.sidebar-backdrop.is-open').click({ position: { x: width - 5, y: 400 } })
      await expectDrawerClosed()

      // 侧栏自己的关闭按钮
      await openDrawer()
      await page.locator('#sidebar-close-button').click()
      await expectDrawerClosed()
    })
  }

  test('390px: key workbench pages do not scroll sideways', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    const pages: Array<[name: string, path: string]> = [
      ['dashboard', '/dashboard'],
      ['review queue', '/review'],
      ['bom import', '/bom-import'],
      ['bom compare hub', '/bom/compare'],
      ['version compare', `/bom/compare?base=${baseBomId}&target=${targetBomId}`],
      ['conversion diff', `/bom/${targetBomId}/diff`],
      ['bom detail', `/bom/${targetBomId}`],
      ['review workbench', `/review/${targetBomId}`],
      ['materials', '/materials'],
      ['projects', '/projects'],
      ['account security', '/account/security'],
    ]
    for (const [name, path] of pages) {
      const response = await page.goto(`${base}${path}`)
      expect(response?.status(), `${path} 应该打得开`).toBe(200)
      await page.locator('main').first().waitFor()
      await page.waitForTimeout(300)
      const size = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))
      expect(size.scroll, `${name}（${path}）页面本身不该横向滚动`).toBeLessThanOrEqual(size.client + 1)
    }
  })

  test('390px: the dashboard metrics sit two per row, the split diff table becomes a two-column grid and the detail table has no sticky action column', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/dashboard`)
    await page.locator('.metric-grid .card').first().waitFor()
    const tops = await page.locator('.metric-grid .card').evaluateAll((cards) => cards.slice(0, 3).map((card) => Math.round(card.getBoundingClientRect().top)))
    expect(tops[0]).toBe(tops[1])
    expect(tops[2]).toBeGreaterThan(tops[0]!)

    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await page.getByTestId('cmp-table').locator('tbody tr').first().waitFor()
    const diff = await page.getByTestId('cmp-table').evaluate((table) => ({
      head: getComputedStyle(table.querySelector('thead')!).display,
      // 每个有内容的格子带着列名，手机上写在格子上
      labelled: table.querySelectorAll('tbody td[data-label]').length,
      gutters: [...table.querySelectorAll('tbody td.diff-gutter')].every((cell) => getComputedStyle(cell).display === 'none'),
    }))
    expect(diff.head).toBe('none')
    expect(diff.labelled).toBeGreaterThan(0)
    expect(diff.gutters).toBe(true)

    await page.goto(`${base}/bom/${targetBomId}`)
    const rowsTable = page.locator('.bom-rows-table.sticky-actions').last()
    await expect(rowsTable).toBeVisible()
    const sticky = await rowsTable.evaluate((table) => {
      const last = table.querySelector('tbody tr td:last-child')
      return last ? getComputedStyle(last).position : 'static'
    })
    expect(sticky, '手机宽度下操作列不再钉在右边挡住表格').toBe('static')
  })

  test('390px: the header hands logout to the drawer', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/dashboard`)
    await expect(page.locator('.work-header .user-menu > .button')).toBeHidden()
    await openDrawer()
    await expect(page.locator('#app-sidebar .sidebar-logout')).toBeVisible()
    await page.keyboard.press('Escape')
    await expectDrawerClosed()
  })

  test('390px: a page name too long for the header ends with an ellipsis, and the compare form keeps its instruction out of the selects', async () => {
    // 英文里对比页的页名最长（BOM version compare）
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/bom/compare`)
    const current = page.locator('.work-header .breadcrumb .current')
    await expect(current).toHaveText('BOM version compare')
    const title = await current.evaluate((node) => {
      const actions = document.querySelector('.work-header .header-actions')
      return {
        overflow: getComputedStyle(node).textOverflow,
        clipped: node.scrollWidth > node.clientWidth,
        right: node.getBoundingClientRect().right,
        actionsLeft: actions ? actions.getBoundingClientRect().left : 0,
      }
    })
    expect(title.overflow, '页名放不下时带省略号').toBe('ellipsis')
    // 这一句确认在 390 宽下确实放不下：量的是截断，不是「刚好放得下」
    expect(title.clipped, '英文的页名在 390 宽下比留给它的位置长').toBe(true)
    expect(title.right, '页名不压到右边那一组').toBeLessThanOrEqual(title.actionsLeft)

    // 选版本的两个下拉：占位只有短的一句，整句说明在表单底下一行（下拉里放不下，会被截成省略号）
    const pick = await page.getByTestId('cmp-base').evaluate((node) => {
      const style = getComputedStyle(node)
      const context = document.createElement('canvas').getContext('2d')
      const text = node.querySelector('option[value=""]')?.textContent || ''
      if (!context) return { text, fits: false }
      context.font = `${style.fontSize} ${style.fontFamily}`
      // 右边留给下拉箭头与两侧的内边距
      return { text, fits: context.measureText(text).width + 48 <= node.clientWidth }
    })
    expect(pick.text).toBe('Pick a BOM')
    expect(pick.fits, '占位在下拉里放得下').toBe(true)
    await expect(page.getByTestId('cmp-pick-hint')).toHaveText('Select two different BOMs under the same customer to view differences and carry over decisions.')
    await page.context().clearCookies({ name: 'autobom-locale' })
  })

  test('the BOM compare is one click away: sidebar entry, dashboard panel with ready pairs, and the compare hub', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${base}/dashboard`)
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare"]')).toBeVisible()

    // 总览的面板：现成可对比的版本对（这一对在同一个项目下）
    const panel = page.getByTestId('dash-compare')
    await expect(panel).toBeVisible()
    const pair = panel.locator(`[data-testid="dash-compare-pair"]`, { hasText: newLabel }).filter({ hasText: oldLabel })
    await expect(pair).toBeVisible()
    await pair.getByRole('link').first().click()
    await expect(page).toHaveURL(/\/bom\/compare\?base=.+&target=.+/)
    await expect(page.getByTestId('cmp-table').locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(page.getByTestId('cmp-table').locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(page.getByTestId('cmp-table').locator('tbody tr[data-kind="removed"]')).toHaveCount(1)

    // 对比页的起始面板：同一对也在，点一下就看；两个下拉跟着选上
    await page.goto(`${base}/bom/compare`)
    const startPair = page.locator('[data-testid="cmp-start-pair"]', { hasText: newLabel }).filter({ hasText: oldLabel })
    await expect(startPair).toBeVisible()
    await startPair.getByTestId('cmp-start-pair-run').click()
    await expect(page).toHaveURL(/\/bom\/compare\?base=.+&target=.+/)
    await expect(page.getByTestId('cmp-table').locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    const picked = await page.locator('[data-testid="bom-compare-form"] select').evaluateAll((selects) => selects.map((select) => (select as HTMLSelectElement).value))
    expect(picked[0]).toBe(baseBomId)
    expect(picked[1]).toBe(targetBomId)

    // 转换对比的入口：起始面板里选一份 BOM 就能打开
    await page.goto(`${base}/bom/compare`)
    await page.getByTestId('cmp-start-conversion').locator('select').selectOption(targetBomId)
    await page.getByTestId('cmp-start-conversion').locator('button[type="submit"]').click()
    await expect(page).toHaveURL(new RegExp(`/bom/${targetBomId}/diff$`))
  })
})
