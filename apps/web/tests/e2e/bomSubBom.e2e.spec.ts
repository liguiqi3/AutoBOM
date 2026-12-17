import { expect, test, type Browser, type BrowserContext } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import type { Permission } from '../../src/lib/access/permissions'
import type { Actor } from '../../src/lib/access/policy'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import { decideRows } from '../../src/modules/review/services/decisions'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 多级 BOM（清单第 164 节）：BOM 详情页的「子 BOM」一栏设置与取消引用（只读的账号看得到、改不了，接口也拒绝）；
// 报价单详情页按先父后子列出各层、层级序号、累计数量与按层级的成本，能只看第一层；重新计价之后「计价记录」页签里逐行列出各层的变化；
// 后台的 BOM 行表单里逐行设置引用、成环时保存被拦下并把原因显示出来（清单第 170 节的走查）；英文界面。
// 夹具与集成用例共用 helpers/seedQuotableBom：子装配是 root 的第 5 行，引用同一个客户的另一份 BOM（它的两行都有价）
test.describe('多级 BOM', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const track: QuotableTrack = emptyQuotableTrack()
  const emailOf = (name: string) => `e2e-sb-${marker}-${name}@autobom.test`
  let payload: Payload
  let root: QuotableSeed
  let sub: QuotableSeed
  // root 的第 5 行：引用 sub 的子装配（2 个）
  let asmRowId = ''
  let quotationId = ''
  const rootLabel = () => `e2e-sb-${marker}-v1`
  const subLabel = () => `e2e-sb-${marker}-sub-v1`

  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  const addUser = async (email: string, role: string) => {
    const user = await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })
    track.users.push(String(user.id))
    return String(user.id)
  }
  const addRole = async (name: string, permissions: Permission[]) => {
    const role = await payload.create({ collection: 'roles', data: { name, code: `e2e-sb-${marker}-${name}`, permissions, dataScope: 'all', isSystem: false, status: 'active' }, overrideAccess: true })
    track.roles.push(String(role.id))
    return String(role.id)
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    const engineerId = await addUser(emailOf('engineer'), await roleId(payload, 'engineer'))
    // 能进后台的账号：走查后台的 BOM 行表单
    await addUser(emailOf('admin'), await roleId(payload, 'admin'))
    // 只能看 BOM：一栏看得到，没有设置的入口
    await addUser(emailOf('viewer'), await addRole('viewer', ['bom.read', 'quotes.read']))
    const engineer = (await payload.findByID({ collection: 'users', id: engineerId, depth: 0, overrideAccess: true })) as Actor
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const a = await seedQuotableBom(payload, { marker: `e2e-sb-${marker}`, reviewedBy: engineerId, ruleVersionId })
    const b = await seedQuotableBom(payload, { marker: `e2e-sb-${marker}-sub`, reviewedBy: engineerId, ruleVersionId, customerId: a.seed.customerId })
    root = a.seed
    sub = b.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...a.track[key], ...b.track[key])
    // 子 BOM：待确认的那一行不进报价（忽略掉）；原先缺价的物料补上价（4 元一个）。这样子装配的两行都有成本
    await decideRows(payload, { bomFileId: sub.bomFileId, user: engineer, action: 'ignore_row', rowIds: [sub.rowIds.open] })
    const item = await payload.create({
      collection: 'price-items',
      data: { priceList: sub.priceListId, material: sub.unpricedMaterialId, materialCode: `e2e-sb-${marker}-sub-B`, unit: 'PCS', moq: 1, leadTimeDays: 7, tiers: [{ minQty: 1, unitPrice: 4 }] },
      overrideAccess: true,
    })
    track.priceItems.push(String(item.id))
    const asm = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: root.bomFileId, customer: root.customerId, rowNo: 5, rawData: { rowNo: 5, 数量: 2 }, description: '电源板组件', qty: 2, refdes: 'U1', currentStatus: 'confirmed' },
      overrideAccess: true,
    })
    asmRowId = String(asm.id)
    track.rows.push(asmRowId)
  })

  test.afterAll(async () => {
    await cleanupQuotableBom(getDbPool(), track)
  })

  const confirmNext = (page: import('@playwright/test').Page, messages: string[]) => {
    page.once('dialog', (dialog) => {
      messages.push(dialog.message())
      void dialog.accept()
    })
  }
  const lineNumbersOf = (rows: import('@playwright/test').Locator) => rows.evaluateAll((nodes) => nodes.map((node) => (node.querySelector('td')?.textContent || '').trim()))

  test('BOM 详情页的「子 BOM」一栏：选一行、引用一份子 BOM、取消引用；子 BOM 那一边列出谁引用了它；只读的账号看得到、改不了', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/bom/${root.bomFileId}`)
    const bar = page.getByTestId('bom-sub-bom-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toContainText('还没有引用子 BOM 的行。')

    const set = async () => {
      await page.getByTestId('bom-sub-bom-row').selectOption(asmRowId)
      await page.getByTestId('bom-sub-bom-target').selectOption(sub.bomFileId)
      await page.getByTestId('bom-sub-bom-set').click()
    }
    await set()
    await expect(bar.getByRole('status')).toHaveText(`已把第 5 行引用到「${subLabel()}」。`)
    const rows = page.getByTestId('bom-sub-bom-rows').locator('tbody tr')
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText(subLabel())
    await expect(rows.first().locator(`a[href="/bom/${sub.bomFileId}"]`)).toHaveCount(1)

    // 取消引用：表格回到空的状态
    await page.getByTestId('bom-sub-bom-clear').click()
    await expect(bar.getByRole('status')).toHaveText('已取消第 5 行的子 BOM 引用。')
    await expect(page.getByTestId('bom-sub-bom-rows')).toHaveCount(0)
    await expect(bar).toContainText('还没有引用子 BOM 的行。')
    // 再引用一次：后面的报价用
    await set()
    await expect(rows).toHaveCount(1)

    // 子 BOM 那一边：被 root 的第 5 行引用，点过去落在那一行上
    await page.goto(`${serverURL}/bom/${sub.bomFileId}`)
    await expect(bar).toContainText('被这些 BOM 引用：')
    const usage = bar.getByRole('link', { name: rootLabel() })
    await expect(usage).toHaveAttribute('href', `/bom/${root.bomFileId}?row=${asmRowId}`)

    // 只读的账号：一栏在、引用的那一行看得到，没有「取消引用」与设置的表单；经接口也设不了
    const viewer = await session(browser, emailOf('viewer'))
    const viewerPage = await viewer.newPage()
    await viewerPage.goto(`${serverURL}/bom/${root.bomFileId}`)
    await expect(viewerPage.getByTestId('bom-sub-bom-rows').locator('tbody tr')).toHaveCount(1)
    await expect(viewerPage.getByTestId('bom-sub-bom-set')).toHaveCount(0)
    await expect(viewerPage.getByTestId('bom-sub-bom-clear')).toHaveCount(0)
    const denied = await viewer.request.post(`${serverURL}/api/bom/${root.bomFileId}/sub-bom`, { data: { rowId: asmRowId, subBomId: null } })
    expect(denied.status()).toBe(403)
    // 设置用的两个下拉按关键字找的接口（清单第 172 节）：只读的账号找不了，没登录 401
    expect((await viewer.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom?kind=rows&q=U1`)).status()).toBe(403)
    const anonymous = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await anonymous.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom?kind=rows&q=U1`)).status()).toBe(401)
    await anonymous.close()
    await viewer.close()

    // 接口：设置之后原样回；引用没变时不算改动
    const unchanged = await context.request.post(`${serverURL}/api/bom/${root.bomFileId}/sub-bom`, { data: { rowId: asmRowId, subBomId: sub.bomFileId } })
    expect(unchanged.status()).toBe(200)
    expect(((await unchanged.json()) as { rowId: string; changed: boolean })).toMatchObject({ rowId: asmRowId, changed: false })
    // 找行：第 5 行（位号 U1）带着它引用的子 BOM；找子 BOM 按名字；kind 不对 422，范围外与不存在 404
    const found = await context.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom?kind=rows&q=U1`)
    expect(found.status()).toBe(200)
    expect(found.headers()['cache-control']).toBe('no-store')
    const foundBody = (await found.json()) as { success: boolean; kind: string; limit: number; matched: number; rows: Array<{ id: string; rowNo: number; subBom: { id: string; versionLabel: string } | null }> }
    expect(foundBody).toMatchObject({ success: true, kind: 'rows', limit: 50, matched: 1 })
    expect(foundBody.rows[0]).toMatchObject({ id: asmRowId, rowNo: 5, subBom: { id: sub.bomFileId, versionLabel: subLabel() } })
    const targets = await context.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom?kind=targets&q=${encodeURIComponent('-sub-v1')}`)
    expect(targets.status()).toBe(200)
    expect(((await targets.json()) as { kind: string; options: Array<{ id: string }> })).toMatchObject({ kind: 'targets', options: [{ id: sub.bomFileId }] })
    expect((await context.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom?kind=nothing`)).status()).toBe(422)
    expect((await context.request.get(`${serverURL}/api/bom/${root.bomFileId}/sub-bom`)).status()).toBe(422)
    expect((await context.request.get(`${serverURL}/api/bom/00000000-0000-4000-8000-000000000000/sub-bom?kind=rows&q=U1`)).status()).toBe(404)
    // 后台表单与 Payload REST 的保存走同一道关（清单第 168 节）：经 Payload REST 让 sub 反过来引用 root（成环），回 422、原因按请求的语言，引用没有存下
    await context.addCookies([{ name: 'payload-lng', value: 'en', url: serverURL }])
    const cycle = await context.request.patch(`${serverURL}/api/bom-rows/${sub.rowIds.priced}`, { data: { subBom: root.bomFileId } })
    expect(cycle.status()).toBe(422)
    expect(((await cycle.json()) as { errors: Array<{ message: string }> }).errors[0]?.message).toBe(
      'This reference would form a cycle: expanding this sub-BOM leads back to the current BOM.',
    )
    expect(String((await payload.findByID({ collection: 'bom-rows', id: sub.rowIds.priced, depth: 0, overrideAccess: true })).subBom ?? '')).toBe('')
    await context.close()
  })

  test('报价单：明细按先父后子列出各层，层级序号与累计数量，按层级的成本，能只看第一层；重新计价之后逐行列出各层的变化；英文界面', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/bom/${root.bomFileId}`)
    await page.getByRole('button', { name: /生成报价单/ }).click()
    await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/, { timeout: 30_000 })
    quotationId = page.url().split('/').pop() as string
    track.quotations.push(quotationId)

    // 明细页签的那一块（说明与开关在表格外面）
    const panel = page.locator('section.card', { has: page.locator('table.qd-items') })
    const table = page.locator('table.qd-items')
    const items = table.locator('tbody tr')
    await expect(items).toHaveCount(6)
    // 层级序号：第一层是自己的序号，子 BOM 里的行是 4.1、4.2
    expect(await lineNumbersOf(items)).toEqual(['1', '2', '3', '4', '4.1', '4.2'])
    await expect(panel).toContainText('展开后共 2 层')
    await expect(panel).toContainText('1 份子 BOM')
    await expect(table.locator('thead')).toContainText('累计数量')
    // 引用子 BOM 的那一行：带着「子 BOM」的标记与指向那份 BOM 的链接；成本是从它展开出来的两行滚上来的（10 × 10 + 5 × 4 = 120 一个，2 个 240）
    await expect(items.nth(3)).toContainText('子 BOM')
    await expect(items.nth(3).locator(`a[href="/bom/${sub.bomFileId}"]`)).toHaveText(subLabel())
    await expect(items.nth(3)).toContainText('U1')
    // 材料成本 100 + 200 + 40 = 340；小计 115 + 276 = 391；含税 441.83
    const totals = page.locator('.qd-totals')
    await expect(totals).toContainText('CNY 340.00')
    await expect(totals).toContainText('CNY 391.00')
    await expect(totals).toContainText('CNY 441.83')

    // 只看第一层：子 BOM 里的两行收起来；再放出来
    const toggle = page.getByTestId('quotation-items-levels')
    await expect(toggle).toHaveText('只看第一层')
    await toggle.click()
    await expect(items).toHaveCount(4)
    expect(await lineNumbersOf(items)).toEqual(['1', '2', '3', '4'])
    await expect(toggle).toHaveText('看全部层级')
    await toggle.click()
    await expect(items).toHaveCount(6)

    // 汇总：按层级的成本
    await page.getByRole('tab', { name: '汇总' }).click()
    const byLevel = page.locator('table', { has: page.locator('th', { hasText: '层级' }) })
    await expect(byLevel.locator('tbody tr')).toHaveCount(2)
    await expect(byLevel.locator('tbody tr').nth(0)).toContainText('第 1 层')
    await expect(byLevel.locator('tbody tr').nth(1)).toContainText('第 2 层')

    // 顶层用 20 个子装配：子 BOM 里的行按 200 个取价（过了 100 个的档，10 元 → 8 元）、按 100 个取价；小计 115 + 2300 = 2415
    await payload.update({ collection: 'bom-rows', id: asmRowId, data: { qty: 20 }, overrideAccess: true })
    const messages: string[] = []
    confirmNext(page, messages)
    await page.locator('.qd-actions').getByRole('button', { name: '重新计价' }).click()
    await expect(totals).toContainText('CNY 2,415.00', { timeout: 30_000 })

    await page.getByRole('tab', { name: '计价记录' }).click()
    const diff = page.getByTestId('quotation-compare')
    await expect(diff).toContainText('有变化: 3')
    await expect(diff).toContainText('未变: 3')
    await expect(diff).toContainText('核对：小计的差与逐行之和一致。')
    const changedRows = diff.locator('table').nth(1).locator('tbody tr')
    await expect(changedRows).toHaveCount(3)
    expect(await lineNumbersOf(changedRows)).toEqual(['4', '4.1', '4.2'])
    // 逐行的差额：子装配 2300 − 276、子 BOM 的两行 1840 − 230、460 − 46；合计的差只与第一层核对
    await expect(changedRows.nth(0).locator('td').last()).toHaveText('+2,024.00')
    await expect(changedRows.nth(1).locator('td').last()).toHaveText('+1,610.00')
    await expect(changedRows.nth(2).locator('td').last()).toHaveText('+414.00')
    await expect(changedRows.nth(2)).not.toContainText('单价')
    await expect(changedRows.nth(2)).toContainText('数量')
    await expect(changedRows.nth(2)).toContainText('行金额')

    // 接口：对比里子 BOM 的行带着层级与父行；合计的差与第一层逐行之和相等
    const compared = await context.request.get(`${serverURL}/api/quotations/${quotationId}/compare`)
    expect(compared.status()).toBe(200)
    const body = (await compared.json()) as { diff: { rows: Array<{ key: string; lineNo: number; after: { level: number; parentLine: number | null; qty: number } | null }>; summary: { changed: number; balanced: boolean } } }
    expect(body.diff.rows.filter((row) => row.after && row.after.level === 2).map((row) => [row.lineNo, row.after?.parentLine, row.after?.qty])).toEqual([
      [5, 4, 200],
      [6, 4, 100],
    ])
    expect(body.diff.rows.find((row) => row.lineNo === 4)?.key).toBe(asmRowId)
    expect(body.diff.summary).toMatchObject({ changed: 3, balanced: true })
    await context.close()

    // 英文界面：一栏、明细的表头与开关、按层级的成本、对比页签的表头都是英文；表体与下拉里是数据，不采集
    const english = await session(browser, emailOf('engineer'))
    await english.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const englishPage = await english.newPage()
    await englishPage.goto(`${serverURL}/bom/${root.bomFileId}`)
    const englishBar = englishPage.getByTestId('bom-sub-bom-bar')
    await expect(englishBar).toContainText('Sub-BOMs')
    await expect(englishBar.getByTestId('bom-sub-bom-rows').locator('tbody tr')).toHaveCount(1)
    await expect(englishBar.getByRole('link', { name: subLabel() })).toHaveCount(1)
    await expect(englishBar.getByTestId('bom-sub-bom-set')).toHaveText('Reference')
    await expect(englishBar.getByTestId('bom-sub-bom-clear')).toHaveText('Remove')
    // 下拉里是数据（行的位号与子 BOM 的名字），不采集
    await expect(englishBar.getByTestId('bom-sub-bom-row')).toHaveAttribute('aria-label', 'BOM row')
    await expect(englishBar.getByTestId('bom-sub-bom-target')).toHaveAttribute('aria-label', 'Sub-BOM')
    // 不采集属性：表体单元的悬停提示里是数据
    await expectEnglish(englishPage, 'BOM_SUB_BOM_BAR', { text: '[data-testid="bom-sub-bom-bar"] strong, [data-testid="bom-sub-bom-bar"] th, [data-testid="bom-sub-bom-bar"] .button, [data-testid="bom-sub-bom-bar"] p, [data-testid="bom-sub-bom-bar"] span', attributes: [], notWithin: 'tbody, select, td' }, 5)
    await englishPage.goto(`${serverURL}/bom/${sub.bomFileId}`)
    await expect(englishPage.getByTestId('bom-sub-bom-bar')).toContainText('Referenced by these BOMs:')
    await englishPage.goto(`${serverURL}/quotations/${quotationId}`)
    const englishTable = englishPage.locator('table.qd-items')
    await expect(englishTable.locator('tbody tr')).toHaveCount(6)
    await expect(englishPage.locator('section.card', { has: englishTable })).toContainText('Levels after expansion: 2')
    await expect(englishPage.locator('section.card', { has: englishTable })).toContainText('sub-BOMs in use: 1')
    await expect(englishPage.getByTestId('quotation-items-levels')).toHaveText('Top level only')
    await expectEnglish(englishPage, 'QUOTATION_LEVELS', { text: 'table.qd-items thead th, [data-testid="quotation-items-levels"]', attributes: [], notWithin: 'tbody, [data-testid="quotation-export-language"]' }, 5)
    await englishPage.getByRole('tab', { name: 'Summary' }).click()
    await expect(englishPage.locator('main')).toContainText('Cost by level')
    await expect(englishPage.locator('main')).toContainText('Level 1')
    await englishPage.goto(`${serverURL}/quotations/${quotationId}?tab=compare`)
    await expectEnglish(
      englishPage,
      'QUOTATION_LEVELS_COMPARE',
      { text: '[data-testid="quotation-compare"] thead th, [data-testid="quotation-compare"] p', attributes: [], notWithin: 'tbody, [data-testid="quotation-export-language"]' },
      5,
    )
    await expect(englishPage.getByTestId('quotation-compare')).toContainText('Quantity')
    await expect(englishPage.getByTestId('quotation-compare')).toContainText('Line amount')
    await english.close()
  })

  test('后台的 BOM 行表单：逐行设置引用；让两份 BOM 互相引用时保存被拦下、原因显示在页面上；没改引用的保存照常', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'))
    const page = await context.newPage()
    const referenceOf = async (rowId: string) =>
      String((await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).subBom ?? '')
    // 在表单的「子 BOM」下拉里选一份 BOM 再保存
    const pick = async (rowId: string, label: string) => {
      await page.goto(`${serverURL}/admin/collections/bom-rows/${rowId}`)
      await page.locator('#field-subBom .rs__control').first().click()
      await page.locator('#field-subBom .rs__option', { hasText: label }).first().click()
      await page.locator('#action-save').click()
    }

    // 设置引用：root 的另一行引用 sub（第 5 行早已引用了它）
    const other = root.rowIds.priced
    await pick(other, subLabel())
    await expect
      .poll(() => referenceOf(other), { message: '后台表单保存之后引用应当存下来', timeout: 15_000 })
      .toBe(sub.bomFileId)

    // 成环：让 sub 的那一行反过来引用 root——保存被拦下，原因写在页面上，引用没有存下
    const priced = sub.rowIds.priced
    await page.goto(`${serverURL}/admin/collections/bom-rows/${priced}`)
    const saveAttempt = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes(`/api/bom-rows/${priced}`))
    await page.locator('#field-subBom .rs__control').first().click()
    await page.locator('#field-subBom .rs__option', { hasText: rootLabel() }).first().click()
    await page.locator('#action-save').click()
    expect((await saveAttempt).status()).toBe(422)
    // 后台在这一条走查里是英文界面，原因按请求的语言给，显示在右下角的提示条上（四秒后自己消失）
    await expect(page.locator('.toast-error').first()).toContainText('This reference would form a cycle: expanding this sub-BOM leads back to the current BOM.')
    expect(await referenceOf(priced)).toBe('')
    expect(await referenceOf(other)).toBe(sub.bomFileId)

    // 没改引用的保存：把数量改了再保存，引用原样留着
    await page.goto(`${serverURL}/admin/collections/bom-rows/${other}`)
    await page.locator('#field-qty').fill('3')
    await page.locator('#action-save').click()
    await expect.poll(() => payload.findByID({ collection: 'bom-rows', id: other, depth: 0, overrideAccess: true }).then((doc) => doc.qty)).toBe(3)
    expect(await referenceOf(other)).toBe(sub.bomFileId)
    await context.close()
    // 收尾：这一行上的引用是这一条走查加的，去掉它，夹具回到「只有第 5 行引用 sub」
    await payload.update({ collection: 'bom-rows', id: other, data: { subBom: null }, overrideAccess: true })
  })

  test('设置引用的两个下拉按关键字找：当前页之外的行找得到、不在最近 200 份里的子 BOM 按名字找得到，找不到与匹配的太多时各有一句提示；英文界面', async ({ browser }) => {
    // 详情页一页 100 行：给 root 再加 105 行填充，要找的那一行（第 115 行）落在第 2 页上，下拉里本来没有它
    const added: string[] = []
    for (let rowNo = 10; rowNo <= 114; rowNo += 1) {
      const created = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: root.bomFileId, customer: root.customerId, rowNo, rawData: { rowNo, 数量: 1 }, qty: 1, refdes: `FILL-${rowNo}`, currentStatus: 'confirmed' },
        overrideAccess: true,
      })
      added.push(String(created.id))
    }
    const target = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: root.bomFileId, customer: root.customerId, rowNo: 115, rawData: { rowNo: 115, 数量: 1 }, description: '搜索用的子装配', qty: 1, refdes: 'ZZ-E2E-SEARCH', currentStatus: 'confirmed' },
      overrideAccess: true,
    })
    added.push(String(target.id))
    // 同一客户的 BOM 再加 201 份：先建一份用来找的（oldTarget），再建 200 份填充的（都比它晚）。不输入关键字时子 BOM 的下拉里只有
    // 最近上传的 200 份（都是填充的），oldTarget 不在里面；这一栏的引用清单里也没有它——它的名字只能从搜索结果里选中的那一项上取，
    // 设置之后的提示里要写得出来。sub 不适合用来验这一处：第 5 行早就引用着它，名字从引用清单里就取得到
    const subDoc = await payload.findByID({ collection: 'bom-files', id: sub.bomFileId, depth: 0, overrideAccess: true })
    const oldTarget = await payload.create({
      collection: 'bom-files',
      data: { file: String(subDoc.file), customer: root.customerId, versionLabel: `e2e-sb-${marker}-old-v1`, projectName: '更早上传的子装配', hash: `e2e-sb-${marker}-old`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    const oldTargetId = String(oldTarget.id)
    const oldLabel = `e2e-sb-${marker}-old-v1`
    const extraBoms = [oldTargetId]
    // 创建时间是毫秒精度的：隔几毫秒再建填充的，保证 oldTarget 的创建时间严格早于它们
    await new Promise((resolve) => setTimeout(resolve, 10))
    for (let base = 0; base < 200; base += 25) {
      const created = await Promise.all(
        Array.from({ length: 25 }, (_value, offset) => {
          const index = base + offset
          return payload.create({
            collection: 'bom-files',
            data: {
              file: String(subDoc.file),
              customer: root.customerId,
              versionLabel: `e2e-sb-${marker}-fill-${index}`,
              projectName: `填充 ${index}`,
              hash: `e2e-sb-${marker}-fill-${index}`,
              parseStatus: 'completed',
            },
            overrideAccess: true,
          })
        }),
      )
      extraBoms.push(...created.map((doc) => String(doc.id)))
    }
    const targetLabel = (referencing: string) => `#115 · ZZ-E2E-SEARCH · 搜索用的子装配${referencing ? ` · ${referencing}` : ''}`
    try {
      const context = await session(browser, emailOf('engineer'))
      const page = await context.newPage()
      await page.goto(`${serverURL}/bom/${root.bomFileId}`)
      const bar = page.getByTestId('bom-sub-bom-bar')
      const rowSearch = bar.getByTestId('bom-sub-bom-row-search')
      const rowSelect = bar.getByTestId('bom-sub-bom-row')
      const rowStatus = bar.getByTestId('bom-sub-bom-row-status')
      const targetSearch = bar.getByTestId('bom-sub-bom-target-search')
      const targetSelect = bar.getByTestId('bom-sub-bom-target')

      // 不输入关键字：下拉里只有当前页上的行，要找的那一行不在
      await expect(rowSearch).toHaveAttribute('placeholder', '行号 / 位号 / PN / 描述')
      await expect(rowSelect.locator(`option[value="${target.id}"]`)).toHaveCount(0)
      await expect(rowSelect.locator('option')).toHaveCount(101)

      // 按位号找：停顿一下之后下拉里换成匹配的行，选中它；子 BOM 按名字找
      await rowSearch.fill('zz-e2e')
      await expect(rowSelect.locator(`option[value="${target.id}"]`)).toHaveText(targetLabel(''))
      await expect(rowSelect.locator('option')).toHaveCount(2)
      await rowSelect.selectOption(target.id)
      // 不输入关键字：子 BOM 的下拉里只有最近上传的 200 份（都是填充的），要找的 oldTarget 不在里面
      await expect(targetSearch).toHaveAttribute('placeholder', '版本标识 / 项目名')
      await expect(targetSelect.locator(`option[value="${oldTargetId}"]`)).toHaveCount(0)
      await expect(targetSelect.locator('option')).toHaveCount(201)
      // 按名字找得到；选中它
      await targetSearch.fill('-old-v1')
      await expect(targetSelect.locator('option')).toHaveCount(2)
      await expect(targetSelect.locator(`option[value="${oldTargetId}"]`)).toHaveText(`${oldLabel} · 更早上传的子装配`)
      await targetSelect.selectOption(oldTargetId)
      await page.getByTestId('bom-sub-bom-set').click()
      // 提示里写的是它的版本标识，不是它的编号（它既不在下拉的默认选项里、也不在引用清单里，名字取选中时记下的）
      await expect(bar.getByRole('status')).toHaveText(`已把第 115 行引用到「${oldLabel}」。`)
      // 设置成功之后搜索框清空，下拉回到当前页上的行
      await expect(rowSearch).toHaveValue('')
      await expect(rowSelect).toHaveValue('')
      // 再找一次：已经引用了的行在后面标出来
      await rowSearch.fill('zz-e2e')
      await expect(rowSelect.locator(`option[value="${target.id}"]`)).toHaveText(targetLabel(`已引用「${oldLabel}」`))

      // 找不到；匹配的太多（105 行填充的位号都带 FILL）
      await rowSearch.fill('no-such-row')
      await expect(rowStatus).toHaveText('没有找到匹配的，换个关键字。')
      await expect(rowSelect.locator('option')).toHaveCount(1)
      await rowSearch.fill('FILL')
      await expect(rowStatus).toHaveText('找到 105 条，只列出前 50 条；换个更具体的关键字。')
      await expect(rowSelect.locator('option')).toHaveCount(51)
      // 纯数字：行号正好是它的那一行排在最前；选中它
      await rowSearch.fill('115')
      await expect(rowSelect.locator('option').nth(1)).toHaveAttribute('value', target.id)
      await rowSelect.selectOption(target.id)
      // 关键字清空之后回到当前页上的行；选中的那一行不在这一页上，仍留在下拉里、仍是选中的
      await rowSearch.fill('')
      await expect(rowStatus).toHaveCount(0)
      await expect(rowSelect.locator('option')).toHaveCount(102)
      await expect(rowSelect).toHaveValue(target.id)
      await context.close()

      // 英文界面：搜索框的占位与无障碍名称、三种提示都是英文；一栏里的界面文字没有中文（表体与下拉里是数据，不采集）
      const english = await session(browser, emailOf('engineer'))
      await english.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
      const englishPage = await english.newPage()
      await englishPage.goto(`${serverURL}/bom/${root.bomFileId}`)
      const englishBar = englishPage.getByTestId('bom-sub-bom-bar')
      const englishSearch = englishBar.getByTestId('bom-sub-bom-row-search')
      const englishSelect = englishBar.getByTestId('bom-sub-bom-row')
      await expect(englishSearch).toHaveAttribute('placeholder', 'Row / refdes / PN / description')
      await expect(englishBar.getByTestId('bom-sub-bom-target-search')).toHaveAttribute('placeholder', 'Version label / project')
      await expect(englishSearch).toHaveAttribute('aria-label', 'BOM row')
      await expect(englishBar.getByTestId('bom-sub-bom-target-search')).toHaveAttribute('aria-label', 'Sub-BOM')
      await expect(englishBar.locator('label > span')).toHaveText(['BOM row', 'Sub-BOM'])
      await expect(englishSelect.locator('option').first()).toHaveText('Pick a row')
      await englishSearch.fill('no-such-row')
      await expect(englishBar.getByTestId('bom-sub-bom-row-status')).toHaveText('No match. Try another keyword.')
      await englishSearch.fill('FILL')
      await expect(englishBar.getByTestId('bom-sub-bom-row-status')).toHaveText('Found 105 matches. Only the first 50 are listed; try a more specific keyword.')
      await expectEnglish(
        englishPage,
        'BOM_SUB_BOM_SEARCH',
        { text: '[data-testid="bom-sub-bom-bar"] strong, [data-testid="bom-sub-bom-bar"] th, [data-testid="bom-sub-bom-bar"] .button, [data-testid="bom-sub-bom-bar"] p, [data-testid="bom-sub-bom-bar"] span', attributes: [], notWithin: 'tbody, select, td' },
        5,
      )
      // 已经引用了的标记（下拉里是数据混着界面文字，逐字比）
      await englishSearch.fill('zz-e2e')
      await expect(englishSelect.locator(`option[value="${target.id}"]`)).toHaveText(`#115 · ZZ-E2E-SEARCH · 搜索用的子装配 · Already references “${oldLabel}”`)
      await english.close()
    } finally {
      // 收尾：这一条加的行与 201 份 BOM（oldTarget 与 200 份填充的）全部删掉（第 115 行上的引用随之去掉）
      await payload.delete({ collection: 'bom-rows', where: { id: { in: added } }, overrideAccess: true })
      await payload.delete({ collection: 'bom-files', where: { id: { in: extraBoms } }, overrideAccess: true })
    }
  })
})
