import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'

import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 两个上传文件的对比（清单第 188 节）：本地两个 Excel 先校验是不是 BOM，再并排看差异；
// 每一处差异由人定「保留左侧」还是「采用右侧」，都定了才能导出合并结果。文件只在请求里解析，不保存
test.describe('Compare two uploaded BOM files', () => {
  let page: Page
  let dir = ''
  let oldFile = ''
  let newFile = ''
  let notBom = ''

  type Line = [refdes: string, mpn: string, description: string, pkg: string, qty: number]
  const writeBom = async (name: string, lines: Line[], headers = ['位号', '客户料号', 'MPN', '描述', '封装', '数量']) => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('BOM')
    sheet.addRow(headers)
    lines.forEach((line) => sheet.addRow([line[0], `C-${line[1]}`, line[1], line[2], line[3], line[4]]))
    const file = path.join(dir, name)
    await workbook.xlsx.writeFile(file)
    return file
  }

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-e2e-fc-'))
    // 左文件 3 行：R1 未变化、R2 位号移动、R3 换了料；右文件另有新增行 L1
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
    notBom = await writeBom('quote.xlsx', [['x', 'y', 'z', 'w', 1]], ['名称', '金额', '备注', '日期', '数量'])
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    await cleanupTestUser()
    await rm(dir, { recursive: true, force: true })
  })

  test('a file that is not a BOM is refused with a readable reason naming the side', async () => {
    await page.goto(`${base}/bom/compare`)
    await page.getByTestId('cmp-mode-files').click()
    await expect(page).toHaveURL(/mode=files/)
    const run = page.getByTestId('fc-run')
    await expect(run).toBeDisabled()
    await page.getByTestId('fc-left-file').setInputFiles(oldFile)
    await page.getByTestId('fc-right-file').setInputFiles(notBom)
    await run.click()
    await expect(page.getByTestId('fc-error')).toContainText('Right: This file does not look like a BOM')
    await expect(page.getByTestId('fc-table')).toHaveCount(0)
  })

  test('the diff is shown side by side, each difference gets a choice, and the merged result downloads as Excel', async () => {
    await page.goto(`${base}/bom/compare?mode=files`)
    await page.getByTestId('fc-left-file').setInputFiles(oldFile)
    await page.getByTestId('fc-right-file').setInputFiles(newFile)
    await page.getByTestId('fc-run').click()

    // 校验结果：两侧各是哪张工作表、表头在哪一行、解析出几行
    const meta = page.getByTestId('fc-meta')
    await expect(meta).toContainText('Left bom-old.xlsx: sheet "BOM", header on row 1, 3 rows parsed')
    await expect(meta).toContainText('Right bom-new.xlsx: sheet "BOM", header on row 1, 4 rows parsed')
    // 未变化 1、位号移动 1、变更 1、新增 1、删除 0、没定 3
    const kpis = page.getByTestId('fc-kpis')
    await expect(kpis).toContainText('Unchanged1')
    await expect(kpis).toContainText('Refdes moved1')
    await expect(kpis).toContainText('Changed1')
    await expect(kpis).toContainText('Added1')
    await expect(kpis).toContainText('Removed0')
    await expect(kpis).toContainText('Undecided3')

    // 默认只看差异：位号移动、变更、新增各一行；左侧原厂料号与右侧不同
    const table = page.getByTestId('fc-table')
    await expect(table.locator('tbody tr[data-kind="refdes_moved"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="changed"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="added"]')).toHaveCount(1)
    await expect(table.locator('tbody tr[data-kind="unchanged"]')).toHaveCount(0)
    const changed = table.locator('tbody tr[data-kind="changed"]')
    await expect(changed.locator('td[data-col="manufacturerPN"]').nth(0)).toHaveText('PN-B')
    await expect(changed.locator('td[data-col="manufacturerPN"]').nth(1)).toHaveText('PN-X')
    const added = table.locator('tbody tr[data-kind="added"]')
    await expect(added.locator('td[data-col="refdes"]').nth(0)).toHaveText('')
    await expect(added.locator('td[data-col="refdes"]').nth(1)).toHaveText('L1')

    // 还有没定的差异：不能导出
    await expect(page.getByTestId('fc-export')).toBeDisabled()

    // 换了料的那一行保留左侧；没定的（位号移动、新增）全部采用右侧
    await page.getByTestId('fc-keep-R2').click()
    await expect(page.getByTestId('fc-keep-R2')).toHaveClass(/primary/)
    await page.getByTestId('fc-take-rest').click()
    await expect(page.getByTestId('fc-take-rest')).toHaveCount(0)
    await expect(page.getByTestId('fc-export')).toBeEnabled()

    // 导出：还是那两个文件加上取舍，服务器重新解析并合并
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId('fc-export').click()])
    expect(download.suggestedFilename()).toMatch(/^BOM compare-\d{12}\.xlsx$/)
    const file = await download.path()
    expect(file).not.toBeNull()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await readFile(file as string))
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Merged result', 'Differences'])
    const merged = workbook.worksheets[0]
    // R1 未变化、位号移动采用右侧、换了料的保留左侧（PN-B）、新增行采用右侧
    expect([7, 8, 9, 10].map((row) => [merged.getRow(row).getCell(2).value, merged.getRow(row).getCell(4).value, merged.getRow(row).getCell(9).value])).toEqual([
      ['R1', 'PN-A', 'Unchanged'],
      ['R2, R9', 'PN-A', 'Take right'],
      ['R3', 'PN-B', 'Keep left'],
      ['L1', 'PN-L', 'Take right'],
    ])
    const differences = workbook.worksheets[1]
    expect([2, 3, 4].map((row) => differences.getRow(row).getCell(1).value)).toEqual(['Refdes moved', 'Changed', 'Added'])
  })

  test('an anonymous visitor is sent to sign in', async () => {
    const anonymous = await page.context().browser()!.newContext()
    const response = await anonymous.request.post(`${base}/api/bom/compare/files`, { headers: { Origin: base }, multipart: { left: { name: 'a.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }, right: { name: 'b.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') } } })
    expect(response.status()).toBe(401)
    await anonymous.close()
  })
})
