import { test, expect, Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { login } from '../helpers/login'
import { seedTestUser, cleanupTestUser, testUser } from '../helpers/seedUser'
import { seedImportJob, cleanupImportJob } from '../helpers/seedImportJob'
import { cleanupDraft, seedDraft } from '../helpers/seedDraftVersion'

const base = 'http://localhost:3000'

// 旧的手写后台页面 → 后台里的页面。手写页面已经删除，靠永久重定向让书签、文档与外链继续可用
const moved: Array<[from: string, to: string]> = [
  ['/admin/users', '/admin/collections/users'],
  ['/admin/roles', '/admin/collections/roles'],
  ['/admin/audit-logs', '/admin/collections/audit-logs'],
  ['/admin/import-jobs', '/admin/collections/import-jobs'],
  ['/truth-tables', '/admin/collections/truth-records'],
  ['/regex-patterns', '/admin/collections/regex-patterns'],
  ['/rule-versions', '/admin/collections/rule-versions'],
]

test.describe('Admin Panel', () => {
  let page: Page
  let importJobId: string

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    importJobId = await seedImportJob()

    const context = await browser.newContext()
    page = await context.newPage()

    await login({ page, user: testUser })
  })

  test.afterAll(async () => {
    await cleanupImportJob()
    await cleanupTestUser()
  })

  // Payload 后台会把分页等列表参数规范化进地址（如 ?depth=1&limit=10），数据量不同时带不带参数也不一样。
  // 这里只校验路径，不卡查询串
  test('can navigate to dashboard', async () => {
    await page.goto(`${base}/admin`)
    await expect(page).toHaveURL(/\/admin\/?(\?.*)?$/)
    const dashboardArtifact = page.locator('span[title="Dashboard"]').first()
    await expect(dashboardArtifact).toBeVisible()
  })

  test('can navigate to list view', async () => {
    await page.goto(`${base}/admin/collections/users`)
    await expect(page).toHaveURL(/\/admin\/collections\/users\/?(\?.*)?$/)
    const listViewArtifact = page.locator('h1', { hasText: 'Users' }).first()
    await expect(listViewArtifact).toBeVisible()
  })

  test('can navigate to edit view', async () => {
    await page.goto(`${base}/admin/collections/users/create`)
    await expect(page).toHaveURL(/\/admin\/collections\/users\/create\/?(\?.*)?$/)
    const editViewArtifact = page.locator('input[name="email"]')
    await expect(editViewArtifact).toBeVisible()
  })

  // 后台页面全部在 Payload 后台里（平台蓝图阶段 2-6）。旧地址永久重定向：有没有登录都一样，
  // 原地址上的查询参数原样带过去；浏览器跟着跳过去之后落在对应的页面上
  test('old admin addresses redirect permanently to the pages in the admin panel', async ({ request }) => {
    for (const [from, to] of moved) {
      const response = await request.get(`${base}${from}?page=2`, { maxRedirects: 0 })
      expect(response.status(), from).toBe(308)
      const location = new URL(response.headers()['location'], base)
      expect(location.pathname, from).toBe(to)
      expect(location.search, from).toBe('?page=2')
    }
    // 浏览器里跟着跳过去：每个旧地址最后落在新地址上
    for (const [from, to] of moved) {
      await page.goto(`${base}${from}`)
      await expect(page).toHaveURL(new RegExp(`^${base}${to.replace(/\//g, '\\/')}(\\?.*)?$`))
    }
    await page.goto(`${base}/admin/users`)
    await expect(page.locator('h1', { hasText: 'Users' }).first()).toBeVisible()
    await page.goto(`${base}/rule-versions`)
    await expect(page.locator('h1', { hasText: 'Rule Versions' }).first()).toBeVisible()
  })

  // 任务详情页在工作台的 /import-jobs/ 下（普通用户也要能回来看自己的任务），旧地址同样永久重定向过来
  test('can open an AutoBOM import job detail page', async () => {
    const movedJob = await page.context().request.get(`${base}/admin/import-jobs/${importJobId}`, { maxRedirects: 0 })
    expect(movedJob.status()).toBe(308)
    expect(new URL(movedJob.headers()['location'], base).pathname).toBe(`/import-jobs/${importJobId}`)

    await page.goto(`${base}/admin/import-jobs/${importJobId}`)
    await expect(page).toHaveURL(new RegExp(`/import-jobs/${importJobId}$`))
    await expect(page.getByRole('heading', { name: '导入任务详情' })).toBeVisible()
    await expect(page.getByText('e2e-import-job-hash')).toBeVisible()
    await expect(page.getByRole('button', { name: '重试任务' })).toBeVisible()
    // 能进后台看任务的人：从这条任务直接进后台里的同一条（那里还有回滚）
    await expect(page.getByRole('link', { name: '在后台中打开（重试、回滚）' })).toHaveAttribute('href', `/admin/collections/import-jobs/${importJobId}`)
  })

  // 后台只有一个入口：没登录访问后台页面，转到工作台的登录页（不是 Payload 自带的登录页），
  // 登录后回到原本要去的页面；Payload 自己的登录页、退出页也走这个入口
  test('the admin panel sends visitors without a session to the workbench sign-in page and returns them afterwards', async ({ browser }) => {
    const context = await browser.newContext()
    const visitor = await context.newPage()
    const signIn = async () => {
      await visitor.fill('#identifier', testUser.email)
      await visitor.fill('#password', testUser.password)
      await visitor.click('button[type="submit"]')
    }
    try {
      await visitor.goto(`${base}/admin/collections/users`)
      await expect(visitor).toHaveURL(`${base}/login?next=%2Fadmin%2Fcollections%2Fusers`)
      await expect(visitor.getByRole('heading', { name: '登录 AutoBOM' })).toBeVisible()

      await signIn()
      await expect(visitor).toHaveURL(/\/admin\/collections\/users(\?.*)?$/)
      await expect(visitor.locator('h1', { hasText: 'Users' }).first()).toBeVisible()

      // Payload 自带的登录页没登录时不再直接可见
      await context.clearCookies()
      await visitor.goto(`${base}/admin/login`)
      await expect(visitor).toHaveURL(`${base}/login?next=%2Fadmin`)

      // 退出登录：Payload 的退出页清掉会话后回到工作台登录页，再进后台还是要先登录
      await signIn()
      await expect(visitor).toHaveURL(/\/admin(\?.*)?$/)
      await visitor.goto(`${base}/admin/logout`)
      await expect(visitor).toHaveURL(/\/login(\?|$)/)
      await visitor.goto(`${base}/admin/collections/roles`)
      await expect(visitor).toHaveURL(`${base}/login?next=%2Fadmin%2Fcollections%2Froles`)
    } finally {
      await context.close()
    }
  })

  // Payload 后台基座：首页是自己的总览；导航按业务分组、标签随后台语言切换；内部集合不在导航里；
  // 列表里的状态显示为徽标且跟随语言。浏览器默认的 Accept-Language 是 en-US，后台跟随浏览器语言显示英文
  test('payload admin shows the overview, grouped navigation and localized labels', async () => {
    await page.goto('http://localhost:3000/admin')
    await expect(page.locator('.ab__kpi-label').first()).toBeVisible()

    const nav = page.locator('nav').first()
    for (const group of ['Conversion', 'Rules', 'Master data', 'Organization', 'System']) {
      await expect(nav).toContainText(group)
    }
    // 验证令牌与暂存记录是内部集合，不出现在导航里
    await expect(nav).not.toContainText('Verification Tokens')
    await expect(nav).not.toContainText('Staging')

    await page.goto('http://localhost:3000/admin/collections/import-jobs')
    await expect(page.getByRole('heading', { name: 'Import Jobs' })).toBeVisible()
    await expect(page.locator('.ab-pill').first()).toBeVisible()

    // 后台语言读 payload-lng cookie：切到中文后分组、集合名与状态徽标都跟着变
    await page.context().addCookies([{ name: 'payload-lng', value: 'zh', url: 'http://localhost:3000' }])
    await page.reload()
    await expect(page.getByRole('heading', { name: '导入任务' })).toBeVisible()
    await expect(nav).toContainText('转化')
    await expect(nav).toContainText('规则')
    await expect(nav).not.toContainText('Conversion')
    const pills = (await page.locator('.ab-pill').allInnerTexts()).join(' ')
    expect(pills).toMatch(/[\u4e00-\u9fff]/)
    await page.context().clearCookies({ name: 'payload-lng' })
  })

  // Payload 后台的关系字段下拉不走 GET，而是「POST + 方法改写头 + 表单编码的查询参数」。规则版本、个人规则这两个集合的
  // POST 被业务接口接管，这类查询必须被识别出来交还 Payload——否则下拉一点开就报「发生了一个错误」，
  // 给算子选规则版本时选不到任何版本
  test('relationship dropdowns in the admin can load their options', async () => {
    for (const collection of ['rule-versions', 'user-regex-rules']) {
      const response = await page.context().request.post(`${base}/api/${collection}`, {
        headers: {
          Origin: base,
          'X-Payload-HTTP-Method-Override': 'GET',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        // 与 Payload 后台发出的查询一致：取第一页、只要标题字段
        data: 'depth=0&limit=10&page=1&sort=-createdAt',
      })
      // 查询被误当成创建时会得到 4xx 且没有 docs
      expect(response.status(), collection).toBe(200)
      const list = (await response.json()) as { docs: unknown[] }
      expect(Array.isArray(list.docs), collection).toBe(true)
    }

    // 真的点开算子表单里的规则版本下拉（端到端种子里有规则版本）
    await page.goto(`${base}/admin/collections/regex-patterns/create`)
    await page.locator('#field-ruleVersion .rs__control').first().click()
    await expect(page.locator('#field-ruleVersion .rs__option').first()).toBeVisible()
  })

  // 规则中心三页迁进了后台（平台蓝图阶段 2）：真值表上方是客户切换条，算子库上方是按版本筛选的工具条，
  // 规则版本列表在状态徽标下面说明处境。这里只核对骨架，空库上也成立
  test('payload admin shows the rule center pages', async () => {
    await page.goto(`${base}/admin/collections/truth-records`)
    await expect(page.locator('.ab-chips__chip').first()).toBeVisible()

    await page.goto(`${base}/admin/collections/regex-patterns`)
    await expect(page.locator('.ab-toolbar select')).toBeVisible()

    await page.goto(`${base}/admin/collections/rule-versions`)
    await expect(page.locator('h1', { hasText: 'Rule Versions' }).first()).toBeVisible()
    // 种子里有规则版本：每一行的状态列都带处境说明
    await expect(page.locator('.ab-status').first()).toBeVisible()
  })

  // 客户标签上的条数是服务端取好的整句：数量是 1 时英文用单数（1 entry）。
  // 2026-12-11 这一处曾把取词函数从服务端组件传给客户端组件，React 序列化不了，真值表整页打不开——类型检查查不出来
  test('truth table customer chips show the count with the right plural', async () => {
    const payload = await getPayload({ config })
    const name = `E2E truth chips ${Date.now().toString(36)}`
    // 客户编码留空，由集合的钩子按名称生成
    const customer = await payload.create({ collection: 'customers', data: { name } as never, overrideAccess: true })
    const customerId = String(customer.id)
    let recordId: string | undefined
    try {
      const record = await payload.create({
        collection: 'truth-records',
        data: { customer: customerId, refdesPattern: '^R1$', category: '电阻', package: '0603' } as never,
        overrideAccess: true,
      })
      recordId = String(record.id)
      await page.goto(`${base}/admin/collections/truth-records`)
      const chip = page.locator('.ab-chips__chip', { hasText: name })
      await expect(chip).toBeVisible()
      await expect(chip.locator('.ab-chips__count')).toHaveText('1 entry')
    } finally {
      // 只删本用例建的那一条真值、那一个客户与它们的审计行，都按记下来的 ID
      const remove = async (collection: 'truth-records' | 'customers', id: string) =>
        payload.delete({ collection, id, overrideAccess: true } as never).catch(() => undefined)
      const removeAudits = async (targetId: string) =>
        payload.delete({ collection: 'audit-logs', where: { targetId: { equals: targetId } }, overrideAccess: true }).catch(() => undefined)
      if (recordId) {
        await removeAudits(recordId)
        await remove('truth-records', recordId)
      }
      await removeAudits(customerId)
      await remove('customers', customerId)
    }
  })

  // 规则版本详情页的生命周期条：处境说明由服务端按后台语言算出，发布按钮能不能点也拿这段说明来判断。
  // 这条说明曾经没有带着后台语言去读：英文界面下它是中文，完整的草稿因此发不出去（按钮是灰的）
  test('the rule version lifecycle bar follows the admin language', async () => {
    const draftId = await seedDraft({ complete: true })
    try {
      await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: base }])
      await page.goto(`${base}/admin/collections/rule-versions/${draftId}`)
      const bar = page.locator('.ab-life')
      await expect(bar).toBeVisible()
      await expect(bar.locator('.ab-life__note')).toHaveText(/candidate/i)
      expect(await bar.innerText()).not.toMatch(/[\u4e00-\u9fff]/)
      await expect(bar.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled()
    } finally {
      await page.context().clearCookies({ name: 'payload-lng' })
      await cleanupDraft(draftId)
    }
  })

  // 经流转接口发布一份缺规则的草稿，会被发布门槛拦下，原因跟随后台界面的语言：
  // 钩子是在本地调用里抛出的中文，路由这一层按后台的语言返回。
  // 用例只切后台语言（payload-lng）、不切工作台语言（autobom-locale）——两个 cookie 不一致时也要跟着后台
  test('the rule version transition API answers in the admin language', async () => {
    const draftId = await seedDraft()
    try {
      await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: base }])
      const response = await page.context().request.post(`${base}/api/rule-versions/${draftId}/transition`, {
        headers: { Origin: base },
        data: { status: 'published' },
      })
      expect(response.status()).toBe(422)
      const body = (await response.json()) as { message?: string }
      expect(body.message).toMatch(/cannot be published/i)
      expect(body.message).not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      await page.context().clearCookies({ name: 'payload-lng' })
      await cleanupDraft(draftId)
    }
  })
})
