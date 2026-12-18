import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject } from '@/lib/storage/objectStorage'
import { seedComparePair } from '../helpers/seedComparePair'
import { login } from '../helpers/login'
import { roleId } from '../helpers/roles'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 蓝图阶段 5 第二轮（N5-02 换版对比与结论沿用）：对比页识别五类差异，一键沿用把旧版未变化行的人工结论写进新版。
// 清单第 187 节：按物料的视图把行归到物料上（用量、位号、换料），导出 Excel 走队列、页面轮询后下载；任务状态只有发起人自己能查
test.describe('BOM version compare & carry-over', () => {
  let page: Page
  let cleanup: (() => Promise<void>) | null = null
  let baseBomId = ''
  let targetBomId = ''
  const marker = `e2e-cmp-${Date.now().toString(36)}`
  // 另一个能登录的账号：拿着别人的任务号也查不到
  const otherUser = { id: '', email: `e2e-cmp-other-${Date.now().toString(36)}@autobom.local` }
  // 清单第 192 节：旧版 R1 引用着一份子 BOM，沿用结论时引用要一起带到新版的同一行
  const sub = { bomId: '', storedId: '' }

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const seeded = await seedComparePair(marker, String(reviewer.docs[0].id))
    cleanup = seeded.cleanup
    baseBomId = seeded.seed.baseBomId
    targetBomId = seeded.seed.targetBomId
    const other = await payload.create({
      collection: 'users',
      data: { email: otherUser.email, password: testUser.password, role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    otherUser.id = String(other.id)

    const subStored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-sub.xlsx`, originalFilename: `${marker}-sub.xlsx`, size: 128, sha256: `${marker}-sub`, storageKey: `int/${marker}-sub.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    sub.storedId = String(subStored.id)
    const subBom = await payload.create({
      collection: 'bom-files',
      data: { file: subStored.id, customer: seeded.seed.customerId, versionLabel: `${marker}-sub.xlsx`, hash: `${marker}-sub`, parseStatus: 'completed', rowCount: 0 },
      overrideAccess: true,
    })
    sub.bomId = String(subBom.id)
    const baseR1 = await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: baseBomId } }, { refdes: { equals: 'R1' } }] }, limit: 1, depth: 0, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: baseR1.docs[0].id, data: { subBom: subBom.id }, overrideAccess: true })

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    // 子 BOM 挂在夹具的客户下，要在夹具的收尾之前删掉（只按记下来的 ID）
    const pool = getDbPool()
    if (sub.bomId) {
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [[sub.bomId]])
      await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [sub.bomId])
    }
    if (sub.storedId) await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [sub.storedId])
    await cleanup?.()
    await cleanupTestUser()
    if (otherUser.id) {
      // 用例自己建的账号只按 ID 删；删不掉（守卫拦下）就停用，不让一个口令写在仓库里的账号留着启用
      const payload = await getPayload({ config })
      try {
        await payload.delete({ collection: 'users', id: otherUser.id, overrideAccess: true })
      } catch {
        await payload.update({ collection: 'users', id: otherUser.id, data: { status: 'disabled' }, overrideAccess: true }).catch(() => undefined)
      }
    }
  })

  test('the compare page shows diff KPIs and rows for two revisions', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await expect(page.locator('h1').first()).toContainText('BOM version compare')
    // 未变化 1、位号移动 0、变更 1、新增 1、删除 1、可沿用 1
    const cards = page.locator('.metric-grid .card')
    await expect(cards).toHaveCount(6)
    await expect(cards.nth(0).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(2).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(3).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(4).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(5).locator('.metric-value')).toHaveText('1')
    // 两版的行都没有写层：不出「贴装层」那一条（v2.22.0 在没有层的 BOM 上也出过，v2.22.1 修掉）
    await expect(page.getByTestId('cmp-layer-bar')).toHaveCount(0)
    // 默认只看差异：变更 1 行 + 新增 1 行 + 删除 1 行
    const table = page.getByTestId('cmp-table')
    await expect(table.locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="removed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="unchanged"]')).toHaveCount(0)
    // 勾掉「仅看差异」后未变化行出现，并带可沿用标记
      await page.getByTestId('cmp-only-diff').uncheck()
      await expect(table.locator('tbody tr[data-kind="unchanged"]')).toHaveCount(1)
      // 数量是 1：英文用单数（1 row），不再是「1 rows」
      await expect(page.getByTestId('cmp-carry')).toContainText('(1 row)')
      await expect(page.getByTestId('cmp-carry')).not.toContainText('(1 rows)')
    })

  test('carry-over writes the baseline decision onto the unchanged target row', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    const carry = page.getByTestId('cmp-carry')
    await expect(carry).toContainText('(1 row)')
    page.once('dialog', (dialog) => dialog.accept())
    await carry.click()
    await expect(page.getByRole('status')).toContainText('Carried over — decisions: 1')
    // 清单第 192 节：R1 引用的子 BOM 一起带到新版，页面上提一句
    await expect(page.getByTestId('cmp-carry-refs')).toContainText('Sub-BOM references carried over as well: 1.')
    // 沿用后可沿用数归零、按钮置灰
    await expect(carry).toBeDisabled()

    // 数据库里：新版 R1 已有人工结论、状态已确认，引用的是同一份子 BOM
    const payload = await getPayload({ config })
    const rows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: targetBomId } }, limit: 10, depth: 0, overrideAccess: true })
    const r1 = rows.docs.find((row) => row.refdes === 'R1')
    expect(r1?.currentStatus).toBe('confirmed')
    const r1Sub = r1?.subBom as { id: string } | string | null | undefined
    expect(r1Sub && typeof r1Sub === 'object' ? String(r1Sub.id) : String(r1Sub ?? '')).toBe(sub.bomId)
    const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: String(r1?.id) } }, limit: 5, depth: 0, overrideAccess: true })
    expect(reviews.totalDocs).toBe(1)
    expect(reviews.docs[0].action).toBe('confirm_candidate')
    // 变更行（R2）与新增行（L1）没有被沿用
    const r2 = rows.docs.find((row) => row.refdes === 'R2')
    expect(r2?.currentStatus).toBe('matched')
  })

  // 清单第 188 节：并排视图是默认的——左旧右新，换了值的格子左侧偏红、右侧偏绿；新增行只有右侧、删除行只有左侧；
  // 未变化的行可以单独沿用旧版的结论。表上的测试标记与逐行视图相同（cmp-table、行上的 data-kind），原有的断言照旧成立
  test('the split view shows old and new side by side with changed cells highlighted', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await expect(page.getByTestId('cmp-view-split')).toHaveAttribute('aria-selected', 'true')
    const table = page.getByTestId('cmp-table')
    const changed = table.locator('tbody tr[data-kind="changed"]')
    await expect(changed).toHaveCount(1)
    // 换了料的那一格：左边是旧料号、右边是新料号
    await expect(changed.locator('td[data-col="manufacturerPN"]').nth(0)).toHaveText(`${marker}-PN-A`)
    await expect(changed.locator('td[data-col="manufacturerPN"]').nth(1)).toHaveText(`${marker}-PN-B`)
    // 底色：换了值的格子与同一行里没换的格子不同，左右两侧也各不相同（样式表的类名在构建后带散列，所以比的是算出来的颜色）
    const colors = await changed.evaluate((element) => {
      const cell = (name: string, index: number) => getComputedStyle(element.querySelectorAll(`td[data-col="${name}"]`)[index]).backgroundColor
      return { plain: cell('refdes', 0), left: cell('manufacturerPN', 0), right: cell('manufacturerPN', 1) }
    })
    expect(colors.left).not.toBe(colors.plain)
    expect(colors.right).not.toBe(colors.plain)
    expect(colors.left).not.toBe(colors.right)
    // 新增行只有右侧、删除行只有左侧
    const added = table.locator('tbody tr[data-kind="added"]')
    await expect(added.locator('td[data-col="refdes"]').nth(0)).toHaveText('')
    await expect(added.locator('td[data-col="refdes"]').nth(1)).toHaveText('L1')
    const removed = table.locator('tbody tr[data-kind="removed"]')
    await expect(removed.locator('td[data-col="refdes"]').nth(0)).toHaveText('R3')
    await expect(removed.locator('td[data-col="refdes"]').nth(1)).toHaveText('')

    // 勾掉「仅看差异」：未变化的行出现。这一对里唯一可沿用的行，上一条用例已经沿用过（新版 R1 已有结论），所以这一行没有「沿用此行」
    await page.getByTestId('cmp-only-diff').uncheck()
    const unchanged = table.locator('tbody tr[data-kind="unchanged"]')
    await expect(unchanged).toHaveCount(1)
    await expect(unchanged.getByRole('button', { name: 'Carry over this row' })).toHaveCount(0)

    // 切到逐行视图是原来那张表，再切回并排
    await page.getByTestId('cmp-view-rows').click()
    await expect(table.locator('tbody tr[data-testid^="cmp-row-"]')).toHaveCount(4)
    await expect(table.locator('tbody tr[data-testid^="cmp-table-row-"]')).toHaveCount(0)
    await page.getByTestId('cmp-view-split').click()
    await expect(table.locator('tbody tr[data-testid^="cmp-table-row-"]')).toHaveCount(4)

    // 逐行沿用：另造一对（旧版 R1 有人工结论、新版 R1 还没有），在并排视图里只沿用这一行
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const second = await seedComparePair(`${marker}-split`, String(reviewer.docs[0].id))
    try {
      await page.goto(`${base}/bom/compare?base=${second.seed.baseBomId}&target=${second.seed.targetBomId}`)
      await page.getByTestId('cmp-only-diff').uncheck()
      const carryable = page.getByTestId('cmp-table').locator('tbody tr[data-kind="unchanged"]')
      await expect(carryable).toHaveCount(1)
      await carryable.getByRole('button', { name: 'Carry over this row' }).click()
      await expect(page.getByRole('status')).toContainText('decisions: 1')
      // 沿用之后这一行有了结论，不再可沿用
      await expect(carryable.getByRole('button', { name: 'Carry over this row' })).toHaveCount(0)
    } finally {
      await second.cleanup()
    }
  })

  // 清单第 189 节：格子里面变了的那几个词单独标出来；「上一处 / 下一处」与键盘（↑↓ 选行、c 沿用此行、Enter 打开复核页），点一行也能选中。
  // 另造一对（旧版 R1 有人工结论、新版 R1 还没有），键盘沿用只动这一行
  test('the split view marks the changed words and walks through the differences with the keyboard', async () => {
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const third = await seedComparePair(`${marker}-keys`, String(reviewer.docs[0].id))
    try {
      await page.goto(`${base}/bom/compare?base=${third.seed.baseBomId}&target=${third.seed.targetBomId}`)
      const table = page.getByTestId('cmp-table')
      await expect(table.locator('tbody tr[data-kind]')).toHaveCount(3)
      // 换了料的那一格只差最后一个字母：两侧各标出那一个字母
      const changed = table.locator('tbody tr[data-kind="changed"]')
      await expect(changed.locator('td[data-col="manufacturerPN"]').nth(0).locator('mark.diff-seg-del')).toHaveText('A')
      await expect(changed.locator('td[data-col="manufacturerPN"]').nth(1).locator('mark.diff-seg-ins')).toHaveText('B')

      const pos = page.getByTestId('diff-nav-pos')
      await expect(pos).toHaveText('No row selected')
      await page.keyboard.press('ArrowDown')
      await expect(pos).toHaveText('1 / 3')
      // 到了头绕回最后一处
      await page.keyboard.press('ArrowUp')
      await expect(pos).toHaveText('3 / 3')
      await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-kind', 'removed')
      // 筛选变了之后当前行还是那一行（位置跟着表变）
      await page.getByTestId('cmp-only-diff').uncheck()
      await expect(table.locator('tbody tr[data-kind]')).toHaveCount(4)
      await expect(pos).toHaveText(/\d \/ 4/)
      await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-kind', 'removed')
      // 点未变化的那一行选中它，按 c 沿用此行
      const carryable = table.locator('tbody tr[data-kind="unchanged"]')
      await carryable.locator('td[data-col="refdes"]').first().click()
      await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-kind', 'unchanged')
      await page.keyboard.press('c')
      await expect(page.getByRole('status')).toContainText('decisions: 1')
      await expect(carryable.getByRole('button', { name: 'Carry over this row' })).toHaveCount(0)
      // Enter 打开当前行的复核页（换了料的那一行）
      await changed.locator('td[data-col="refdes"]').first().click()
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(new RegExp(`/review/${third.seed.targetBomId}\\?row=`))
    } finally {
      await third.cleanup()
    }
  })

  test('the by-material view groups rows per material with quantities, refdes and swaps', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await page.getByTestId('cmp-view-materials').click()
    // 物料种数 3 → 2、新增 1、删掉 2、用量增加 1、用量减少 0、位号变化 0、换料 1
    // （旧版：物料 A 一组、物料 B 一组、被驳回的 R3 按料号一组；新版：物料 A 接上 R1 与 L1、换了料号的 R2 按料号一组）
    const cards = page.locator('.metric-grid .card')
    await expect(cards).toHaveCount(7)
    await expect(cards.nth(0).locator('.metric-value')).toHaveText('3 → 2')
    await expect(cards.nth(1).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(2).locator('.metric-value')).toHaveText('2')
    await expect(cards.nth(3).locator('.metric-value')).toHaveText('1')
    await expect(cards.nth(4).locator('.metric-value')).toHaveText('0')
    await expect(cards.nth(5).locator('.metric-value')).toHaveText('0')
    await expect(cards.nth(6).locator('.metric-value')).toHaveText('1')
    // 默认只看差异：删掉 2 组、新增 1 组、用量增加 1 组，表格只有按物料视图里才有
    const table = page.getByTestId('cmp-mat-table')
    await expect(table).toBeVisible()
    await expect(page.getByTestId('cmp-table')).toHaveCount(0)
    await expect(table.locator('tbody tr[data-kind="removed"]')).toHaveCount(2)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="qty_increased"]')).toHaveCount(1)
    // 用量 1 → 2、增加 1，位号里带新增的 L1
    const increased = table.locator(`tbody tr[data-testid="cmp-mat-row-mat:${marker}-A"]`)
    await expect(increased.locator('td').nth(4)).toHaveText('1')
    await expect(increased.locator('td').nth(5)).toHaveText('2')
    await expect(increased.locator('td').nth(6)).toHaveText('+1')
    await expect(increased.locator('td').nth(7)).toContainText('+L1')
    // 换料：新增的那一组写着它替代了旧版的物料 B（位号 R2）
    const added = table.locator('tbody tr[data-kind="added"]')
    await expect(added).toContainText('R2')
    await expect(added).toContainText(`${marker}-B`)
    // 搜索原厂料号：只剩那一组；搜不到时给出空状态；清空后恢复
    await page.getByTestId('cmp-mat-search').fill(`${marker}-PN-B`)
    await expect(table.locator('tbody tr[data-kind]')).toHaveCount(1)
    await page.getByTestId('cmp-mat-search').fill('no-such-material-xyz')
    await expect(table).toContainText('No materials match these filters')
    await page.getByTestId('cmp-mat-search').fill('')
    await expect(table.locator('tbody tr[data-kind]')).toHaveCount(4)
    // 切回逐行视图
    await page.getByTestId('cmp-view-rows').click()
    await expect(page.getByTestId('cmp-table')).toBeVisible()
    await expect(table).toHaveCount(0)
  })

  test('export queues a job, the worker writes the workbook and the page downloads it', async () => {
    // 这一条不伪造：真入队、由跟着应用一起启动的 Worker 生成文件、页面轮询到完成后从下载接口取回
    test.setTimeout(180_000)
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    const queued = page.waitForResponse((response) => response.url().endsWith('/api/bom/compare/export') && response.request().method() === 'POST')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 150_000 }), page.getByTestId('cmp-export').click()])
    const jobId = String(((await (await queued).json()) as { exportJobId?: string }).exportJobId ?? '')
    expect(jobId.startsWith('export-bom-compare-')).toBe(true)
    // 下载地址是任务结果里的文件 ID；文件名跟着界面语言（英文）：BOM-compare-<旧版标签>-<新版标签>.xlsx，版本标签里的 .xlsx 去掉
    const storedFileId = /\/api\/stored-files\/([^/]+)\/download$/.exec(download.url())?.[1] ?? ''
    expect(storedFileId).not.toBe('')
    expect(download.suggestedFilename()).toMatch(/^BOM-compare-.+-old-.+-new\.xlsx$/)
    const saved = await download.path()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await readFile(saved ?? ''))
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Summary', 'By material', 'Row by row'])
    // 下载之后页面没有报错（Next 自带的 role="alert" 路由播报节点不算），按钮恢复可点
    await expect(page.locator('p[role="alert"]')).toHaveCount(0)
    await expect(page.getByTestId('cmp-export')).toBeEnabled()
    // 任务状态只有发起人自己能查：没登录 401；别的账号拿着任务号是 404；编号不是这一种前缀的也是 404；发起人自己是 200
    const statusUrl = `${base}/api/bom/compare/export?jobId=`
    const anonymous = await page.context().browser()!.newContext()
    expect((await anonymous.request.get(`${statusUrl}${jobId}`)).status()).toBe(401)
    await anonymous.close()
    const otherContext = await page.context().browser()!.newContext()
    const signedIn = await otherContext.request.post(`${base}/api/auth/login`, { data: { identifier: otherUser.email, password: testUser.password } })
    expect(signedIn.ok(), `另一个账号登录应成功，实际状态码 ${signedIn.status()}`).toBe(true)
    expect((await otherContext.request.get(`${statusUrl}${jobId}`, { headers: { Origin: base } })).status()).toBe(404)
    await otherContext.close()
    expect((await page.context().request.get(`${statusUrl}export-other-job`, { headers: { Origin: base } })).status()).toBe(404)
    expect((await page.context().request.get(`${statusUrl}${jobId}`, { headers: { Origin: base } })).status()).toBe(200)
    // 用例自己导出的文件：对象存储里的对象删掉（副本库跑完由脚本删掉）
    const payload = await getPayload({ config })
    const stored = await payload.findByID({ collection: 'stored-files', id: storedFileId, depth: 0, overrideAccess: true })
    await deleteObject(String(stored.bucket), String(stored.storageKey))
  })

  test('a refused export shows the reason and the button comes back', async () => {
    // 后登记的拦截先命中：这一次入队被拒
    await page.route('**/api/bom/compare/export*', (route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ message: 'no permission to export' }) }))
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    await page.getByTestId('cmp-export').click()
    await expect(page.locator('p[role="alert"]')).toContainText('no permission to export')
    await expect(page.getByTestId('cmp-export')).toBeEnabled()
  })

  test('anonymous compare API returns 401 and a scoped-out BOM is 404', async () => {
    const anonymous = await page.context().browser()!.newContext()
    const res = await anonymous.request.get(`${base}/api/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    expect(res.status()).toBe(401)
    const carry = await anonymous.request.post(`${base}/api/bom/${targetBomId}/carry-over`, { headers: { Origin: base }, data: { baseBomId: baseBomId } })
    expect(carry.status()).toBe(401)
    await anonymous.close()

    // 登录态下，不存在的 BOM 返回 404（带 cookie 的接口请求要带 Origin：应用校验请求来源）
    const missing = await page.context().request.get(`${base}/api/bom/compare?base=00000000-0000-4000-8000-000000000000&target=${targetBomId}`, {
      headers: { Origin: base },
    })
    expect(missing.status()).toBe(404)
  })

  test('every action button fits inside its own cell in the split view and the row list (English labels are the longest)', async () => {
    // 清单第 191 节的补丁：格子的宽度上限（280 像素、超出裁掉）原先也管着操作列，这一版多了「保留原始 / 确认更改」与撤销之后，
    // 排在最后的「Review row」被裁掉——英文界面里每一行都看不见。量的是每一个按钮都落在它自己那一格的范围里（表格比外面宽时横向滚动不算）
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    const table = page.getByTestId('cmp-table')
    await expect(table.locator('tbody tr[data-kind="changed"]').getByTestId(/^cs-keep-/)).toBeVisible()
    const measure = (cellSelector: string) =>
      table.evaluate((node, selector) => {
        const cells = [...node.querySelectorAll<HTMLElement>(selector)]
        const outside = cells.flatMap((cell) => {
          const bounds = cell.getBoundingClientRect()
          return [...cell.querySelectorAll<HTMLElement>('a.button, button')]
            .filter((item) => {
              const rect = item.getBoundingClientRect()
              return rect.width > 0 && (rect.right > bounds.right + 0.5 || rect.left < bounds.left - 0.5)
            })
            .map((item) => (item.textContent || '').trim())
        })
        return { cells: cells.length, outside }
      }, cellSelector)
    const split = await measure('tbody tr td.diff-actions')
    expect(split.cells).toBeGreaterThan(0)
    expect(split.outside, '并排视图：操作列里的按钮都落在自己那一格里').toEqual([])

    await page.getByTestId('cmp-view-rows').click()
    await expect(table.locator('tbody td.cmp-choice').first()).toBeVisible()
    const rows = await measure('tbody tr td.cmp-choice')
    expect(rows.cells).toBeGreaterThan(0)
    expect(rows.outside, '逐行视图：取舍的按钮都落在自己那一格里').toEqual([])
  })
})
