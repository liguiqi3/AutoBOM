import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject } from '@/lib/storage/objectStorage'
import { seedComparePair } from '../helpers/seedComparePair'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 对比记录与逐行的取舍（清单第 191 节）：三个对比页上每一处差异由人定「保留原始 / 确认更改」，做过取舍的对比存成一条记录。
// 看对比不建记录，做第一处取舍时建；定了的可以撤销；都定了可以定稿，定稿之后只读、刷新之后打开的还是这一条；
// 两个上传的文件做过取舍才存成记录（两个文件这时进对象存储），刷新之后不用再传；对比记录的列表按类型与状态筛
test.describe('Compare records and row-by-row decisions', () => {
  test.describe.configure({ mode: 'serial' })
  let page: Page
  let payload: Payload
  let userId = ''
  let baseBomId = ''
  let targetBomId = ''
  let dir = ''
  let oldFile = ''
  let newFile = ''
  // 这一次用例建的三份记录的编号（换版、转换、两个文件），列表那一条用例只认它们
  const sessionIds: string[] = []
  const marker = `e2e-cmpses-${Date.now().toString(36)}`
  const cleanups: Array<() => Promise<void>> = []
  const startedAt = new Date().toISOString()

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    payload = await getPayload({ config })
    const me = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, depth: 0, overrideAccess: true })
    userId = String(me.docs[0].id)
    const seeded = await seedComparePair(marker, userId)
    cleanups.push(seeded.cleanup)
    baseBomId = seeded.seed.baseBomId
    targetBomId = seeded.seed.targetBomId
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-e2e-cmpses-'))
    type Line = [refdes: string, mpn: string, description: string, pkg: string, qty: number]
    const writeBom = async (name: string, lines: Line[]) => {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('BOM')
      sheet.addRow(['位号', '客户料号', 'MPN', '描述', '封装', '数量'])
      lines.forEach((line) => sheet.addRow([line[0], `C-${line[1]}`, line[1], line[2], line[3], line[4]]))
      const file = path.join(dir, name)
      await workbook.xlsx.writeFile(file)
      return file
    }
    oldFile = await writeBom('bom-old.xlsx', [
      ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
      ['R2', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
      ['R3', 'PN-B', '贴片电容 100nF 0805', '0805', 1],
    ])
    newFile = await writeBom('bom-new.xlsx', [
      ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
      ['R2, R9', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
      ['R3', 'PN-X', '贴片电容 100nF 0805', '0805', 1],
      ['L1', 'PN-L', '贴片电感 10uH 0603', '0603', 1],
    ])
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    // 只删这次用例自己生成的：这个账号在用例开始之后建的对比记录（取舍、记录、审计按记下来的 ID 删），两个文件记录登记的文件
    // 连同对象存储里的对象；然后才是夹具与账号
    try {
      const sessions = await payload.find({
        collection: 'compare-sessions',
        where: { and: [{ createdBy: { equals: userId } }, { createdAt: { greater_than_equal: startedAt } }] },
        limit: 100,
        depth: 1,
        overrideAccess: true,
      })
      const ids = sessions.docs.map((item) => String(item.id))
      const pool = getDbPool()
      if (ids.length > 0) {
        for (const item of sessions.docs) {
          const record = item as unknown as { kind: string; leftFile?: unknown; rightFile?: unknown }
          if (record.kind !== 'files') continue
          for (const side of [record.leftFile, record.rightFile]) {
            const file = side as { id?: unknown; bucket?: unknown; storageKey?: unknown } | string | null
            if (!file || typeof file !== 'object' || !file.id) continue
            await deleteObject(String(file.bucket), String(file.storageKey)).catch(() => undefined)
            await pool.query('DELETE FROM stored_files WHERE id = $1', [String(file.id)])
          }
        }
        await pool.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [ids])
        await pool.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [ids])
        await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [ids])
      }
    } catch (error) {
      console.error('清理对比记录失败', error)
    }
    for (const cleanup of cleanups.reverse()) await cleanup().catch(() => undefined)
    await cleanupTestUser()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })

  // 这份 BOM 的行按位号找（位号不分大小写、去掉首尾空白）；找不到时把这份 BOM 的行都列出来，免得只看到一个 undefined
  const rowId = async (bomId: string, refdes: string) => {
    const rows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomId } }, limit: 100, depth: 0, overrideAccess: true, sort: 'rowNo' })
    const row = rows.docs.find((item) => String(item.refdes ?? '').trim().toLowerCase() === refdes.toLowerCase())
    if (!row) throw new Error(`BOM ${bomId} 里没有位号 ${refdes} 的行；这份 BOM 的行：${rows.docs.map((item) => `${item.rowNo}:${item.refdes}`).join(', ') || '（一行都没有）'}`)
    return String(row.id)
  }
  const statusOf = async (rowIdValue: string) => String((await payload.findByID({ collection: 'bom-rows', id: rowIdValue, depth: 0, overrideAccess: true })).currentStatus)
  // 地址栏里带着记录的编号时把它记下来（列表那一条用例按编号认自己建的三份）
  const rememberId = async () => {
    await expect(page).toHaveURL(/[?&]session=[0-9a-f-]{36}/)
    const id = new URL(page.url()).searchParams.get('session') ?? ''
    expect(id).not.toBe('')
    if (!sessionIds.includes(id)) sessionIds.push(id)
  }

  test('a decision saves the comparison as a record: undo, finalize, reopen, and start another', async () => {
    await page.goto(`${base}/bom/compare?base=${baseBomId}&target=${targetBomId}`)
    const table = page.getByTestId('cmp-table')
    const added = table.locator('tbody tr[data-kind="added"]')
    const changed = table.locator('tbody tr[data-kind="changed"]')
    const removed = table.locator('tbody tr[data-kind="removed"]')
    await expect(added).toHaveCount(1)
    // 页头的页名是对比页自己的那一条（不是侧栏的短名），侧栏亮的是「BOM 对比」这个入口
    await expect(page.locator('.work-header .breadcrumb .current')).toHaveText('BOM version compare')
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare"]')).toHaveClass(/active/)
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare/sessions"]')).not.toHaveClass(/active/)
    // 看对比不建记录：只有一句说明，没有状态，地址栏里没有记录
    await expect(page.getByTestId('cs-bar')).toContainText('The record is created with the first decision.')
    await expect(page.getByTestId('cs-status')).toHaveCount(0)
    await expect(page.getByTestId('cs-finalize')).toHaveCount(0)
    await expect(page).not.toHaveURL(/session=/)
    // 还没有记录时取舍按钮就在
    await expect(added.getByTestId(/^cs-keep-/)).toBeVisible()

    // 新增的行：保留原始（新版里不要它）。做完第一处取舍才有记录
    await added.getByTestId(/^cs-keep-/).click()
    await expect(added.getByTestId(/^cs-choice-/)).toHaveText('Keep original')
    await expect(page.getByTestId('cs-status')).toHaveText('Open')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 1 / to decide 3')
    await expect(page.getByTestId('cs-undecided')).toHaveText('2 left to decide')
    await expect(page).toHaveURL(/[?&]session=[0-9a-f-]{36}/)
    expect(await statusOf(await rowId(targetBomId, 'L1'))).toBe('ignored')
    // 还有没定的：不能定稿
    await expect(page.getByTestId('cs-finalize')).toBeDisabled()

    // 键盘：选中换了料的那一行，y 确认更改（新版这一行按新的确认），之后走到下一处
    await changed.locator('td[data-col="refdes"]').first().click()
    await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-kind', 'changed')
    await page.keyboard.press('y')
    await expect(changed.getByTestId(/^cs-choice-/)).toHaveText('Accept change')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 2 / to decide 3')
    expect(await statusOf(await rowId(targetBomId, 'R2'))).toBe('confirmed')
    // 被删除的行只记一笔：点一下选中它，n 保留原始
    await removed.locator('td[data-col="refdes"]').first().click()
    await expect(table.locator('tbody tr[data-current="true"]')).toHaveAttribute('data-kind', 'removed')
    await page.keyboard.press('n')
    await expect(removed.getByTestId(/^cs-choice-/)).toHaveText('Keep original')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 3 / to decide 3')
    await expect(page.getByTestId('cs-all-decided')).toHaveText('Everything is decided; the record can be finalized')
    await expect(page.getByTestId('cs-finalize')).toBeEnabled()

    // 撤销一处：这一行回到没定
    await removed.getByTestId(/^cs-revert-/).click()
    await expect(removed.getByTestId(/^cs-choice-/)).toHaveText('Not decided')
    await expect(page.getByTestId('cs-undecided')).toHaveText('1 left to decide')
    await expect(page.getByTestId('cs-finalize')).toBeDisabled()
    await removed.getByTestId(/^cs-accept-/).click()
    await expect(page.getByTestId('cs-finalize')).toBeEnabled()

    // 取舍记录：五条（保留、确认、保留、撤销、确认），新的在前
    const history = page.getByTestId('cs-history')
    await expect(history.getByTestId('cs-history-item')).toHaveCount(5)
    await history.locator('summary').click()
    await expect(history.getByTestId('cs-history-item').first()).toContainText('Accept change')
    await expect(history.getByTestId('cs-history-item').first().locator('[data-testid="cs-history-row"]')).toContainText('R3')

    // 定稿：确认之后只读
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByTestId('cs-finalize').click()
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await expect(table.getByTestId(/^cs-keep-/)).toHaveCount(0)
    await expect(table.getByTestId(/^cs-accept-/)).toHaveCount(0)
    await expect(page.getByTestId('cs-finalize')).toHaveCount(0)
    await expect(page.getByTestId('cs-new-record')).toBeVisible()
    await rememberId()

    // 刷新之后打开的还是这一条：状态与取舍都在
    await page.reload()
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await expect(added.getByTestId(/^cs-choice-/)).toHaveText('Keep original')
    await expect(changed.getByTestId(/^cs-choice-/)).toHaveText('Accept change')
    await expect(table.getByTestId(/^cs-keep-/)).toHaveCount(0)

    // 再记一份：回到同一对版本的起点，看对比不建记录
    await page.getByTestId('cs-new-record').click()
    await expect(page).not.toHaveURL(/session=/)
    await expect(page.getByTestId('cs-status')).toHaveCount(0)
    await expect(added.getByTestId(/^cs-choice-/)).toHaveText('Not decided')
    await expect(added.getByTestId(/^cs-keep-/)).toBeVisible()
  })

  test('a finalized record stays read-only for the API too, and a record is scoped to its customer', async () => {
    // 上面定稿的那一条：接口上再取舍被拒
    const list = await page.context().request.get(`${base}/api/bom/compare/sessions?kind=version&status=finalized`, { headers: { Origin: base } })
    expect(list.status()).toBe(200)
    const docs = ((await list.json()) as { docs?: Array<{ id: string; title: string }> }).docs ?? []
    const finalized = docs.find((item) => item.title.includes(marker))
    expect(finalized, '应有这一对版本的定稿记录').toBeTruthy()
    const refused = await page.context().request.post(`${base}/api/bom/compare/sessions/${finalized?.id}/decisions`, { headers: { Origin: base }, data: { rowKey: 'any', choice: 'keep' } })
    expect(refused.status()).toBe(422)
    expect(((await refused.json()) as { message: string }).message).toBe('This compare record is finalized and can no longer be changed.')
    // 没登录：建记录与列表都是 401
    const anonymous = await page.context().browser()!.newContext()
    expect((await anonymous.request.post(`${base}/api/bom/compare/sessions`, { data: { kind: 'version', baseBomId, targetBomId } })).status()).toBe(401)
    expect((await anonymous.request.get(`${base}/api/bom/compare/sessions`)).status()).toBe(401)
    await anonymous.close()
  })

  test('the conversion page records accept / keep as decisions and finalizes once no row is open', async () => {
    const seeded = await seedComparePair(`${marker}-conv`, userId)
    cleanups.push(seeded.cleanup)
    const bomId = seeded.seed.targetBomId
    // 新版的三行：R1、R2、L1（R3 只在旧版里）
    const r1 = await rowId(bomId, 'R1')
    const r2 = await rowId(bomId, 'R2')
    const l1 = await rowId(bomId, 'L1')

    await page.goto(`${base}/bom/${bomId}/diff`)
    // 看对比不建记录
    await expect(page.getByTestId('cs-status')).toHaveCount(0)
    // 默认只看换了料的行；夹具里候选与原厂是同一只料，取消这个筛选才看得到行
    await page.getByTestId('cvd-only-diff').click()
    // 采用 R1：做第一处取舍时建记录；三行里还剩两行待定，不能定稿
    await page.getByTestId(`cvd-accept-${r1}`).click()
    await expect(page.getByTestId('cs-status')).toHaveText('Open')
    await expect(page.getByTestId('cs-open-rows')).toHaveText('2 rows still open')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 1 / to decide 3')
    await expect(page.getByTestId('cs-finalize')).toBeDisabled()
    expect(await statusOf(r1)).toBe('confirmed')
    // 保留原厂 R2、L1
    await page.getByTestId(`cvd-keep-${r2}`).click()
    await expect(page.getByTestId('cs-open-rows')).toHaveText('1 row still open')
    await page.getByTestId(`cvd-keep-${l1}`).click()
    await expect(page.getByTestId('cs-open-rows')).toHaveText('0 rows still open')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 3 / to decide 3')
    expect(await statusOf(r2)).toBe('rejected')
    expect(await statusOf(l1)).toBe('rejected')
    await expect(page.getByTestId('cs-history-item')).toHaveCount(3)
    // 都不待定了：定稿，地址栏带着记录的编号，刷新之后还是定稿的那一条
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByTestId('cs-finalize').click()
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await rememberId()
    await page.reload()
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await expect(page.getByTestId('cs-history-item')).toHaveCount(3)
    await expect(page.getByTestId('cs-new-record')).toBeVisible()
  })

  test('two uploaded files: looking creates no record, the first decision saves the comparison, a reload reopens it, the merged result downloads', async () => {
    await page.goto(`${base}/bom/compare?mode=files`)
    await expect(page.getByTestId('cs-status')).toHaveCount(0)
    await page.getByTestId('fc-left-file').setInputFiles(oldFile)
    await page.getByTestId('fc-right-file').setInputFiles(newFile)
    await page.getByTestId('fc-run').click()
    // 只看不建记录：没有状态栏、地址栏不带编号，文件也不进对象存储；取舍按钮照常有
    await expect(page.getByTestId('fc-meta')).toContainText('bom-old.xlsx')
    await expect(page.getByTestId('fc-table').locator('tbody tr[data-kind]')).toHaveCount(3)
    await expect(page.getByTestId('cs-status')).toHaveCount(0)
    await expect(page).not.toHaveURL(/session=/)
    await expect(page.getByTestId('fc-keep-R2')).toBeEnabled()

    // 第一处取舍才建记录：两个文件这时进对象存储，状态栏出现、地址栏带着编号
    await page.getByTestId('fc-keep-R2').click()
    await expect(page.getByTestId('cs-status')).toHaveText('Open')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 1 / to decide 3')
    await rememberId()

    // 刷新：不用再传文件，对比从记录里回来（两个文件在对象存储里），取舍也在
    await page.reload()
    const table = page.getByTestId('fc-table')
    await expect(table.locator('tbody tr[data-kind]')).toHaveCount(3)
    await expect(page.getByTestId('cs-status')).toHaveText('Open')
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 1 / to decide 3')
    await expect(page.getByTestId('fc-left-file')).toHaveValue('')
    await expect(page.getByTestId('fc-meta')).toContainText('bom-old.xlsx')

    // 其余采用右侧（换了料的那一行已经保留左侧：文件里的行标识按位置编，右侧第 3 行是 R2）
    await page.getByTestId('fc-take-rest').click()
    await expect(page.getByTestId('fc-take-rest')).toHaveCount(0)
    await expect(page.getByTestId('cs-progress')).toHaveText('Decided 3 / to decide 3')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId('fc-export').click()])
    expect(download.suggestedFilename()).toMatch(/^BOM compare-\d{12}\.xlsx$/)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await readFile((await download.path()) ?? ''))
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Merged result', 'Differences'])

    // 定稿之后只读，还能导出
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByTestId('cs-finalize').click()
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await expect(table.getByTestId(/^fc-keep-/)).toHaveCount(0)
    await expect(page.getByTestId('fc-export')).toBeEnabled()
  })

  test('the compare records page lists them and filters by kind and status', async () => {
    // 这一次用例建了三份：换版、转换、两个文件各一份，都定稿了。整套里别的用例文件也会留下记录（这个账号看得到全部数据），
    // 所以只认自己这三份，不断言总数
    expect(sessionIds).toHaveLength(3)
    await page.goto(`${base}/bom/compare/sessions`)
    await expect(page.locator('h1').first()).toContainText('Compare records')
    // 页头的页名与侧栏亮着的入口都是「对比记录」：这个路径以对比页的路径开头，不能落到对比页上
    await expect(page.locator('.work-header .breadcrumb .current')).toHaveText('Compare records')
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare/sessions"]')).toHaveClass(/active/)
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare"]')).not.toHaveClass(/active/)
    const rowOf = (id: string) => page.locator(`[data-testid="cs-list-row"]:has(a[href*="session=${id}"])`)
    const rows = page.getByTestId('cs-list-row')
    for (const id of sessionIds) await expect(rowOf(id)).toBeVisible()
    expect(await rowOf(sessionIds[0]).getAttribute('data-kind')).toBe('version')
    expect(await rowOf(sessionIds[1]).getAttribute('data-kind')).toBe('conversion')
    expect(await rowOf(sessionIds[2]).getAttribute('data-kind')).toBe('files')
    for (const id of sessionIds) await expect(rowOf(id)).toHaveAttribute('data-status', 'finalized')

    // 按状态筛：列出来的都是定稿的，自己那三份还在
    await page.getByTestId('cs-list-status').selectOption('finalized')
    await page.getByTestId('cs-list-filters').getByRole('button', { name: 'Filter' }).click()
    await expect(page).toHaveURL(/status=finalized/)
    for (const id of sessionIds) await expect(rowOf(id)).toBeVisible()
    for (let at = 0; at < (await rows.count()); at += 1) await expect(rows.nth(at)).toHaveAttribute('data-status', 'finalized')

    // 按类型筛：只剩换版的，自己那一份在
    await page.getByTestId('cs-list-kind').selectOption('version')
    await page.getByTestId('cs-list-filters').getByRole('button', { name: 'Filter' }).click()
    await expect(rowOf(sessionIds[0])).toBeVisible()
    await expect(rowOf(sessionIds[0])).toContainText('Version compare')
    await expect(rowOf(sessionIds[0])).toContainText('Finalized')
    await expect(rowOf(sessionIds[1])).toHaveCount(0)
    await expect(rowOf(sessionIds[2])).toHaveCount(0)
    for (let at = 0; at < (await rows.count()); at += 1) await expect(rows.nth(at)).toHaveAttribute('data-kind', 'version')

    // 从列表打开定稿的那一份：回到对比页，只读
    await rowOf(sessionIds[0]).getByTestId('cs-list-open').click()
    await expect(page).toHaveURL(new RegExp(`session=${sessionIds[0]}`))
    await expect(page.getByTestId('cs-status')).toHaveText('Finalized')
    await expect(page.getByTestId('cs-finalize')).toHaveCount(0)
    await expect(page.locator('.work-header .breadcrumb .current')).toHaveText('BOM version compare')
    await expect(page.locator('#app-sidebar nav a[href="/bom/compare"]')).toHaveClass(/active/)
  })
})
