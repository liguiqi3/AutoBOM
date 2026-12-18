import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { translate } from '@/i18n/dictionaries'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject } from '@/lib/storage/objectStorage'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { seedComparePair } from '../helpers/seedComparePair'
import { login } from '../helpers/login'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// PCB 贴装层（清单第 193 节）：
//   BOM 详情页：行上写了层的 BOM 才有「贴装层」这一条——各层的行数、按层筛选（地址栏带 layer）、按层分组（层号小的在前、没有层的在最后、
//   组头写着层与这一组的行数、页上第一行接着上一页的同一组时写「续」）、「层」一栏显示归出来的叫法、行上没有写层的 BOM 不出这一条；
//   按层导出：导出范围里选一层，真入队、由跟着应用一起启动的 Worker 生成文件、页面轮询到之后下载，文件名带层、文件里只有这一层的行，
//   整份的「下载转化结果」入口不被顶替；
//   换版对比页：按层看，六个数字跟着层走。英文界面，另看一眼中文界面。
test.describe('PCB placement layers', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = `e2e-layers-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  // 十行：层写在顶面的（顶层 / Top / 两面都有）、底面的（B / Bottom）、第 3 层、认不出的（SMD）、没有写的
  let layered: QuotableSeed
  // 一行都没有写层
  let plain: QuotableSeed
  let compare: Awaited<ReturnType<typeof seedComparePair>> | null = null
  let page: Page
  // 按层导出生成的文件（记录与对象存储里的对象）：收尾时删
  let exportedFileId = ''

  const rowNumbers = (target: Page) => target.locator('.bom-rows-table tbody tr[data-row-no]').evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('data-row-no'))))
  const groupHeads = (target: Page) => target.getByTestId('bom-layer-group-head').allTextContents()
  const cardValues = (target: Page) => target.locator('.metric-grid .card .metric-value').allTextContents()

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const reviewer = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    const reviewerId = String(reviewer.docs[0].id)
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const a = await seedQuotableBom(payload, { marker, reviewedBy: reviewerId, ruleVersionId })
    const b = await seedQuotableBom(payload, { marker: `${marker}-plain`, reviewedBy: reviewerId, ruleVersionId, customerId: a.seed.customerId })
    layered = a.seed
    plain = b.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...a.track[key], ...b.track[key])
    await payload.update({ collection: 'bom-rows', id: layered.rowIds.priced, data: { layer: '顶层' }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: layered.rowIds.unpriced, data: { layer: 'B' }, overrideAccess: true })
    for (const [rowNo, layer] of [[5, 'Top'], [6, 'Bottom'], [7, 'T/B'], [8, '3'], [9, 'SMD'], [10, '']] as const) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: layered.bomFileId, customer: layered.customerId, rowNo, rawData: { rowNo, 数量: 1 }, description: `层用例第 ${rowNo} 行`, qty: 1, refdes: `L${rowNo}`, layer, currentStatus: 'matched' },
        overrideAccess: true,
      })
      track.rows.push(String(row.id))
    }
    // 换版对比的那一对：旧版 R1、R2 在顶面、R3 在底面；新版 R1 还在顶面、R2 挪到底面（料号也换了）、新增的 L1 在底面
    const seeded = await seedComparePair(`${marker}-cmp`, reviewerId)
    compare = seeded
    const setLayer = async (bomFileId: string, refdes: string, layer: string) => {
      const found = await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomFileId } }, { refdes: { equals: refdes } }] }, limit: 1, depth: 0, overrideAccess: true })
      await payload.update({ collection: 'bom-rows', id: found.docs[0].id, data: { layer }, overrideAccess: true })
    }
    for (const [refdes, layer] of [['R1', 'Top'], ['R2', 'Top'], ['R3', 'Bottom']] as const) await setLayer(seeded.seed.baseBomId, refdes, layer)
    for (const [refdes, layer] of [['R1', 'Top'], ['R2', 'Bottom'], ['L1', 'Bottom']] as const) await setLayer(seeded.seed.targetBomId, refdes, layer)

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    if (exportedFileId) {
      // 导出的文件记录与对象存储里的对象：只按记下来的 ID
      const stored = await getDbPool().query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = $1::uuid', [exportedFileId])
      for (const object of stored.rows) await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      await getDbPool().query('DELETE FROM stored_files WHERE id = $1::uuid', [exportedFileId]).catch(() => undefined)
    }
    await cleanupQuotableBom(getDbPool(), track)
    await compare?.cleanup()
    await cleanupTestUser()
  })

  test('行上写了层的 BOM：贴装层这一条列出各层的行数；没有写层的 BOM 不出这一条，也没有导出范围', async () => {
    await page.goto(`${base}/bom/${plain.bomFileId}`)
    await expect(page.getByTestId('bom-layer-bar')).toHaveCount(0)
    await expect(page.getByTestId('export-layer-select')).toHaveCount(0)

    await page.goto(`${base}/bom/${layered.bomFileId}`)
    const bar = page.getByTestId('bom-layer-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toContainText('Placement layer')
    // 两面都有的第 7 行在两个层里各算一次
    await expect(page.getByTestId('bom-layer-all')).toContainText('All')
    await expect(page.getByTestId('bom-layer-all') .locator('.cmp-count')).toHaveText('10')
    await expect(page.getByTestId('bom-layer-1')).toContainText('Layer 1')
    await expect(page.getByTestId('bom-layer-1') .locator('.cmp-count')).toHaveText('3')
    await expect(page.getByTestId('bom-layer-2').locator('.cmp-count')).toHaveText('3')
    await expect(page.getByTestId('bom-layer-3').locator('.cmp-count')).toHaveText('1')
    await expect(page.getByTestId('bom-layer-none')).toContainText('No layer')
    await expect(page.getByTestId('bom-layer-none').locator('.cmp-count')).toHaveText('4')
    await expect(page.getByTestId('bom-layer-group')).toHaveText('Group by layer')
    // 不筛不分组：十行按行号
    expect(await rowNumbers(page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    await expect(page.getByTestId('bom-layer-group-head')).toHaveCount(0)
    // 「标准化」页签的「层」一栏显示归出来的叫法，原文放在悬停提示里；认不出层号的照原文显示
    await page.getByRole('tab', { name: 'Normalized' }).click()
    await expect(page.getByTestId('bom-row-layer-1')).toHaveText('Layer 1')
    await expect(page.getByTestId('bom-row-layer-1')).toHaveAttribute('title', '顶层')
    await expect(page.getByTestId('bom-row-layer-7')).toHaveText('Layers 1, 2')
    await expect(page.getByTestId('bom-row-layer-8')).toHaveText('Layer 3')
    await expect(page.getByTestId('bom-row-layer-9')).toHaveText('SMD')
    await expect(page.getByTestId('bom-row-layer-10')).toHaveText('—')
  })

  test('按层筛选：点一层只留这一层的行，地址栏带着层；按层分组：层号小的在前、没有层的在最后，组头写着层与这一组的行数', async () => {
    await page.goto(`${base}/bom/${layered.bomFileId}`)
    await page.getByTestId('bom-layer-1').click()
    await expect(page).toHaveURL(new RegExp(`/bom/${layered.bomFileId}\\?layer=1$`))
    expect(await rowNumbers(page)).toEqual([1, 5, 7])
    await expect(page.getByTestId('bom-layer-1')).toHaveAttribute('aria-pressed', 'true')
    // 筛选之后各层的行数不变（按整份文件算）
    await expect(page.getByTestId('bom-layer-2').locator('.cmp-count')).toHaveText('3')

    // 分组：筛选还在，只剩第 1 层的一组（两面都有的第 7 行归在第 1 层）
    await page.getByTestId('bom-layer-group').click()
    await expect(page).toHaveURL(new RegExp(`layer=1&group=layer$`))
    expect(await groupHeads(page)).toEqual(['Layer 1 · 3 rows'])
    expect(await rowNumbers(page)).toEqual([1, 5, 7])
    // 回到全部：第 1 层 3 行、第 2 层 2 行、第 3 层 1 行（英文用单数）、没有层的 4 行
    await page.getByTestId('bom-layer-all').click()
    await expect(page).toHaveURL(new RegExp(`\\?group=layer$`))
    expect(await rowNumbers(page)).toEqual([1, 5, 7, 2, 6, 8, 3, 4, 9, 10])
    expect(await groupHeads(page)).toEqual(['Layer 1 · 3 rows', 'Layer 2 · 2 rows', 'Layer 3 · 1 row', 'No layer · 4 rows'])
    // 组头是整行一格，跨在每一组的第一行前面（能不能拆分的账号多一列勾选框）
    await expect(page.getByTestId('bom-layer-group-head').first().locator('td')).toHaveAttribute('colspan', /^[78]$/)
    // 取消分组回到原来的样子（层筛选已经清掉，地址栏不再带参数）
    await page.getByTestId('bom-layer-group').click()
    await expect(page).toHaveURL(new RegExp(`/bom/${layered.bomFileId}$`))
    expect(await rowNumbers(page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    await expect(page.getByTestId('bom-layer-group-head')).toHaveCount(0)
  })

  test('分组时翻页：页上第一行接着上一页的同一组时组头写「续」', async () => {
    // 每页 4 行：第二页是第 6、8、3、4 行
    await page.goto(`${base}/bom/${layered.bomFileId}?group=layer&limit=4&page=2`)
    expect(await rowNumbers(page)).toEqual([6, 8, 3, 4])
    expect(await groupHeads(page)).toEqual(['Layer 2 (cont.) · 2 rows', 'Layer 3 · 1 row', 'No layer · 4 rows'])
    // 第三页：第 9、10 行都在「没有层」那一组里，接着上一页
    await page.goto(`${base}/bom/${layered.bomFileId}?group=layer&limit=4&page=3`)
    expect(await rowNumbers(page)).toEqual([9, 10])
    expect(await groupHeads(page)).toEqual(['No layer (cont.) · 4 rows'])
    // 第一页的组头不写「续」
    await page.goto(`${base}/bom/${layered.bomFileId}?group=layer&limit=4&page=1`)
    expect(await groupHeads(page)).toEqual(['Layer 1 · 3 rows', 'Layer 2 · 2 rows'])
  })

  test('按层导出：导出范围里选一层，Worker 生成只有这一层的文件，页面下载下来，文件名带层', async () => {
    // 这一条不伪造：真入队、由跟着应用一起启动的 Worker 生成文件、页面轮询到完成后从下载接口取回
    test.setTimeout(180_000)
    await page.goto(`${base}/bom/${layered.bomFileId}`)
    const scope = page.getByTestId('export-layer-select')
    await expect(scope).toBeVisible()
    await expect(scope.locator('option')).toHaveText(['All rows', 'Only Layer 1', 'Only Layer 2', 'Only Layer 3'])
    await scope.selectOption('1')
    const queued = page.waitForResponse((response) => response.url().endsWith(`/api/bom/${layered.bomFileId}/export`) && response.request().method() === 'POST')
    const exportButton = page.locator('.inline-action button', { hasText: 'Generate export' })
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 150_000 }), exportButton.click()])
    const accepted = (await (await queued).json()) as { exportJobId?: string; layer?: number | string | null }
    expect(accepted.layer).toBe(1)
    expect(String(accepted.exportJobId)).toMatch(new RegExp(`^export-${layered.bomFileId}-${layered.runId}-L1-\\d+$`))
    // 下载地址是任务结果里的文件 ID；文件名按导出语言（跟着界面，英文）带上层
    exportedFileId = /\/api\/stored-files\/([^/]+)\/download$/.exec(download.url())?.[1] ?? ''
    expect(exportedFileId).not.toBe('')
    expect(download.suggestedFilename()).toMatch(/-Layer 1\.xlsx$/)
    const saved = await download.path()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await readFile(saved ?? ''))
    const sheet = workbook.getWorksheet(translate('en', 'exp.conversionName'))
    expect(sheet).toBeTruthy()
    const headers = (sheet!.getRow(1).values as unknown[]).map((value) => String(value ?? ''))
    const noColumn = headers.indexOf(translate('en', 'exp.col.no'))
    expect(noColumn).toBeGreaterThan(0)
    const rowNumbersInFile = new Set<number>()
    for (let index = 2; index <= sheet!.rowCount; index += 1) {
      const rowNo = Number(sheet!.getRow(index).getCell(noColumn).value)
      if (rowNo) rowNumbersInFile.add(rowNo)
    }
    expect([...rowNumbersInFile].sort((a, b) => a - b)).toEqual([1, 5, 7])
    // 等文件的那一条提示在下载之后收起，页面没有报错
    await expect(page.getByTestId('bom-layer-export-notice')).toHaveCount(0)
    await expect(page.locator('.inline-action ~ [role="alert"]')).toHaveCount(0)
    // 整份的「下载转化结果」入口不被按层导出顶替：这份 BOM 还没有整份导出过，入口照旧没有
    await expect(page.locator('a.button[href^="/api/stored-files/"]')).toHaveCount(0)
    // 任务状态只有发起人能查：页面上登着的这个人查得到，结果是这一层。在页面里发这个请求（带会话 Cookie 的请求要带来源头）；
    // 换一个前缀的编号查不到
    const statusUrl = `${base}/api/bom/${layered.bomFileId}/export?jobId=${encodeURIComponent(String(accepted.exportJobId))}`
    const status = (await page.evaluate(async (url) => {
      const response = await fetch(url)
      return { ok: response.ok, body: await response.json() }
    }, statusUrl)) as { ok: boolean; body: { state?: string; result?: { layer?: number | string | null; storedFileId?: string } | null } }
    expect(status.ok).toBe(true)
    expect(status.body.state).toBe('completed')
    expect(status.body.result).toMatchObject({ layer: 1, storedFileId: exportedFileId })
    const missing = (await page.evaluate(async (url) => {
      const response = await fetch(url)
      return { ok: response.ok, status: response.status }
    }, statusUrl.replace(`export-${layered.bomFileId}-`, 'export-00000000-0000-4000-8000-000000000000-'))) as { ok: boolean; status: number }
    expect(missing).toEqual({ ok: false, status: 404 })
  })

  test('换版对比页：按层看，六个数字跟着层走', async () => {
    if (!compare) throw new Error('夹具没有建好')
    await page.goto(`${base}/bom/compare?base=${compare.seed.baseBomId}&target=${compare.seed.targetBomId}`)
    const bar = page.getByTestId('cmp-layer-bar')
    await expect(bar).toContainText('Placement layer')
    // 旧版 R1、R2 在顶面、R3 在底面；新版 R2 挪到底面、L1 在底面：第 1 层 2 行（R1、R2）、第 2 层 3 行（R2、R3、L1），没有「没有层」
    await expect(page.getByTestId('cmp-layer-1').locator('.cmp-count')).toHaveText('2')
    await expect(page.getByTestId('cmp-layer-2').locator('.cmp-count')).toHaveText('3')
    await expect(page.getByTestId('cmp-layer-none')).toHaveCount(0)
    // 整份：未变化 1、位号移动 0、变更 1、新增 1、删除 1、可沿用 1
    expect(await cardValues(page)).toEqual(['1', '0', '1', '1', '1', '1'])
    await page.getByTestId('cmp-layer-2').click()
    // 第 2 层：变更 1（R2）、新增 1（L1）、删除 1（R3）；可沿用仍是整份的数
    expect(await cardValues(page)).toEqual(['0', '0', '1', '1', '1', '0'])
    await expect(page.getByTestId('cmp-layer-2')).toHaveAttribute('aria-pressed', 'true')
    const table = page.getByTestId('cmp-table')
    await expect(table.locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="removed"]')).toHaveCount(1)
    await page.getByTestId('cmp-layer-1').click()
    expect(await cardValues(page)).toEqual(['1', '0', '1', '0', '0', '1'])
    // 默认只看差异：第 1 层里只剩变更的 R2
    await expect(table.locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(0)
    await expect(table.locator('tbody tr[data-kind="removed"]')).toHaveCount(0)
  })

  test('中文界面：贴装层、第 1 层、未标层、按层分组', async ({ browser }) => {
    const context = await browser.newContext()
    const chinese = await context.newPage()
    await login({ page: chinese, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'zh', url: base }])
    await chinese.goto(`${base}/bom/${layered.bomFileId}?group=layer&limit=4&page=2`)
    await expect(chinese.getByTestId('bom-layer-bar')).toContainText('贴装层')
    await expect(chinese.getByTestId('bom-layer-1')).toContainText('第 1 层')
    await expect(chinese.getByTestId('bom-layer-none')).toContainText('未标层')
    await expect(chinese.getByTestId('bom-layer-group')).toHaveText('按层分组')
    expect(await groupHeads(chinese)).toEqual(['第 2 层（续） · 2 行', '第 3 层 · 1 行', '未标层 · 4 行'])
    await context.close()
  })
})
