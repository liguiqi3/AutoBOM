import { test, expect, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { getDbPool } from '../../src/lib/db/pool'
import { cleanupDraft, seedDraft } from '../helpers/seedDraftVersion'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const credentials = { email: 'dev@autobom.local', password: 'TestPassword123!' }
const cjk = /[\u3400-\u9fff]/

// 多语言回归守卫覆盖的工作台页面（数据列如客户名、物料描述属于业务数据，不在此列）
const guardedRoutes = ['/dashboard', '/bom-import', '/materials', '/matching-runs', '/my-rules']

// 后台里的页面另算一份：后台语言读 payload-lng，工作台的语言切换器会把它与工作台语言（autobom-locale）写成同一个值，
// 前后台联动（联动本身由 i18n-six.e2e.spec.ts 守）。这里只守标题与表头——列表单元格、客户标签条里是业务数据，客户名本来就可能是中文
const guardedAdminRoutes = [
  '/admin',
  '/admin/collections/truth-records',
  '/admin/collections/regex-patterns',
  '/admin/collections/rule-versions',
  '/admin/collections/import-jobs',
  '/admin/collections/audit-logs',
  '/admin/collections/roles',
  '/admin/collections/users',
]

// 采集页面“界面文案”：页标题、表头、工具栏按钮（只取可见元素）；extra 为额外的可见文本选择器。
// root 是页面的根容器：工作台页面是 main，Payload 后台的页面没有 main 这个元素，用 body
const collectChrome = (page: Page, withTableHeaders: boolean, extra = '', root = 'main') =>
  page.evaluate(
    ({ rootSelector, includeHeaders, extraSelector }) => {
      const pick = (selector: string) =>
        [...document.querySelectorAll(selector)]
          .filter((element) => element.getBoundingClientRect().width > 0)
          .map((element) => (element.textContent || '').trim())
      return [
        ...pick(`${rootSelector} h1`),
        ...(includeHeaders ? pick(`${rootSelector} th`) : []),
        ...pick(`${rootSelector} .filter-bar button`),
        ...pick(`${rootSelector} .inline-action button`),
        ...(extraSelector ? pick(extraSelector) : []),
      ]
    },
    { rootSelector: root, includeHeaders: withTableHeaders, extraSelector: extra },
  )

test.describe('多语言回归与规则生命周期', () => {
  test.beforeAll(async () => {
    await seedTestUser()
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  test('英文模式下核心页面的标题、表头与工具栏不含中文', async ({ page }) => {
    await login({ page, serverURL, user: credentials })
    await page.context().addCookies([
      { name: 'autobom-locale', value: 'en', url: serverURL },
      // 两个 cookie 都写，与工作台语言切换器的结果一致（前台取词以 payload-lng 为准，见 i18n/server.ts）
      { name: 'payload-lng', value: 'en', url: serverURL },
    ])

    for (const route of [...guardedRoutes, '/help']) {
      await page.goto(`${serverURL}${route}`)
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      // 页面经流式渲染替换骨架屏后才出现标题：先等标题可见再采集文案
      await expect(page.locator('main h1').first()).toBeVisible()
      // 两个板块都有英文版（用户指南 / 开发指南）：帮助页连同页签一起守卫
      const chrome = [...(await collectChrome(page, true)), ...(route === '/help' ? await collectChrome(page, true, '.help-part-tabs button') : [])]
      expect(chrome.length, route).toBeGreaterThan(0)
      expect(chrome.filter((text) => cjk.test(text)), route).toEqual([])
    }

    // 帮助中心：英文用户指南可打开，章节与中文版一一对应
    await page.goto(`${serverURL}/help`)
    await page.getByRole('tab', { name: 'User & Engineer Guide' }).click()
    await expect(page.locator('#ug-quickstart')).toBeVisible()
    // 按钮在英文界面上叫 “Copy to new draft”（2026-12-08 起指南里的叫法与界面逐字一致，helpContent.test.ts 守着）
    await expect(page.locator('#ug-versions')).toContainText('Copy to new draft')
  })

  // 账号安全、我的 API 用量、报表与交付台账、物料数据治理原先写死中文，后来才接进词典：守标题、表头、页签、卡片标题、指标名与按钮。
  // 单元格里的物料名、客户名、变更原因、参数模板里的字段名、密钥名是业务数据，不在采集范围里。
  // 按钮按 .button 采集（链接样式的与真按钮共用这一个类名）：这几个页面原先写的 btn / btn-sm / btn-primary 没有对应的样式，
  // 2026-12-07 换成了工作台统一的类名，采集范围跟着改
  test('英文模式下账号安全、我的 API 用量、报表、物料治理的界面文字不含中文', async ({ page }) => {
    await login({ page, serverURL, user: credentials })
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])

    const pages: Array<[route: string, extra: string]> = [
      ['/account/security', 'main h3, main p, main .button, main .badge, main strong'],
      // 「用得最满的密钥」那一句里带着密钥名（数据），不采集
      ['/account/api-usage', 'main h3, main p:not([data-testid="api-usage-fullest"]), main a.button, main span.muted, main span.status'],
      ['/reports?tab=operations', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge'],
      ['/reports?tab=quality', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge'],
      ['/reports?tab=reviewers', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge'],
      ['/reports?tab=deliveries', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge'],
      // 真值表核对的页签：表体与下拉里是客户名、类别、物料（数据），只采集标题、说明、表头、按钮、筛选表单的标签与指标名
      // （页头的语言切换器也用了 label，里面有各种语言的名字，所以限定在筛选表单里）
      ['/reports?tab=truth', 'main h3, main .tabs a, main .button, main p.muted, main .filter-bar label, main th, main .rpt-truth-label'],
      // 物料治理的「数据质量」页签：缺失字段的徽标里可能带着参数模板里的字段名（数据），不采集徽标
      ['/materials/governance?tab=quality', 'main h3, main .tabs a, main .button, main .kpi-label'],
      ['/materials/governance?tab=duplicates', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge, main p.muted'],
      ['/materials/governance?tab=taxonomy', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge, main p.muted'],
      // 「变更申请」页签：新建申请的对话框打开之后的文字由 materialChangeRequests.e2e.spec.ts 守
      ['/materials/governance?tab=requests', 'main h3, main .tabs a, main .button, main .kpi-label, main .badge, main p.muted, main thead th'],
    ]

    for (const [route, extra] of pages) {
      await page.goto(`${serverURL}${route}`)
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      await expect(page.locator('main h1').first()).toBeVisible()
      const texts = await collectChrome(page, true, extra)
      expect(texts.length, route).toBeGreaterThan(3)
      expect(texts.filter((text) => cjk.test(text)), route).toEqual([])
    }

    // 英文下的页面标题确实是英文（不是回退成了中文）
    await page.goto(`${serverURL}/account/security`)
    await expect(page.locator('main h1').first()).toHaveText('Account security')
    await expect(page.locator('main h3').first()).toHaveText('Two-factor authentication (TOTP 2FA)')
  })

  // 后台的页面（规则中心、导入任务、账号、角色、审计日志、首页总览）在英文模式下标题与表头不含中文。
  // 手写的后台页面删除之后，这些页面只有后台这一处
  test('英文模式下后台各页面的标题与表头不含中文', async ({ page }) => {
    await login({ page, serverURL, user: credentials })
    await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])

    for (const route of guardedAdminRoutes) {
      await page.goto(`${serverURL}${route}`)
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 })
      const chrome = await collectChrome(page, true, '', 'body')
      expect(chrome.length, route).toBeGreaterThan(0)
      expect(chrome.filter((text) => cjk.test(text)), route).toEqual([])
    }
  })

  // 开放集成台原先整页写死中文，后来才接进词典：守标题、表头、按钮、链接、表单标签、占位符与健康卡片。
  // 单元格里的密钥名、订阅地址、事件名是数据，不在采集范围里。
  // 顺带在英文界面里签发一把密钥：签发后的提示与这一行的状态、今日用量也是界面文字；自建的密钥按 ID 清理
  test('英文后台下开放集成台的界面文字不含中文', async ({ page }) => {
    const payload = await getPayload({ config })
    const keyName = `e2e-i18n-key-${Date.now().toString(36)}`
    const keyIds: string[] = []
    try {
      await login({ page, serverURL, user: credentials })
      await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])
      await page.goto(`${serverURL}/admin/integrations`)
      const view = page.getByTestId('admin-integrations-view')
      // 断言上的短说明给反向验证当判定串：端到端的输出只留末尾若干行，收到的文本不一定还在，说明一定在
      await expect(view.locator('h1'), 'DESK_H1').toHaveText('Integrations desk')

      // 签发表单在英文下走一遍：按钮、签发后的提示，以及刷新后密钥表里新的一行
      await page.getByTestId('apikey-name-input').fill(keyName)
      const issueButton = page.getByTestId('apikey-issue-btn')
      await expect(issueButton, 'DESK_ISSUE_BUTTON').toHaveText('Issue key')
      await issueButton.click()
      const issuedBox = page.getByTestId('issued-api-key-box')
      await expect(issuedBox).toBeVisible()
      await expect(issuedBox, 'DESK_NOTICE').toContainText('The full key is shown only this once')

      const issued = await payload.find({ collection: 'api-keys', where: { name: { equals: keyName } }, overrideAccess: true })
      expect(issued.docs).toHaveLength(1)
      const key = issued.docs[0] as { id: string; keyPrefix: string }
      keyIds.push(String(key.id))
      // 列依次是名称、前缀、作用域、限流/分、每日额度、状态、最近使用、今日用量
      const row = view.locator('table').first().locator('tbody tr', { hasText: keyName })
      await expect(row).toBeVisible()
      await expect(row.locator('td').nth(4), 'DESK_ROW_QUOTA').toHaveText('Unlimited')
      await expect(row.locator('td').nth(5), 'DESK_ROW_STATUS').toHaveText('Enabled')
      await expect(row.locator('td').nth(6), 'DESK_ROW_LAST_USED').toHaveText('Never used')
      await expect(page.getByTestId(`apikey-usage-${key.keyPrefix}`), 'DESK_USAGE_TODAY').toHaveText('No usage today')

      const texts = await view.evaluate((root) => {
        const visible = (element: Element) => element.getBoundingClientRect().width > 0
        const pick = (selector: string) =>
          [...root.querySelectorAll(selector)].filter(visible).map((element) => (element.textContent || '').trim())
        const attributes = (name: string) =>
          [...root.querySelectorAll(`[${name}]`)].filter(visible).map((element) => element.getAttribute(name) || '')
        return [
          ...pick('h1, h2, h3, h4, p, th, button, a.ab__link, label, strong'),
          ...pick('[data-testid="integration-health-grid"] > div > div'),
          ...pick('[data-testid="api-usage-panel"] > div > span'),
          ...attributes('placeholder'),
          ...attributes('title'),
          ...attributes('aria-label'),
        ]
      })
      expect(texts.length, 'DESK_TEXTS').toBeGreaterThan(40)
      expect(texts.filter((text) => cjk.test(text)), 'DESK_CHROME').toEqual([])
      // 词典里的 {name} 占位没填时，中英文界面都会原样露出来
      expect(texts.filter((text) => /\{\w+\}/.test(text)), 'DESK_PLACEHOLDER').toEqual([])
    } finally {
      // 只删这一条用例签发的密钥（先查明 ID 再按 ID 删；用量行外键指向密钥，先删用量行）
      if (keyIds.length > 0) {
        const pool = getDbPool()
        await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [keyIds])
        await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [keyIds])
      }
    }
  })

  // 公共页面（官网首页与三个子页面、能力详情、登录 / 注册 / 找回密码）未登录即可访问，是给外部访客看的，英文模式下同样不能夹杂中文
  test('英文模式下公共页面的标题、导航与要点不含中文', async ({ page }) => {
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const pages: Array<[route: string, selector: string]> = [
      ['/', 'main h1, main h2, main h3, main li, main p, main dd, nav a, footer h4, footer a, footer p'],
      ['/product', 'main h1, main h2, main h3, main li, main b, main p, nav a, footer h4'],
      ['/product/regex', 'main h1, main h2, main p, nav a, .crumbs a, .crumbs span'],
      ['/solutions', 'main h1, main h2, main h3, main h4, main li, main p, main th, main td, nav a'],
      // 常见问题的答案收在折叠面板里，采集之前先全部展开
      ['/deploy', 'main h1, main h2, main h3, main li, main p, main summary, nav a'],
      ['/devplan', 'main h1, main h2, main h3, main li, main p, main .devplan-badge, main .devplan-kind, main .devplan-tag, nav a, footer h4, footer a'],
      ['/login', 'aside h1, aside p, aside li, main h2'],
      ['/register', 'aside h1, aside p, aside li, main h2'],
      ['/forgot-password', 'aside h1, aside p, aside li, main h2'],
    ]

    for (const [route, selector] of pages) {
      await page.goto(`${serverURL}${route}`)
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      await expect(page.locator('main h1, aside h1').first()).toBeVisible()
      await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>('main details').forEach((details) => (details.open = true)))
      const texts = await collectChrome(page, false, selector)
      expect(texts.length, route).toBeGreaterThan(3)
      expect(texts.filter((text) => cjk.test(text)), route).toEqual([])
    }
  })

  // 应用内帮助中心分用户指南与开发指南两个板块，非中文语言环境下整份换成英文版：章节 id 一一对应，锚点才能在两种语言之间互相定位。
  // 这里守住三件事：文档更新后新增的小节在两种语言下都渲染出来；英文的小节标题与表头不含汉字；两份目录的小节 id 完全一致
  test('帮助中心：中英两种语言下小节都渲染、id 一致、英文标题与表头不含中文', async ({ page }) => {
    const userGuideSections = ['ug-security', 'ug-projects', 'ug-deliveries', 'ug-integrations', 'ug-governance', 'ug-benchmark', 'ug-admin-integrations']
    const devGuideSections = ['dg-open-api', 'dg-integrations', 'dg-observability', 'dg-security']
    const partTab = (locale: string, part: 'user' | 'dev') =>
      locale === 'zh' ? (part === 'user' ? '用户与工程师指南' : '二次开发指南') : part === 'user' ? 'User & Engineer Guide' : 'Developer Guide'

    await login({ page, serverURL, user: credentials })
    const idsByLocale: Record<string, string[]> = { zh: [], en: [] }

    for (const locale of ['zh', 'en'] as const) {
      await page.context().addCookies([
        { name: 'autobom-locale', value: locale, url: serverURL },
        { name: 'payload-lng', value: locale, url: serverURL },
      ])
      await page.goto(`${serverURL}/help`)
      // 中文的 lang 是 zh-CN（config.ts 里中文语言的标签），英文是 en
      await expect(page.locator('html')).toHaveAttribute('lang', locale === 'zh' ? 'zh-CN' : locale)
      await expect(page.locator('main h1').first()).toBeVisible()

      // 用户指南板块：新小节逐个可见；英文下小节标题与表头不含汉字
      await page.getByRole('tab', { name: partTab(locale, 'user') }).click()
      for (const id of userGuideSections) await expect(page.locator(`#${id}`)).toBeVisible()
      if (locale === 'en') {
        for (const selector of ['main h3', 'main th']) {
          const texts = await page.locator(selector).allTextContents()
          expect(texts.length, selector).toBeGreaterThan(10)
          expect(texts.filter((text) => cjk.test(text)), selector).toEqual([])
        }
      }

      // 开发指南板块：新小节逐个可见；英文下标题与表头同样不含汉字
      await page.getByRole('tab', { name: partTab(locale, 'dev') }).click()
      for (const id of devGuideSections) await expect(page.locator(`#${id}`)).toBeVisible()
      if (locale === 'en') {
        for (const selector of ['main h3', 'main th']) {
          const texts = await page.locator(selector).allTextContents()
          expect(texts.length, selector).toBeGreaterThan(5)
          expect(texts.filter((text) => cjk.test(text)), selector).toEqual([])
        }
      }

      // 两个板块的小节 id：从目录链接里取（href 形如 #ug-overview），切回用户指南再取一次
      idsByLocale[locale].push(...(await page.locator('.help-toc-section').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href') || ''))))
      await page.getByRole('tab', { name: partTab(locale, 'user') }).click()
      idsByLocale[locale].push(...(await page.locator('.help-toc-section').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href') || ''))))
    }

    // 两种语言下两个板块的小节 id 序列完全一致（先开发指南后用户指南，两边取法相同）
    expect(idsByLocale.en).toEqual(idsByLocale.zh)
  })

  // 规则版本的合并入口在版本详情页的生命周期条上：勾选其它版本，与当前版本合并成一个新的草稿。
  // 未勾选时不能提交，提示就在对话框里；对话框列出其它版本，各带三类规则的条数
  test('规则版本：合并入口列出其它版本，未勾选时不能提交', async ({ page }) => {
    const payload = await getPayload({ config })
    // 现造第二份草稿：合并对话框里至少有一个可勾选的版本（全新库里只有自动建的那一个已发布版本时也成立）
    const otherId = await seedDraft()
    const draftId = await seedDraft()
    const draft = await payload.findByID({ collection: 'rule-versions', id: draftId, depth: 0, overrideAccess: true })
    try {
      await login({ page, serverURL, user: credentials })
      await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])
      await page.goto(`${serverURL}/admin/collections/rule-versions/${draftId}`)
      const bar = page.locator('.ab-life')
      await expect(bar).toBeVisible()

      await bar.getByRole('button', { name: 'Merge other versions…' }).click()
      const dialog = page.locator('.ab-merge')
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('h1')).toHaveText('Merge into a new draft?')
      // 列出其它版本（各带三类规则的条数），不含当前版本
      const list = dialog.locator('.ab-merge__list')
      await expect(list.locator('li')).not.toHaveCount(0)
      await expect(list).not.toContainText(String(draft.versionCode))

      // 一个都不勾就提交：给出提示，对话框不关
      await dialog.getByRole('button', { name: 'Merge into a new draft', exact: true }).click()
      await expect(dialog.getByRole('alert')).toHaveText('Tick at least one version.')
      await expect(dialog).toBeVisible()

      // 勾上之后才能合并；一次最多再勾 5 个：第 6 个起点了也没有反应（不是禁用，点了状态不变）
      const boxes = dialog.locator('input[type="checkbox"]')
      const total = await boxes.count()
      for (const box of await boxes.all()) await box.click()
      const checked = () => boxes.evaluateAll((nodes) => nodes.filter((node) => (node as HTMLInputElement).checked).length)
      expect(await checked()).toBe(Math.min(total, 5))
      await expect(dialog.getByRole('button', { name: 'Merge into a new draft', exact: true })).toBeEnabled()
    } finally {
      await cleanupDraft(draftId)
      await cleanupDraft(otherId)
    }
  })

  // 审计日志的详情页在后台里：谁、什么时候、对什么做了什么，变更前后的逐字段对比，最下面是原始记录。
  // 审计记录只追加：这里直接造一条带变更快照的记录，断言不依赖库里已有什么
  test('审计日志：后台详情页按字段对比变更前后', async ({ page }) => {
    const payload = await getPayload({ config })
    const marker = `e2e-audit-${Date.now().toString(36)}`
    const audit = await payload.create({
      collection: 'audit-logs',
      data: {
        module: 'rules',
        action: 'update',
        targetType: 'rule-versions',
        targetId: marker,
        beforeData: { status: 'draft', note: 'unchanged' },
        afterData: { status: 'published', note: 'unchanged', extra: 'added' },
        meta: { source: 'e2e' },
      },
      overrideAccess: true,
    })
    const auditId = String(audit.id)
    try {
      await login({ page, serverURL, user: credentials })
      await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])

      await page.goto(`${serverURL}/admin/collections/audit-logs`)
      await expect(page.locator('h1', { hasText: 'Audit Logs' })).toBeVisible()

      await page.goto(`${serverURL}/admin/collections/audit-logs/${auditId}`)
      await expect(page.locator('.ab__head h1')).toHaveText('Update')
      await expect(page.locator('.ab__facts')).toContainText(`${marker}`)
      // 默认只看有变化的字段：状态改了、多了一个字段；没变的备注不列出来，条数在说明里
      const table = page.locator('.ab-cmp__table')
      const summary = page.locator('.ab-cmp__bar')
      await expect(summary).toContainText('Fields: 3 in total, 1 added, 0 removed, 1 changed, 1 unchanged')
      const statusRow = table.locator('.ab-cmp__row--changed').filter({ hasText: 'status' })
      await expect(statusRow).toContainText('draft')
      await expect(statusRow).toContainText('published')
      await expect(table.locator('.ab-cmp__row--added').filter({ hasText: 'extra' })).toContainText('added')
      await expect(table.locator('.ab-cmp__row--same')).toHaveCount(0)
      // 勾上「全部字段」：没变的备注也列出来
      await page.locator('.ab-cmp__toggle input').check()
      await expect(table.locator('.ab-cmp__row--same').filter({ hasText: 'note' })).toContainText('unchanged')
      // 上下文与原始记录都在
      const detail = page.locator('.ab')
      await expect(detail).toContainText('Context')
      await expect(detail).toContainText('Raw record')
      await expect(page.locator('.ab__head a.ab__link')).toHaveAttribute('href', '/admin/collections/audit-logs')
    } finally {
      await payload.delete({ collection: 'audit-logs', id: auditId, overrideAccess: true })
    }
  })
})
