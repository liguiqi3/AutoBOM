import { expect, test, type Locator, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { seedTestUser, testUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const TABLE = '[data-resizable-table="my-rules.list"]'

// 列表页表格的列宽拖拽（第 149 节）：拖动表头右缘改这一列的宽，拖过的宽度记在本机、刷新后还原，
// 双击右缘这一张表恢复默认列宽。用「我的正则规则」页量：表格一直在（没有规则时也有表头），不依赖数据
test.describe('列表表格的列宽拖拽', () => {
  test.beforeAll(async () => {
    await seedTestUser()
  })

  const header = (page: Page, index: number) => page.locator(`${TABLE} thead th`).nth(index)
  const widthOf = async (cell: Locator) => {
    const box = await cell.boundingBox()
    expect(box, '表头单元格应当可见').not.toBeNull()
    return box!.width
  }
  // 表头右缘的热区：右缘往里 2 像素、垂直居中
  const edgeOf = async (cell: Locator) => {
    const box = (await cell.boundingBox())!
    return { x: box.x + box.width - 2, y: box.y + box.height / 2 }
  }
  const savedWidths = (page: Page) => page.evaluate(() => globalThis.localStorage.getItem('autobom.colwidths.my-rules.list'))

  test('拖动表头右缘：这一列变宽、别的列不动，宽度记在本机，刷新后还原', async ({ page }, testInfo) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/my-rules`)
    // 等包装组件接管完成再拖：接管之前的拖动会被丢掉
    await expect(page.locator(TABLE)).toHaveAttribute('data-resizable-ready', 'true')
    const first = header(page, 0)
    await expect(first).toBeVisible()
    expect(await savedWidths(page)).toBeNull()
    const before = await widthOf(first)
    const secondBefore = await widthOf(header(page, 1))
    const edge = await edgeOf(first)
    // 右缘上是拖拽的光标（伪元素画的热区）
    const cursorAtEdge = () => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!, '::after').cursor, edge)
    expect(await cursorAtEdge()).toBe('col-resize')

    await page.mouse.move(edge.x, edge.y)
    await page.mouse.down()
    await page.mouse.move(edge.x + 80, edge.y, { steps: 6 })
    await page.mouse.up()
    const after = await widthOf(first)
    expect(after - before).toBeGreaterThan(70)
    expect(after - before).toBeLessThan(90)
    expect(await widthOf(header(page, 1))).toBeCloseTo(secondBefore, 0)
    // 存下来的是整数像素
    expect(JSON.parse((await savedWidths(page))!)[0]).toBe(Math.round(after))
    await page.screenshot({ path: testInfo.outputPath('after-drag.png') })

    // 刷新后还原的是记住的宽度
    await page.reload()
    await expect(header(page, 0)).toBeVisible()
    expect(await widthOf(header(page, 0))).toBeCloseTo(after, 0)
  })

  test('往窄里拖到最小宽度就不再变窄；双击表头右缘恢复默认列宽，记住的也清掉', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/my-rules`)
    await expect(page.locator(TABLE)).toHaveAttribute('data-resizable-ready', 'true')
    const first = header(page, 0)
    await expect(first).toBeVisible()
    const before = await widthOf(first)
    let edge = await edgeOf(first)
    await page.mouse.move(edge.x, edge.y)
    await page.mouse.down()
    await page.mouse.move(edge.x - 400, edge.y, { steps: 8 })
    await page.mouse.up()
    // 最小宽 48 像素；原来的宽度比它大时这一列缩到 48
    expect(before).toBeGreaterThan(48)
    expect(await widthOf(first)).toBeCloseTo(48, 0)
    const narrowed = await widthOf(first)

    edge = await edgeOf(first)
    await page.mouse.dblclick(edge.x, edge.y)
    expect(await widthOf(first)).toBeCloseTo(before, 0)
    expect(await savedWidths(page)).toBeNull()
    expect(narrowed).toBeLessThan(before)
    // 恢复之后表格不再是固定布局：窗口变窄时照旧自动排
    expect(await page.locator(`${TABLE} table`).evaluate((table) => table.style.tableLayout)).toBe('')
  })
})
