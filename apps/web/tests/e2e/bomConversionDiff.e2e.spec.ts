import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { login } from '../helpers/login'
import { seedConversionDiff } from '../helpers/seedConversionDiff'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 转换对比（清单第 188 节）：一份 BOM 的原始行与转换后的物料左右并排，换了料的格子高亮；
// 每一行由人定「采用」（确认候选）还是「保留原厂」（驳回全部候选），也能撤销与批量处理；筛选走地址栏。
// 结论走复核模块现有的接口，写完让服务端重新出数
test.describe('BOM conversion diff', () => {
  let page: Page
  let cleanup: (() => Promise<void>) | null = null
  let bomId = ''
  let customerId = ''
  let rows: Record<string, string> = {}
  // 夹具里物料编码的前缀：最后一条用例给 R2 再加一只候选（物料 A）时要按它找物料
  const marker = `e2e-cvd-${Date.now().toString(36)}`

  const row = (refdes: string) => page.getByTestId(`cvd-table-row-${rows[refdes]}`)
  const stateOf = (refdes: string) => row(refdes).locator('.status').first()

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const seeded = await seedConversionDiff(marker, String(reviewer.docs[0].id))
    cleanup = seeded.cleanup
    bomId = seeded.seed.bomId
    customerId = seeded.seed.customerId
    rows = seeded.seed.rows
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    await cleanup?.()
    await cleanupTestUser()
  })

  test('the page lists each row with its state, only rows whose part changed by default', async () => {
    await page.goto(`${base}/bom/${bomId}/diff`)
    await expect(page.locator('h1').first()).toContainText('Conversion diff')
    // 待定 2、未匹配 1、已替代 1、保留原厂 1、已忽略 1；等待匹配 0
    await expect(page.getByTestId('cvd-filter-pending')).toHaveText(/Pending\s*2/)
    await expect(page.getByTestId('cvd-filter-unmatched')).toHaveText(/No match\s*1/)
    await expect(page.getByTestId('cvd-filter-substituted')).toHaveText(/Substituted\s*1/)
    await expect(page.getByTestId('cvd-filter-kept')).toHaveText(/Original kept\s*1/)
    await expect(page.getByTestId('cvd-filter-ignored')).toHaveText(/Ignored\s*1/)
    await expect(page.getByTestId('cvd-filter-waiting')).toHaveText(/Awaiting match\s*0/)
    await expect(page.getByTestId('cvd-filter-all')).toHaveText(/All\s*6/)

    // 默认只看换了料的行：R1 的建议物料就是原始的那只料，不列
    await expect(page.getByTestId('cvd-only-diff')).toBeChecked()
    await expect(page.getByTestId('cvd-table').locator('tbody tr')).toHaveCount(5)
    await expect(row('R1')).toHaveCount(0)
    await expect(stateOf('R2')).toHaveText('Pending')
    await expect(stateOf('R3')).toHaveText('No match')
    await expect(stateOf('R4')).toHaveText('Substituted')
    await expect(stateOf('R5')).toHaveText('Original kept')
    await expect(stateOf('R6')).toHaveText('Ignored')

    // 左边是客户文件里的原始料号，右边是建议采用的物料：换成了另一只料，那一格与没换的格子底色不同
    const pending = row('R2')
    await expect(pending.locator('td[data-col="manufacturerPN"]').nth(0)).toContainText('-PN-A')
    await expect(pending.locator('td[data-col="manufacturerPN"]').nth(1)).toContainText('-PN-B')
    const colors = await pending.evaluate((element) => {
      const cell = (name: string, index: number) => {
        const node = element.querySelectorAll(`td[data-col="${name}"]`)[index] as HTMLElement
        return getComputedStyle(node).backgroundColor
      }
      return { plain: cell('refdes', 0), changed: cell('manufacturerPN', 1) }
    })
    expect(colors.changed).not.toBe(colors.plain)
    // 驳回了全部候选的行：右边不再显示被驳回的候选
    await expect(row('R5').locator('td[data-col="materialCode"]')).toHaveText('—')
    // 钉在右缘的操作列每一行都不透明：隔行底色是半透明的，样式压不过它时偶数行会透出底下横向滚过去的格子
    const pinned = await page
      .getByTestId('cvd-table')
      .locator('tbody tr')
      .evaluateAll((trs) =>
        trs.map((tr) => {
          const cell = tr.querySelector('td.diff-actions') as HTMLElement | null
          return cell ? getComputedStyle(cell).backgroundColor : 'missing'
        }),
      )
    expect(pinned).toHaveLength(5)
    expect(new Set(pinned).size).toBe(1)
    expect(pinned[0]).toMatch(/^rgb\(/)

    // 详情页上有入口
    await page.goto(`${base}/bom/${bomId}`)
    await expect(page.getByTestId('bom-diff-link')).toHaveAttribute('href', `/bom/${bomId}/diff`)
  })

  test('accept substitutes the proposed material, keep original rejects every candidate, and both can be undone', async () => {
    await page.goto(`${base}/bom/${bomId}/diff`)
    // 采用：确认建议的那只候选
    await row('R2').getByTestId(`cvd-accept-${rows.R2}`).click()
    await expect(stateOf('R2')).toHaveText('Substituted')
    await expect(row('R2').locator('td[data-col="materialCode"]')).toContainText('-B')
    // 保留原厂：驳回全部候选
    await row('R3').getByTestId(`cvd-keep-${rows.R3}`).click()
    await expect(stateOf('R3')).toHaveText('Original kept')

    // 数据库里：R2 已有人工结论、状态已确认；R3 已驳回
    const payload = await getPayload({ config })
    const r2 = await payload.findByID({ collection: 'bom-rows', id: rows.R2, depth: 0, overrideAccess: true })
    expect(r2.currentStatus).toBe('confirmed')
    const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: rows.R2 } }, limit: 5, depth: 0, overrideAccess: true })
    expect(reviews.docs[0].action).toBe('confirm_candidate')
    const r3 = await payload.findByID({ collection: 'bom-rows', id: rows.R3, depth: 0, overrideAccess: true })
    expect(r3.currentStatus).toBe('rejected')

    // 撤销：追加「重新打开」，这一行回到待定
    await row('R2').getByTestId(`cvd-undo-${rows.R2}`).click()
    await expect(stateOf('R2')).toHaveText('Pending')
    await expect(row('R2').getByTestId(`cvd-accept-${rows.R2}`)).toBeVisible()
  })

  test('filters go through the address bar and an out-of-scope visitor gets a 404', async () => {
    await page.goto(`${base}/bom/${bomId}/diff`)
    // 上一条用例之后：R3 保留原厂、R5 保留原厂
    await page.getByTestId('cvd-filter-kept').click()
    await expect(page).toHaveURL(/state=kept/)
    await expect(page.getByTestId('cvd-table').locator('tbody tr')).toHaveCount(2)
    await expect(stateOf('R3')).toHaveText('Original kept')
    // 回到全部，再关掉「只看换了料的行」：六行都在
    await page.getByTestId('cvd-filter-all').click()
    // 这个勾选框走地址栏（服务端重新出数之后才回来）：点一下，再等地址栏变
    await page.getByTestId('cvd-only-diff').click()
    await expect(page).toHaveURL(/diff=0/)
    await expect(page.getByTestId('cvd-table').locator('tbody tr')).toHaveCount(6)
    await expect(row('R1')).toBeVisible()
    // 搜索
    await page.getByTestId('cvd-search').fill('R4')
    await page.getByTestId('cvd-search').press('Enter')
    await expect(page).toHaveURL(/q=R4/)
    await expect(page.getByTestId('cvd-table').locator('tbody tr')).toHaveCount(1)
    await expect(stateOf('R4')).toHaveText('Substituted')
    // 没有匹配的 BOM：404
    const missing = await page.goto(`${base}/bom/00000000-0000-4000-8000-000000000000/diff`)
    expect(missing?.status()).toBe(404)
  })

  test('ticked rows are handled in bulk and the batch can be undone', async () => {
    await page.goto(`${base}/bom/${bomId}/diff`)
    const batch = page.getByTestId('cvd-batch-keep')
    await expect(batch).toBeDisabled()
    // R1 的建议物料就是原始的那只料，默认不列：先关掉「只看换了料的行」，六行都在
    await page.getByTestId('cvd-only-diff').click()
    await expect(page.getByTestId('cvd-table').locator('tbody tr')).toHaveCount(6)
    // 勾选两行待定的（R1、R2）：批量保留原厂
    await row('R1').locator('input[type="checkbox"]').check()
    await row('R2').locator('input[type="checkbox"]').check()
    await expect(page.getByTestId('cvd-batch-keep')).toContainText('(2 rows)')
    await page.getByTestId('cvd-batch-keep').click()
    await expect(page.getByTestId('cvd-batch-dialog')).toBeVisible()
    await expect(page.getByTestId('cvd-batch-dialog')).toContainText('2 rows?')
    await page.getByTestId('cvd-batch-run').click()
    await expect(stateOf('R1')).toHaveText('Original kept')
    await expect(stateOf('R2')).toHaveText('Original kept')
    await expect(page.getByTestId('cvd-undo-bar')).toContainText('was applied to 2 rows')

    // 撤销这一批：两行回到待定
    await page.getByTestId('cvd-undo-batch').click()
    await expect(stateOf('R1')).toHaveText('Pending')
    await expect(stateOf('R2')).toHaveText('Pending')
    await expect(page.getByTestId('cvd-undo-bar')).toHaveCount(0)
  })

  // 清单第 189 节：格子里面变了的那几个词单独标出来；当前行（「上一处 / 下一处」、键盘、点一行）在窗口底下带一块候选面板，
  // 数字键确认第几只、r / i / o 与复核台是同一套键、空格勾选，定完走到下一行还没定的。候选是夹具的（按所属的运行一起清掉），没有新建物料
  test('the current row has a candidate panel and the keyboard decides without the mouse', async () => {
    // 给 R2 再加一只候选（物料 A、名次 2）：数字 2 确认的就是它，与建议采用的第一只（物料 B）分得开
    const payload = await getPayload({ config })
    const run = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomId } }, limit: 1, depth: 0, overrideAccess: true })
    const materialA = await payload.find({ collection: 'materials', where: { materialCode: { equals: `${marker}-A` } }, limit: 1, depth: 0, overrideAccess: true })
    await payload.create({
      collection: 'matching-candidates',
      data: { bomRow: rows.R2, matchingRun: run.docs[0].id, customer: customerId, material: materialA.docs[0].id, rank: 2, score: 80, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
      overrideAccess: true,
    })

    await page.goto(`${base}/bom/${bomId}/diff`)
    await page.getByTestId('cvd-only-diff').click()
    await expect(page).toHaveURL(/diff=0/)
    const table = page.getByTestId('cvd-table')
    await expect(table.locator('tbody tr')).toHaveCount(6)
    // 原始料号与建议采用的料号只差最后一个字母：两侧各标出那一个字母；保留原厂的行不标
    await expect(row('R2').locator('td[data-col="manufacturerPN"]').nth(0).locator('mark.diff-seg-del')).toHaveText('A')
    await expect(row('R2').locator('td[data-col="manufacturerPN"]').nth(1).locator('mark.diff-seg-ins')).toHaveText('B')
    await expect(row('R5').locator('mark')).toHaveCount(0)

    const pos = page.getByTestId('diff-nav-pos')
    const panel = page.getByTestId('cvd-current')
    await expect(pos).toHaveText('No row selected')
    await expect(panel).toHaveCount(0)
    // ↓ 选中第一行：面板列的是这一行的候选（一只，英文用单数）
    await page.keyboard.press('ArrowDown')
    await expect(pos).toHaveText('1 / 6')
    await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-testid', `cvd-table-row-${rows.R1}`)
    await expect(panel).toContainText('R1')
    await expect(panel).toContainText('1 candidate')
    await expect(panel).not.toContainText('1 candidates')
    // ↓ 第二行有两只候选，面板上各有一个带数字的「确认」
    await page.keyboard.press('ArrowDown')
    await expect(pos).toHaveText('2 / 6')
    await expect(panel).toContainText('2 candidates')
    await expect(panel.getByTestId(`cvd-candidate-${rows.R2}-1`)).toBeEnabled()
    await expect(panel.getByTestId(`cvd-candidate-${rows.R2}-2`)).toBeEnabled()
    // 数字 2 确认第二只：转换后的物料是那一只（物料 A，正好就是原始料号对应的料），不是建议的第一只（物料 B）。
    // 确认的就是原来的料，这一行按口径记成保留原厂
    await page.keyboard.press('2')
    await expect(stateOf('R2')).toHaveText('Original kept')
    await expect(row('R2').locator('td[data-col="materialCode"]')).toContainText('-A')
    await expect(row('R2').locator('td[data-col="materialCode"]')).not.toContainText('-B')
    // 定完走到下一行还没定的：后面几行都有了结论，绕回第一行
    await expect(pos).toHaveText('1 / 6')
    await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-testid', `cvd-table-row-${rows.R1}`)
    // r 保留原厂，o 撤销
    await page.keyboard.press('r')
    await expect(stateOf('R1')).toHaveText('Original kept')
    await page.keyboard.press('o')
    await expect(stateOf('R1')).toHaveText('Pending')
    // 空格勾选当前行、再按一下取消。先点一下这一行：焦点还在上面点过的「只看换了料的行」勾选框上时，空格是去勾它（交给浏览器）
    await row('R1').locator('td[data-col="refdes"]').first().click()
    await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-testid', `cvd-table-row-${rows.R1}`)
    await page.keyboard.press(' ')
    await expect(row('R1').locator('input[type="checkbox"]')).toBeChecked()
    await expect(page.getByTestId('cvd-batch-keep')).toContainText('(1 row)')
    await expect(page.getByTestId('cvd-batch-keep')).not.toContainText('(1 rows)')
    await page.keyboard.press(' ')
    await expect(row('R1').locator('input[type="checkbox"]')).not.toBeChecked()
    // i 忽略，o 撤销
    await page.keyboard.press('i')
    await expect(stateOf('R1')).toHaveText('Ignored')
    await page.keyboard.press('o')
    await expect(stateOf('R1')).toHaveText('Pending')
    // 在搜索框里按键是打字，不选行
    await page.getByTestId('cvd-search').focus()
    await page.keyboard.press('ArrowDown')
    await expect(pos).toHaveText('1 / 6')
    // 点一行也能选中；面板里结论选的那一只标着「Chosen」
    await row('R2').locator('td[data-col="refdes"]').first().click()
    await expect(pos).toHaveText('2 / 6')
    await expect(panel).toContainText('Chosen')
    // 有了结论的行，面板上的「确认」不可用
    await expect(panel.getByTestId(`cvd-candidate-${rows.R2}-1`)).toBeDisabled()
  })
})
