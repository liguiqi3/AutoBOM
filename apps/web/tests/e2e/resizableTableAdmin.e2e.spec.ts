import { expect, test, type Locator, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const QUEUES = '[data-resizable-table="admin.ops.queues"]'
const GOLDEN = '[data-resizable-table="admin.benchmark.golden"]'
const CHANGES = '[data-resizable-table="admin.audit.changes"]'
// 后台自定义页面上登记过的 26 个键（components/resizableTables.test.ts 守着源码里的写法）
const KEYS = [
  'admin.audit.changes',
  'admin.benchmark.golden',
  'admin.benchmark.rules',
  'admin.benchmark.runs',
  'admin.benchmark.sources',
  'admin.import-job.price-sheets',
  'admin.integrations.api-keys',
  'admin.integrations.connections',
  'admin.integrations.deliveries',
  'admin.integrations.links',
  'admin.integrations.usage-days',
  'admin.integrations.usage-endpoints',
  'admin.integrations.usage-keys',
  'admin.integrations.webhooks',
  'admin.maintenance.retention',
  'admin.maintenance.runs',
  'admin.maintenance.storage',
  'admin.ops.capacity',
  'admin.ops.capacity-trend',
  'admin.ops.failed-jobs',
  'admin.ops.largest-files',
  'admin.ops.migrations',
  'admin.ops.queues',
  'admin.ops.request-errors',
  'admin.ops.storage',
  'admin.regex.test-runs',
]

// 后台自定义页面上的表格（第 176 节）：运维台、开放集成台、数据维护、基准视图、导入任务详情、正则工具条、审计详情的对比表
// 也接了列宽拖拽的包装组件。这里量的是后台特有的几样：后台不加载工作台的样式表，拖拽要的样式来自组件自己的样式表
//（热区、表头单元格的定位）；ab__table 这一组原先没有样式，现在单元格有内边距与分隔线；审计详情的对比表是固定布局、表头吸顶，
// 拖宽之后外层横向滚动。最后把英文界面下这些页面的表头走一遍。
// 拖动、记住、双击恢复的基本行为由 resizableTable.e2e.spec.ts 守着。
// 哪些表画得出来跟着数据走（空库上运维台的最近错误、失败任务、最大的文件，数据维护的三张表都可能没有）：
// 逐张量的是空库上也一定有的那几张，其余的只核对「画出来的都接了、样式都在」
test.describe('后台自定义页面表格的列宽拖拽', () => {
  test.describe.configure({ mode: 'serial' })
  let payload: Payload
  let auditId = ''
  // 用例自己建的客户（库里一条审计记录都没有时建一条，好让审计详情有东西可看），收尾按 ID 删
  let ownCustomerId = ''

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    const latest = async () => (await payload.find({ collection: 'audit-logs', limit: 1, sort: '-createdAt', depth: 0, overrideAccess: true })).docs[0]
    let audit = await latest()
    if (!audit) {
      ownCustomerId = String((await payload.create({ collection: 'customers', data: { name: 'e2e-resizable-admin', code: 'e2e-resizable-admin' } as never, overrideAccess: true })).id)
      audit = await latest()
    }
    if (!audit) throw new Error('库里没有审计记录，建客户也没有产生一条，审计详情无从打开')
    auditId = String(audit.id)
  })

  test.afterAll(async () => {
    if (ownCustomerId) await payload.delete({ collection: 'customers', id: ownCustomerId, overrideAccess: true })
    await cleanupTestUser()
  })

  // 后台语言钉成英文（下面按英文表头找列）：语言读 payload-lng 这个 cookie，进页面之前先放好
  const open = async (page: Page, url: string) => {
    await page.context().addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])
    await page.goto(`${serverURL}${url}`)
  }
  const widthsOf = (scope: Locator) => scope.locator('thead th').evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width * 10) / 10))
  const edgeOf = async (cell: Locator) => {
    await cell.scrollIntoViewIfNeeded()
    const box = (await cell.boundingBox())!
    return { x: box.x + box.width - 2, y: box.y + box.height / 2 }
  }
  const drag = async (page: Page, cell: Locator, dx: number) => {
    const edge = await edgeOf(cell)
    await page.mouse.move(edge.x, edge.y)
    await page.mouse.down()
    await page.mouse.move(edge.x + dx, edge.y, { steps: 6 })
    await page.mouse.up()
  }
  const doubleClick = async (page: Page, cell: Locator) => {
    const edge = await edgeOf(cell)
    await page.mouse.dblclick(edge.x, edge.y)
  }
  const savedOf = (page: Page, key: string) => page.evaluate((name) => globalThis.localStorage.getItem(`autobom.colwidths.${name}`), key)
  // 等包装组件接管完成（挂好监听后在容器上打的标记）再拖：接管之前的拖动会被丢掉，只会选中表头的文字
  const ready = (scope: Locator) => expect(scope).toHaveAttribute('data-resizable-ready', 'true')
  const layoutOf = (scope: Locator) => scope.locator('table').evaluate((table) => table.style.tableLayout)
  // 两边各列的宽相差都不到 0.5 像素（量出来的宽带小数，存下来的宽是整数）。
  // 不能逐列相等：拖过之后表从自动布局换成固定布局，各列的宽会差零点几像素（Linux 上实测差 0.1，Windows 上恰好相等）
  const closeWidths = (actual: number[], expected: number[], note: string) => {
    expect(actual, note).toHaveLength(expected.length)
    actual.forEach((width, index) => expect(width, `${note}：第 ${index + 1} 列`).toBeCloseTo(expected[index], 0))
  }

  test('运维台的队列表（ab__table 这一组）：补上的样式在，热区在表头右缘，拖动改列宽、刷新后还原、双击恢复默认', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await open(page, '/admin/ops')
    const wrap = page.locator(QUEUES)
    await expect(wrap.locator('tbody tr').first()).toBeVisible()
    await ready(wrap)
    // 后台的外层类名原样留在包装上；后台不加载工作台的样式表，包装上的 table-wrap 两个类在这里不起作用
    await expect(wrap).toHaveClass(/table-wrap--resizable/)
    await expect(wrap).toHaveClass(/\bab__table-wrap\b/)
    // 外层横向滚动、单元格有内边距与分隔线（这一组原先没有样式）
    await expect(wrap).toHaveCSS('overflow-x', 'auto')
    const first = wrap.locator('thead th').first()
    await expect(first).toHaveCSS('padding', '6px 8px')
    await expect(first).toHaveCSS('position', 'relative')
    await expect(first).toHaveCSS('white-space', 'nowrap')
    await expect(wrap.locator('tbody td').first()).toHaveCSS('border-top-width', '1px')
    // 拖拽的热区：表头右缘 6 像素，来自组件自己的样式表
    const handle = await first.evaluate((cell) => {
      const after = getComputedStyle(cell, '::after')
      return { content: after.content, cursor: after.cursor, position: after.position, width: after.width }
    })
    expect(handle).toEqual({ content: '""', cursor: 'col-resize', position: 'absolute', width: '6px' })

    const before = await widthsOf(wrap)
    expect(before.length).toBe(6)
    await drag(page, wrap.locator('thead th').nth(1), 120)
    const after = await widthsOf(wrap)
    expect(after[1]).toBeGreaterThan(before[1] + 110)
    closeWidths([after[0], ...after.slice(2)], [before[0], ...before.slice(2)], '别的列没有跟着变')
    expect(await layoutOf(wrap)).toBe('fixed')
    expect(JSON.parse((await savedOf(page, 'admin.ops.queues'))!)).toHaveLength(6)

    await page.reload()
    await expect(page.locator(QUEUES).locator('tbody tr').first()).toBeVisible()
    await expect(page.locator(QUEUES)).toHaveAttribute('data-resizable-ready', 'true')
    closeWidths(await widthsOf(page.locator(QUEUES)), after, '刷新之后还原')

    await doubleClick(page, page.locator(QUEUES).locator('thead th').nth(1))
    closeWidths(await widthsOf(page.locator(QUEUES)), before, '双击恢复默认')
    expect(await layoutOf(page.locator(QUEUES))).toBe('')
    expect(await savedOf(page, 'admin.ops.queues')).toBeNull()
  })

  test('基准视图（ab-table 这一组）：画出来的表各是各的键，拖过的列刷新后还原，另一张表不受影响', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await open(page, '/admin/benchmark')
    const golden = page.locator(GOLDEN)
    await expect(golden.locator('tbody tr').first()).toBeVisible()
    // 黄金基准不依赖数据库，空库上也一定有；另外三张跟着数据走，画出来的都核对接管与样式
    await ready(golden)
    const others = await page.locator('[data-resizable-table]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-resizable-table')))
    expect(others).toContain('admin.benchmark.golden')
    for (const key of others) {
      expect(KEYS).toContain(key)
      await ready(page.locator(`[data-resizable-table="${key}"]`))
    }
    // 这一张表铺满外层：拖宽一列，表格比外层宽了，外层滚动
    await expect(golden).toHaveClass(/\bab-table-wrap\b/)
    await expect(golden.locator('table')).toHaveCSS('min-width', '100%')
    const before = await widthsOf(golden)
    expect(before.length).toBe(5)
    await drag(page, golden.locator('thead th').nth(1), 100)
    const after = await widthsOf(golden)
    expect(after[1]).toBeGreaterThan(before[1] + 90)
    const scroll = await golden.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }))
    expect(scroll.scroll).toBeGreaterThan(scroll.client)
    const rules = page.locator('[data-resizable-table="admin.benchmark.rules"]')
    const rulesBefore = (await rules.count()) > 0 ? await widthsOf(rules) : null

    await page.reload()
    await expect(page.locator(GOLDEN).locator('tbody tr').first()).toBeVisible()
    await expect(page.locator(GOLDEN)).toHaveAttribute('data-resizable-ready', 'true')
    closeWidths(await widthsOf(page.locator(GOLDEN)), after, '刷新之后还原')
    if (rulesBefore) closeWidths(await widthsOf(page.locator('[data-resizable-table="admin.benchmark.rules"]')), rulesBefore, '别的表没有被带动')
    expect(await savedOf(page, 'admin.benchmark.golden')).not.toBeNull()
    expect(await savedOf(page, 'admin.benchmark.rules')).toBeNull()
    await doubleClick(page, page.locator(GOLDEN).locator('thead th').nth(1))
    closeWidths(await widthsOf(page.locator(GOLDEN)), before, '双击恢复默认')
  })

  test('审计详情的对比表：固定布局、表头吸顶都还在，拖宽第一列之后外层横向滚动，双击恢复', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await open(page, `/admin/collections/audit-logs/${auditId}`)
    const wrap = page.locator(CHANGES)
    await expect(wrap.locator('thead th')).toHaveCount(3)
    await ready(wrap)
    await expect(wrap).toHaveClass(/\bab-cmp__scroll\b/)
    await expect(wrap.locator('thead th').first()).toHaveCSS('position', 'sticky')
    await expect(wrap.locator('table')).toHaveCSS('table-layout', 'fixed')
    const before = await widthsOf(wrap)
    expect(before[0]).toBeCloseTo(220, 0)
    await drag(page, wrap.locator('thead th').first(), 60)
    const after = await widthsOf(wrap)
    expect(after[0]).toBeGreaterThan(before[0] + 50)
    closeWidths(after.slice(1), before.slice(1), '别的列没有跟着变')
    const scroll = await wrap.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }))
    expect(scroll.scroll).toBeGreaterThan(scroll.client)
    // 放开之后样式表里给第一列定的宽（220 像素）回来
    await doubleClick(page, wrap.locator('thead th').first())
    closeWidths(await widthsOf(wrap), before, '双击恢复默认')
    expect(await wrap.locator('thead th').first().evaluate((cell) => cell.style.width)).toBe('')
  })

  test('其余页面：画出来的表都接了、外层会横向滚动、表头是定位元素；没有表头的那张没有接；英文界面下表头没有汉字', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    let headers = 0
    const tablesSeen: string[] = []
    // 空库上也一定有表的页面；数据维护的三张表与正则工具条的那一张跟着数据走，可以为零
    const pages: Array<[string, string, boolean]> = [
      ['运维台', '/admin/ops', true],
      ['基准', '/admin/benchmark', true],
      ['开放集成台', '/admin/integrations', true],
      ['数据维护', '/admin/maintenance', false],
      ['正则规则', '/admin/collections/regex-patterns', false],
      ['审计详情', `/admin/collections/audit-logs/${auditId}`, true],
    ]
    for (const [name, url, mustHave] of pages) {
      await open(page, url)
      // 后面取数的表晚一点才画出来：等网络空闲再数
      await page.waitForLoadState('networkidle')
      const facts = await page.evaluate(() =>
        [...document.querySelectorAll('[data-resizable-table]')].map((wrap) => {
          const table = wrap.querySelector('table')!
          const head = table.tHead?.rows[0]?.cells[0] ?? null
          return {
            key: wrap.getAttribute('data-resizable-table'),
            ready: wrap.getAttribute('data-resizable-ready'),
            overflowX: getComputedStyle(wrap).overflowX,
            position: head ? getComputedStyle(head).position : '',
            headers: head ? Array.from(table.tHead!.rows[0].cells).map((cell) => (cell.textContent || '').trim()) : [],
            width: Math.round(wrap.getBoundingClientRect().width),
          }
        }),
      )
      if (mustHave) expect(facts.length, `${name}：一张表都没有`).toBeGreaterThan(0)
      for (const fact of facts) {
        expect(KEYS, `${name}：${fact.key} 不在登记过的键里`).toContain(fact.key)
        expect(fact.ready, `${name} ${fact.key}：没有接管`).toBe('true')
        expect(fact.width, `${name} ${fact.key}：画在看不见的地方`).toBeGreaterThan(0)
        expect(['auto', 'scroll'], `${name} ${fact.key}：外层不会横向滚动（${fact.overflowX}）`).toContain(fact.overflowX)
        expect(['relative', 'sticky'], `${name} ${fact.key}：表头单元格不是定位元素（${fact.position}）`).toContain(fact.position)
        for (const text of fact.headers) expect(text, `${name} ${fact.key} 的表头「${text}」`).not.toMatch(/[\u3400-\u9fff\uf900-\ufaff]/)
        headers += fact.headers.length
        tablesSeen.push(fact.key!)
      }
      // 页面上自己写的带表头的表都在包装里：包装外面剩下的只能是登记过的那一张（没有表头）
      const stray = await page.evaluate(() =>
        [...document.querySelectorAll('.ab__table-wrap:not([data-resizable-table]), .ab-table-wrap:not([data-resizable-table]), .ab-bench__table-wrap:not([data-resizable-table]), .ab-cmp__scroll:not([data-resizable-table])')].map((node) => ({ hasHead: Boolean(node.querySelector('thead')), testId: node.querySelector('[data-testid]')?.getAttribute('data-testid') ?? '' })),
      )
      for (const item of stray) expect(item.hasHead, `${name}：包装外面还有一张带表头的表`).toBe(false)
      if (name === '运维台') expect(stray, '运维台「系统诊断」没有表头，是唯一没接的一张').toHaveLength(1)
      // Payload 自己的列表表（外层是它的 .table）不在包装里
      expect(await page.locator('.table [data-resizable-table]').count(), `${name}：包装嵌进了 Payload 自己的表里`).toBe(0)
    }
    // 空库上也一定画得出来的几张
    for (const key of ['admin.ops.queues', 'admin.ops.storage', 'admin.ops.migrations', 'admin.benchmark.golden', 'admin.integrations.usage-days', 'admin.audit.changes']) expect(tablesSeen, `${key} 没有画出来`).toContain(key)
    expect(headers).toBeGreaterThan(40)
  })
})
