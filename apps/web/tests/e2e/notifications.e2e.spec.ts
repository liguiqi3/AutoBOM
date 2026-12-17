import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 站内通知（平台蓝图 9.6、阶段 3-2）：页头的铃铛、通知页与三个接口。
// 权限是「本人」——别人读不到、也标不了自己的通知——所以按账号各开一个浏览器上下文，用地址打开页面、用真实请求调接口。
// 铃铛每 60 秒才轮询一次，用例里每次都重新打开页面，拿服务端渲染出来的未读数。
// 用例自建的账号、角色、BOM 与通知全部按 ID 清理
test.describe('站内通知', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const emailOf = (name: string) => `e2e-nf-${marker}-${name}@autobom.test`
  const queueLabel = `e2e-bom-nf-${marker}`
  const ids = { everfield: '', role: '', lead: '', assignee: '', stranger: '', stored: '', bom: '' }
  let payload: Payload

  const session = async (browser: Browser, email: string, locale?: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    if (locale) await context.addCookies([{ name: 'autobom-locale', value: locale, url: serverURL }])
    return context
  }
  const unreadCount = async (request: APIRequestContext) =>
    (await (await request.get(`${serverURL}/api/notifications/unread-count`)).json()) as { success: boolean; unread: number }
  const listFor = async (request: APIRequestContext, query = '') =>
    (await (await request.get(`${serverURL}/api/notifications?limit=50${query}`)).json()) as {
      success: boolean
      unread: number
      total: number
      all: number
      items: Array<{ id: string; kind: string; title: string; body: string; link: string; readAt: string | null }>
    }
  const releaseClaim = (request: APIRequestContext) => request.post(`${serverURL}/api/bom/${ids.bom}/review-claim`, { data: { release: true } })
  const assign = (request: APIRequestContext) => request.post(`${serverURL}/api/bom/${ids.bom}/review-claim`, { data: { assigneeId: ids.assignee } })

  test.beforeAll(async () => {
    payload = await getPayload({ config })
    ids.everfield = String((await payload.find({ collection: 'customers', where: { name: { equals: 'Everfield' } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]?.id || '')
    if (!ids.everfield) throw new Error('库里没有客户 Everfield，无法准备通知的夹具。先执行 pnpm seed:e2e。')
    // 分派人用内置的物料工程师；被分派的人与不相关的人各一个自建角色
    const addUser = async (email: string, role: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: PASSWORD, role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      return String(user.id)
    }
    ids.lead = await addUser(emailOf('lead'), await roleId(payload, 'engineer'))
    const assigneeRole = await payload.create({
      collection: 'roles',
      data: {
        name: `E2E 通知被分派人 ${marker}`,
        code: `e2e-nf-assignee-${marker}`,
        permissions: ['bom.read', 'bom.review', 'review.claim', 'customers.read'],
        dataScope: 'all',
        isSystem: false,
        status: 'active',
      },
      overrideAccess: true,
    })
    ids.role = String(assigneeRole.id)
    ids.assignee = await addUser(emailOf('assignee'), ids.role)
    ids.stranger = await addUser(emailOf('stranger'), await roleId(payload, 'auditor'))

    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${queueLabel}.xlsx`, originalFilename: `${queueLabel}.xlsx`, size: 128, sha256: queueLabel, storageKey: `e2e/${queueLabel}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    ids.stored = String(stored.id)
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: stored.id, customer: ids.everfield, versionLabel: queueLabel, hash: queueLabel, parseStatus: 'completed' },
      overrideAccess: true,
    })
    ids.bom = String(bomFile.id)
    for (const [index, status] of (['matched', 'needs_review'] as const).entries()) {
      await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: ids.everfield, rowNo: index + 1, rawData: { queueLabel }, description: `E2E 通知占位行 ${marker}`, currentStatus: status },
        overrideAccess: true,
      })
    }
  })

  test.afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：通知（接收人外键随账号级联，这里先按 ID 删干净）→ 审计 → 行 → BOM → 文件 → 账号 → 角色
    const pool = getDbPool()
    const users = [ids.lead, ids.assignee, ids.stranger].filter(Boolean)
    await pool.query('DELETE FROM notifications WHERE target_id = $1', [ids.bom])
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, [...users, ids.bom, ids.role].filter(Boolean)])
    await pool.query('DELETE FROM bom_rows WHERE bom_file_id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.role])
  })

  const bell = (page: Page) => page.locator('.notif-bell-button')

  test('分派之后：被分派人的铃铛显示未读数，点开能看到通知，可以全部标为已读；通知页里显示已读', async ({ browser }) => {
    const lead = await session(browser, emailOf('lead'))
    const mine = await session(browser, emailOf('assignee'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/dashboard`)
    await expect(bell(page)).toBeVisible()
    await expect(page.locator('.notif-badge')).toHaveCount(0)
    expect(await unreadCount(mine.request)).toMatchObject({ success: true, unread: 0 })

    expect((await assign(lead.request)).status()).toBe(200)
    // 领取（分派）的人自己不会收到通知
    expect(await unreadCount(lead.request)).toMatchObject({ unread: 0 })
    expect(await unreadCount(mine.request)).toMatchObject({ unread: 1 })

    // 重新打开页面：未读数是服务端渲染出来的
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.notif-badge')).toHaveText('1')
    await expect(bell(page)).toHaveAccessibleName(/通知.*1 条未读/)

    await bell(page).click()
    const panel = page.locator('.notif-pop')
    await expect(panel).toBeVisible()
    await expect(panel.getByText('复核任务分派给你')).toBeVisible()
    await expect(panel.getByText(new RegExp(`^${queueLabel}（Everfield）已由 .* 分派给你复核。$`)).first()).toBeVisible()
    await expect(panel.locator('.notif-item.is-unread')).toHaveCount(1)

    // 点开一条会跟着链接走：这里只验证链接指向这份 BOM
    await expect(panel.locator('.notif-item').first()).toHaveAttribute('href', `/bom/${ids.bom}`)
    // 铃铛上的数字是乐观更新、点下去就没了：这里等「标已读」的请求真的返回，再去查接口
    const [marked] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/notifications/read') && response.request().method() === 'POST'),
      panel.getByRole('button', { name: '全部标为已读' }).click(),
    ])
    expect(marked.status()).toBe(200)
    expect(((await marked.json()) as { updated: number }).updated).toBe(1)
    await expect(page.locator('.notif-badge')).toHaveCount(0)
    await expect(panel.locator('.notif-item.is-unread')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '全部标为已读' })).toHaveCount(0)
    expect(await unreadCount(mine.request)).toMatchObject({ unread: 0 })

    // 接口：列表带着按请求语言渲染的标题与正文，已读时间记上了
    const list = await listFor(mine.request)
    expect(list).toMatchObject({ success: true, unread: 0, total: 1, all: 1 })
    expect(list.items[0]).toMatchObject({ kind: 'review_assigned', title: '复核任务分派给你', link: `/bom/${ids.bom}` })
    expect(list.items[0].readAt).not.toBeNull()
    expect(list.items[0].body).toContain(queueLabel)
    expect((await listFor(mine.request, '&unread=1')).total).toBe(0)

    // 「查看全部」进通知页：一条、已读；未读页签是 0
    await panel.getByRole('link', { name: /查看全部通知/ }).click()
    await expect(page).toHaveURL(/\/notifications$/)
    await expect(page.locator('main h1')).toHaveText('通知')
    await expect(page.getByRole('link', { name: '复核任务分派给你' })).toHaveAttribute('href', `/bom/${ids.bom}`)
    await expect(page.locator('.notif-table tbody tr.is-unread')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '标为已读', exact: true })).toHaveCount(0)
    // 状态页签（全部 / 未读）与分类筛选用的是同一套样式，按 testid 区分（分类筛选见 notificationCenter.e2e.spec.ts）
    await expect(page.getByTestId('notif-status-all')).toContainText('全部')
    await page.getByTestId('notif-status-unread').click()
    await expect(page.getByText('还没有通知。')).toBeVisible()
    await lead.close()
    await mine.close()
  })

  test('通知是本人的：不相关的人看不到、也标不了；没登录一律 401', async ({ browser }) => {
    const mine = await session(browser, emailOf('assignee'))
    const stranger = await session(browser, emailOf('stranger'))
    const targetId = (await listFor(mine.request)).items[0].id
    expect((await listFor(stranger.request)).items.map((item) => item.id)).not.toContain(targetId)
    expect(await unreadCount(stranger.request)).toMatchObject({ unread: 0 })
    // 拿着别人的通知 ID 去标已读：一条也改不了（已读的本来也改不动，所以由分派人先释放，造一条新的未读）
    const lead = await session(browser, emailOf('lead'))
    expect((await releaseClaim(lead.request)).status()).toBe(200)
    const released = (await listFor(mine.request)).items[0]
    expect(released).toMatchObject({ kind: 'review_released', readAt: null })
    const mark = await stranger.request.post(`${serverURL}/api/notifications/read`, { data: { ids: [released.id] } })
    expect(mark.status()).toBe(200)
    expect(((await mark.json()) as { updated: number }).updated).toBe(0)
    expect((await listFor(mine.request)).items.find((item) => item.id === released.id)?.readAt).toBeNull()
    // 全部标已读也只动自己名下的
    const all = await stranger.request.post(`${serverURL}/api/notifications/read`, { data: { all: true } })
    expect(((await all.json()) as { updated: number }).updated).toBe(0)
    expect(await unreadCount(mine.request)).toMatchObject({ unread: 1 })

    // 没登录
    const anonymous = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    for (const path of ['/api/notifications', '/api/notifications/unread-count']) expect((await anonymous.request.get(`${serverURL}${path}`)).status()).toBe(401)
    expect((await anonymous.request.post(`${serverURL}/api/notifications/read`, { data: { all: true } })).status()).toBe(401)
    await anonymous.close()
    await stranger.close()
    await mine.close()
    await lead.close()
  })

  test('替人释放的通知：通知页里是未读，点「标为已读」变已读；铃铛的未读数跟着变', async ({ browser }) => {
    const mine = await session(browser, emailOf('assignee'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/notifications`)
    await expect(page.locator('.notif-table tbody tr.is-unread')).toHaveCount(1)
    await expect(page.getByText('复核任务已释放')).toBeVisible()
    await expect(page.locator('.notif-badge')).toHaveText('1')
    // 此刻一共两条：分派（已读）与释放（未读）
    await expect(page.getByTestId('notif-status-all')).toHaveText(/全部\s*2/)
    await expect(page.getByTestId('notif-status-unread')).toHaveText(/未读\s*1/)

    // 等请求返回、页面刷新之后再断言（「标为已读」是行内的按钮，与标题旁的「全部标为已读」区分开）
    const [marked] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/notifications/read') && response.request().method() === 'POST'),
      page.getByRole('button', { name: '标为已读', exact: true }).click(),
    ])
    expect(marked.status()).toBe(200)
    await expect(page.locator('.notif-table tbody tr.is-unread')).toHaveCount(0)
    await expect(page.locator('.notif-badge')).toHaveCount(0)
    expect(await unreadCount(mine.request)).toMatchObject({ unread: 0 })

    // 只看未读：空了；未读时整页标已读的按钮只在有未读时出现
    await page.getByRole('link', { name: /未读/ }).first().click()
    await expect(page).toHaveURL(/unread=1/)
    await expect(page.getByText('还没有通知。')).toBeVisible()
    await expect(page.getByRole('button', { name: '全部标为已读' })).toHaveCount(0)
    await mine.close()
  })

  test('英文界面：铃铛、面板与通知页都是英文', async ({ browser }) => {
    const lead = await session(browser, emailOf('lead'))
    expect((await assign(lead.request)).status()).toBe(200)
    const mine = await session(browser, emailOf('assignee'), 'en')
    const page = await mine.newPage()
    await page.goto(`${serverURL}/notifications`)
    await expect(page.locator('main h1')).toHaveText('Notifications')
    await expect(page.getByText('Review assigned to you').first()).toBeVisible()
    await expect(page.locator('.notif-badge')).toHaveText('1')
    await bell(page).click()
    const panel = page.locator('.notif-pop')
    // 面板里有两份「分派」通知（第一条用例留下的已读、这次新的未读），标题相同
    await expect(panel.getByText('Review assigned to you')).toHaveCount(2)
    await expect(panel.locator('.notif-item.is-unread').getByText('Review assigned to you')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Mark all as read' })).toBeVisible()
    await expect(panel.getByRole('link', { name: /View all notifications/ })).toBeVisible()
    await lead.close()
    await mine.close()
  })

  test('不相关的人也有铃铛：没有未读，点开是空状态', async ({ browser }) => {
    const stranger = await session(browser, emailOf('stranger'))
    const page = await stranger.newPage()
    await page.goto(`${serverURL}/dashboard`)
    await expect(bell(page)).toBeVisible()
    await expect(page.locator('.notif-badge')).toHaveCount(0)
    await bell(page).click()
    await expect(page.locator('.notif-pop').getByText('还没有通知。')).toBeVisible()
    await stranger.close()
  })

  test('手机宽度：铃铛的面板整个落在屏幕里', async ({ browser }) => {
    // 窄屏下铃铛离左边缘不到一个面板的宽度；面板要是还贴着铃铛右对齐，左侧就出了屏幕（截图目检时发现，390 宽出界 75 像素）
    // 自己造一条未读，不依赖前面的用例（单独跑这一条时库里没有别的通知；整串跑时未读可能不止一条，所以不断言条数）
    const lead = await session(browser, emailOf('lead'))
    expect((await releaseClaim(lead.request)).status()).toBe(200)
    expect((await assign(lead.request)).status()).toBe(200)
    const mine = await session(browser, emailOf('assignee'))
    const page = await mine.newPage()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`${serverURL}/notifications`)
      await expect(page.locator('.notif-badge')).toBeVisible()
      await bell(page).click()
      const panel = page.locator('.notif-pop')
      await expect(panel.locator('.notif-item.is-unread').first()).toBeVisible()
      const box = await panel.boundingBox()
      expect(box, `面板的位置（宽 ${width}）`).not.toBeNull()
      expect(box?.x, `面板的左边缘（宽 ${width}）`).toBeGreaterThanOrEqual(0)
      expect(box ? box.x + box.width : 0, `面板的右边缘（宽 ${width}）`).toBeLessThanOrEqual(width)
      // 面板里的文字从屏幕里面开始，没有被左边缘裁掉
      const text = await panel.locator('.notif-item-text').first().boundingBox()
      expect(text?.x ?? 0).toBeGreaterThanOrEqual(0)
      // 标题与正文在面板里换行：页头的链接在手机宽度下不换行，面板里的通知不能跟着一行排到底
      const spill = await panel.evaluate((element) => {
        const right = element.getBoundingClientRect().right
        let worst = 0
        for (const node of element.querySelectorAll('.notif-item-title, .notif-item-body')) {
          const range = document.createRange()
          range.selectNodeContents(node)
          worst = Math.max(worst, range.getBoundingClientRect().right - right)
        }
        return Math.round(worst)
      })
      expect(spill, `通知的文字超出面板右边缘的像素（宽 ${width}）`).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
    }
    await mine.close()
    await lead.close()
  })
})
