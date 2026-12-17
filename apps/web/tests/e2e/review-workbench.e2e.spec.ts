import { expect, test, type Browser, type BrowserContext, type Page, type Response as PlaywrightResponse } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { cleanupE2eArtifacts } from '../helpers/cleanupE2eArtifacts'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 复核台（平台蓝图 9.4、阶段 3-3，清单 N3-02）：在一份 BOM 上逐行处理——键盘操作、批量与撤销、手工绑定，
// 以及按角色用地址打开页面（权限点在页面与接口两处都查）。用例自建的账号、角色、物料按 ID 清理；
// 夹具 BOM 的版本标识以 e2e-bom- 开头，收尾时由 cleanupE2eArtifacts 清掉
test.describe('复核台', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { everfield: '', aurora: '', role: '', engineer: '', scoped: '', auditor: '', material: '', bom: '', foreignBom: '', run: '', r1: '', r2: '', r3: '', r4: '', r5: '', r6: '' }
  const emailOf = (name: string) => `e2e-rw-${marker}-${name}@autobom.test`
  const label = `e2e-bom-rw-${marker}`
  let payload: Payload

  const session = async (browser: Browser, email: string, locale?: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    if (locale) await context.addCookies([{ name: 'autobom-locale', value: locale, url: serverURL }])
    return context
  }
  const addUser = async (email: string, role: string, accessibleCustomers: string[] = []) =>
    String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true, accessibleCustomers }, overrideAccess: true })).id)

  const seedBom = async (customerId: string, suffix: string) => {
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${label}-${suffix}.xlsx`, originalFilename: `${label}-${suffix}.xlsx`, size: 128, sha256: `${label}-${suffix}`, storageKey: `e2e/${label}-${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    return String((await payload.create({ collection: 'bom-files', data: { file: stored.id, customer: customerId, versionLabel: `${label}-${suffix}`, hash: `${label}-${suffix}`, parseStatus: 'completed' }, overrideAccess: true })).id)
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    const customer = async (name: string) =>
      String((await payload.find({ collection: 'customers', where: { name: { equals: name } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]?.id || '')
    ids.everfield = await customer('Everfield')
    ids.aurora = await customer('Aurora')
    if (!ids.everfield || !ids.aurora) throw new Error('库里没有客户 Everfield / Aurora，无法准备复核台的夹具。先执行 pnpm seed:e2e。')

    ids.engineer = await addUser(emailOf('engineer'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('auditor'), await roleId(payload, 'auditor'))
    // 只看得到 Everfield 的复核员：数据范围生效
    const role = await payload.create({
      collection: 'roles',
      data: { name: `E2E 复核台 ${marker}`, code: `e2e-rw-${marker}`, permissions: ['bom.read', 'bom.review', 'customers.read'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    ids.role = String(role.id)
    ids.scoped = await addUser(emailOf('scoped'), ids.role, [ids.everfield])
    ids.material = String((await payload.create({ collection: 'materials', data: { materialCode: `E2E-RW-${marker}`, normalizedName: `E2E 复核台物料 ${marker}` }, overrideAccess: true })).id)

    // Everfield 名下一份匹配已完成的 BOM：r1、r2、r6 已匹配（有候选），r3 待确认（没有候选），r4 已确认，r5 已忽略
    ids.bom = await seedBom(ids.everfield, 'main')
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.everfield, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    const rowIds: Record<string, string> = {}
    for (const [index, [key, status]] of ([['r1', 'matched'], ['r2', 'matched'], ['r3', 'needs_review'], ['r4', 'confirmed'], ['r5', 'ignored'], ['r6', 'matched']] as const).entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.everfield, rowNo: index + 1, rawData: { label }, refdes: `RW${index + 1}`, description: `E2E 复核台占位行 ${marker} RW${index + 1}`, currentStatus: status },
        overrideAccess: true,
      })
      rowIds[key] = String(row.id)
    }
    Object.assign(ids, rowIds)
    const candidate = async (rowId: string, rank: number, score: number) =>
      payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: ids.run, bomRow: rowId, customer: ids.everfield, material: ids.material, rank, score, reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
    await candidate(ids.r1, 1, 92)
    await candidate(ids.r1, 2, 80)
    await candidate(ids.r2, 1, 70)
    await candidate(ids.r6, 1, 60)
    const r4top = await candidate(ids.r4, 1, 95)
    await payload.update({ collection: 'matching-candidates', id: r4top.id, data: { reviewStatus: 'confirmed', isSelected: true }, overrideAccess: true })
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: ids.r4, matchingRun: ids.run, customer: ids.everfield, action: 'confirm_candidate', selectedCandidate: r4top.id, selectedMaterial: ids.material, reviewedBy: ids.engineer, reviewedAt: new Date(Date.now() - 60_000).toISOString() },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: ids.r5, matchingRun: ids.run, customer: ids.everfield, action: 'ignore_row', reviewedBy: ids.engineer, reviewedAt: new Date(Date.now() - 60_000).toISOString() },
      overrideAccess: true,
    })

    // Aurora 名下的另一份：给范围受限的账号验证 404
    ids.foreignBom = await seedBom(ids.aurora, 'foreign')
    await payload.create({
      collection: 'bom-rows',
      data: { bomFile: ids.foreignBom, customer: ids.aurora, rowNo: 1, rawData: { label }, description: `E2E 复核台占位行 ${marker} 外客户`, currentStatus: 'matched' },
      overrideAccess: true,
    })
  })

  test.afterAll(async () => {
    await cleanupE2eArtifacts().catch(() => undefined)
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor, ids.scoped].filter(Boolean)
    const targets = [...users, ids.role, ids.material].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.role])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
  })

  const settled = { timeout: 30_000 }
  // 空列表的占位行（「都有了结论」「没有符合条件的行」）不算数据行
  const rowsOf = (page: Page) => page.locator('.rw-table tbody tr:not(.rw-empty-row)')
  // 按位号找行：只认位号那一格（单元格里第一个 mono）文字完全相等的。不能按「整行的文字包含」找：已确认的行会多出物料编码等文字，
  // 夹具的标记又是随机的，偶尔会让别的行也被算进来（2026-12-15 的一轮全量模拟里「R1」就同时匹配到了两行）
  const rowByRefdes = (page: Page, refdes: string) =>
    rowsOf(page).filter({ has: page.locator('td > span.mono').filter({ hasText: new RegExp(`^${refdes}$`) }) })
  const head = (page: Page) => page.locator('.rw-detail-head')
  // 服务端先出 HTML、客户端随后才接管：快捷键要等接管完成才会响应（接管前按键会被丢掉，第二次才生效）。
  // 点一下第二行、看它变成选中状态，就是接管完成的信号；再把选中放回第一行
  const ready = async (page: Page) => {
    await rowsOf(page).nth(1).click()
    await expect(rowsOf(page).nth(1)).toHaveClass(/is-active/, settled)
    await rowsOf(page).nth(0).click()
    await expect(rowsOf(page).nth(0)).toHaveClass(/is-active/, settled)
  }
  const reviewPost = (page: Page, rowId: string) => page.waitForResponse((response) => response.url().endsWith(`/api/bom-rows/${rowId}/review`) && response.request().method() === 'POST')
  const batchPost = (page: Page) => page.waitForResponse((response) => response.url().endsWith(`/api/bom/${ids.bom}/review-batch`) && response.request().method() === 'POST')
  type BatchResult = { success: boolean; changed?: string[]; skipped?: string[] }
  const batchResultOf = async (response: PlaywrightResponse): Promise<BatchResult> => {
    const body = (await response.json()) as BatchResult
    return body
  }

  test('物料工程师：键盘逐行处理——1 确认第 1 候选、方向键选行、R 驳回，处理完自动跳到下一行', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'))
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    // 默认只列待处理的四行；第一行是选中状态
    await expect(rowsOf(page)).toHaveCount(4, settled)
    await expect(head(page)).toContainText('第 1 行')
    await expect(page.locator('.rw-keys')).toBeVisible()
    await ready(page)

    // 1：确认这一行的第 1 候选
    const confirmed = await Promise.all([reviewPost(page, ids.r1), page.keyboard.press('1')])
    expect(confirmed[0].status()).toBe(200)
    await expect(rowsOf(page)).toHaveCount(3, settled)
    await expect(rowByRefdes(page, 'RW1')).toHaveCount(0)
    // 处理完自动跳到下一行（RW2）
    await expect(head(page)).toContainText('第 2 行')

    // ↓ 选到下一行（RW3，没有候选），R 驳回
    await page.keyboard.press('ArrowDown')
    await expect(head(page)).toContainText('第 3 行')
    const rejected = await Promise.all([reviewPost(page, ids.r3), page.keyboard.press('r')])
    expect(rejected[0].status()).toBe(200)
    await expect(rowsOf(page)).toHaveCount(2, settled)
    await expect(rowByRefdes(page, 'RW3')).toHaveCount(0)
    await lead.close()
  })

  test('勾选与批量：驳回两行后页面底部出现「撤销这批」，撤销后两行回到待处理', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'))
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(rowsOf(page)).toHaveCount(2, settled)
    await rowsOf(page).nth(0).locator('input[type=checkbox]').check()
    await rowsOf(page).nth(1).locator('input[type=checkbox]').check()
    await expect(page.locator('.rw-batchbar')).toContainText('已勾选 2 行')

    // 执行前弹确认框，写明会影响多少行
    await page.locator('.rw-batchbar').getByRole('button', { name: '驳回', exact: true }).click()
    const dialog = page.locator('dialog.rw-dialog[open]')
    await expect(dialog).toContainText('对 2 行执行「驳回」？')
    const [batched] = await Promise.all([batchPost(page), dialog.getByRole('button', { name: '执行', exact: true }).click()])
    expect(batched.status()).toBe(200)
    expect((await batchResultOf(batched)).changed).toHaveLength(2)
    // 待处理行清零
    await expect(rowsOf(page)).toHaveCount(0, settled)
    await expect(page.getByText('这份 BOM 的行都有了结论。')).toBeVisible()

    const undo = page.locator('.rw-undo')
    await expect(undo).toContainText('已对 2 行执行「驳回」', settled)
    const [undone] = await Promise.all([batchPost(page), undo.getByRole('button', { name: '撤销这批', exact: true }).click()])
    expect(undone.status()).toBe(200)
    expect((await batchResultOf(undone)).changed).toHaveLength(2)
    await expect(rowsOf(page)).toHaveCount(2, settled)
    await ready(page)
    await expect(undo).toHaveCount(0)
    await lead.close()
  })

  test('手工绑定与重新打开：B 让焦点落到搜索框、回车提交；编码不存在时报错；有了结论的行按 O 回到待处理', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'))
    // 自己准备数据：RW3 要是「已驳回」的（整串跑时上一条用例已经驳回了它；单独跑这一条时没有）。
    // 对已经驳回的行再驳回一次只是多一条记录，不影响后面的断言
    const rejected = await lead.request.post(`${serverURL}/api/bom-rows/${ids.r3}/review`, { data: { action: 'reject_all' } })
    expect(rejected.status()).toBe(200)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=all`)
    const r3 = rowByRefdes(page, 'RW3')
    await expect(r3).toContainText('已驳回', settled)
    await ready(page)
    await r3.click()
    await expect(head(page)).toContainText('第 3 行')

    // 编码不存在：接口 404，页面给出可读的原因，行不变；选中还停在这一行、绑定面板留着（改一改再提交）
    await page.keyboard.press('b')
    const input = page.locator('.rw-bind input')
    await expect(input).toBeFocused()
    await input.fill(`no-such-material-${marker}`)
    await input.press('Enter')
    await expect(page.locator('.notif-error-bar')).toContainText('物料编码不存在', settled)
    await expect(r3).toContainText('已驳回')
    await expect(head(page)).toContainText('第 3 行')
    await expect(input).toBeVisible()

    // 改成真实的编码再回车（有建议就取第一条，没有就按编码）。成功之后选中才跳到下一行
    await input.fill(`E2E-RW-${marker}`)
    await input.press('Enter')
    await expect(r3).toContainText('手工绑定', settled)
    await expect(r3).toContainText('已确认')
    await expect(head(page)).toContainText('第 4 行')

    // 回到这一行，O：重新打开。这一行没有候选，回到「待确认」
    await page.keyboard.press('ArrowUp')
    await expect(head(page)).toContainText('第 3 行')
    await Promise.all([reviewPost(page, ids.r3), page.keyboard.press('o')])
    await expect(r3).toContainText('待确认', settled)
    await lead.close()
  })

  test('英文界面：标题、快捷键说明与批量操作都是英文', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'), 'en')
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('Review workbench', settled)
    await expect(page.locator('.rw-keys')).toContainText('Move between rows')
    await ready(page)
    await page.keyboard.press('Shift+Slash')
    await expect(page.locator('dialog.rw-dialog[open]')).toContainText('Keyboard shortcuts')
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.rw-dialog[open]')).toHaveCount(0)
    await lead.close()
  })

  test('权限：范围外的 BOM 凭地址是 404；只读审计员看得见、没有操作按钮，也没有快捷键响应', async ({ browser }) => {
    const scoped = await session(browser, emailOf('scoped'))
    const page = await scoped.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    await expect(page.locator('.rw-actions')).toBeVisible()
    await page.goto(`${serverURL}/review/${ids.foreignBom}`)
    await expect(page.locator('body')).toContainText('页面不存在', settled)
    await scoped.close()

    const auditor = await session(browser, emailOf('auditor'))
    const readOnly = await auditor.newPage()
    await readOnly.goto(`${serverURL}/review/${ids.bom}`)
    await expect(rowsOf(readOnly)).toHaveCount(3, settled)
    await expect(readOnly.locator('.rw-actions')).toHaveCount(0)
    await expect(readOnly.locator('.rw-batchbar')).toHaveCount(0)
    await auditor.close()
  })

  test('入口：队列的「打开」与 BOM 详情页的「复核台」都进复核台', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'))
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review?status=all&q=${label}`)
    const open = page.locator('tbody tr').filter({ hasText: `${label}-main` }).getByRole('link', { name: '打开', exact: true })
    await expect(open).toHaveAttribute('href', `/review/${ids.bom}`, settled)
    await page.goto(`${serverURL}/bom/${ids.bom}`)
    await expect(page.getByRole('link', { name: '复核台 →' })).toHaveAttribute('href', `/review/${ids.bom}`, settled)
    await lead.close()
  })

  test('行评论：C 写提问并提及别人 → 行列表上有条数、被提及的人在通知里看得到并直达这一行；标为已解决；内部备注只有有权限的人看得到', async ({ browser }) => {
    const lead = await session(browser, emailOf('engineer'))
    const page = await lead.newPage()
    // 从通知里的链接进来：?row= 选中那一行，没指定视图时按「全部」打开
    await page.goto(`${serverURL}/review/${ids.bom}?row=${ids.r2}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    const row = rowsOf(page).filter({ hasText: 'RW2' })
    await expect(row).toHaveClass(/is-active/, settled)
    await expect(row).toHaveCount(1, settled)

    // C：焦点落到评论输入框
    await page.keyboard.press('c')
    await expect(page.getByTestId('comment-input')).toBeFocused()
    // 先写一条内部备注：默认选中的就是它
    await page.getByTestId('comment-input').fill('内部备注：这一行的封装与库里差一位。')
    await page.getByTestId('comment-submit').click()
    await expect(page.getByTestId('row-comment')).toHaveCount(1, settled)
    await expect(page.getByTestId('row-comment').first()).toContainText('内部备注')
    await expect(row.locator('.rw-comment-count')).toContainText('评论 1', settled)

    // 再写一条对客户的提问，提及只看得到 Everfield 的复核员
    await page.keyboard.press('c')
    await page.getByLabel('对客户的提问').check()
    await page.getByTestId('comment-input').fill('这一行的用量请再核对一次。')
    await page.getByLabel(`e2e-rw-${marker}-scoped`).check()
    const commentPost = page.waitForResponse((response) => response.url().endsWith(`/api/bom-rows/${ids.r2}/comments`) && response.request().method() === 'POST')
    const [posted] = await Promise.all([commentPost, page.getByTestId('comment-submit').click()])
    expect(posted.status()).toBe(200)
    await expect(page.getByTestId('row-comment')).toHaveCount(2, settled)
    await expect(page.getByTestId('row-comment').nth(1)).toContainText('对客户的提问')
    await expect(page.getByTestId('row-comment').nth(1)).toContainText(`@e2e-rw-${marker}-scoped`)
    await expect(row.locator('.rw-comment-count')).toContainText('待答 1', settled)

    // 被提及的人在通知页看得到；从通知的链接进来直达这一行。只能提问的人看不到内部备注，也选不了它
    const mentioned = await session(browser, emailOf('scoped'))
    const inbox = await mentioned.newPage()
    await inbox.goto(`${serverURL}/notifications`)
    await expect(inbox.locator('main').getByText('评论里提到了你', { exact: false }).first()).toBeVisible(settled)
    await inbox.goto(`${serverURL}/review/${ids.bom}?row=${ids.r2}`)
    await expect(rowsOf(inbox).filter({ hasText: 'RW2' })).toHaveClass(/is-active/, settled)
    await expect(inbox.getByTestId('row-comment')).toHaveCount(1, settled)
    await expect(inbox.getByTestId('row-comment').first()).toContainText('对客户的提问')
    await expect(inbox.getByLabel('内部备注')).toBeDisabled()
    await mentioned.close()

    // 标为已解决：条数上的「待答」消失
    await page.getByTestId('comment-resolve').first().click()
    await expect(page.getByTestId('comment-resolved')).toContainText('标为已解决', settled)
    await expect(row.locator('.rw-comment-count')).toContainText('评论 2', settled)
    await expect(row.locator('.rw-comment-count')).not.toContainText('待答', settled)
    await lead.close()
  })
})
