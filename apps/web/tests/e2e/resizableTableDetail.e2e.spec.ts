import { expect, test, type Locator, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { expectEnglish } from '../helpers/englishChrome'
import { login } from '../helpers/login'
import { seedTestUser, testUser } from '../helpers/seedUser'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const RAW = '[data-resizable-table="bom.detail.raw"]'
const NORMALIZED = '[data-resizable-table="bom.detail.normalized"]'
const CANDIDATES = '[data-resizable-table="review.candidates"]'
const RUN_ROWS = '[data-resizable-table="matching-runs.detail.rows"]'
const PARAMETERS = '[data-resizable-table="materials.detail.parameters"]'
const HEADERS = '[data-resizable-table] thead th'

// 详情页表格的列宽拖拽（第 174 节）：列表页之外的四十九张表也接了同一个包装组件。
// 这里量的是列表页没有的几种情形：外层带着限高与操作列吸右的表（BOM 详情「原始行」）、窄屏下收起的列、
// 同一页面上按页签切换的几张表各记各的、表格靠自动布局把余量分给描述列的表（复核台）、服务端组件页面上的表
//（匹配运行详情、物料详情）。最后把英文界面下这些页面的表头走一遍。
// 拖动、记住、双击恢复的基本行为由 resizableTable.e2e.spec.ts 守着
test.describe('详情页表格的列宽拖拽', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const track: QuotableTrack = emptyQuotableTrack()
  // 用例自己建的一条物料参数与一条别名（挂在夹具的有价物料上），收尾按 ID 删
  const own: { parameter?: string; alias?: string } = {}
  let payload: Payload
  let seed: QuotableSeed

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    const admin = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, depth: 0, overrideAccess: true })
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const fixture = await seedQuotableBom(payload, { marker: `e2e-rz-${marker}`, reviewedBy: String(admin.docs[0].id), ruleVersionId })
    seed = fixture.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...fixture.track[key])
    own.parameter = String(
      (
        await payload.create({
          collection: 'material-parameters',
          data: { material: seed.pricedMaterialId, resistance: '10kΩ', tolerance: '1%', package: '0603' },
          overrideAccess: true,
        })
      ).id,
    )
    own.alias = String(
      (
        await payload.create({
          collection: 'material-aliases',
          data: { material: seed.pricedMaterialId, aliasType: 'supplierPN', aliasValue: `e2e-rz-${marker}-10K-S`, vendorName: 'Yageo', isPrimary: false },
          overrideAccess: true,
        })
      ).id,
    )
  })

  test.afterAll(async () => {
    for (const [collection, id] of [
      ['material-aliases', own.alias],
      ['material-parameters', own.parameter],
    ] as const) {
      if (id) await payload.delete({ collection, id, overrideAccess: true })
    }
    await cleanupQuotableBom(getDbPool(), track)
  })

  const widthsOf = (scope: Locator) =>
    scope.locator('thead th').evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width * 10) / 10))
  // 看得见的列有几列（窄屏下收起的不算）
  const visibleCount = (scope: Locator) => scope.locator('thead th').evaluateAll((cells) => cells.filter((cell) => cell.getBoundingClientRect().width > 0).length)
  const layoutOf = (scope: Locator) => scope.locator('table').evaluate((table) => table.style.tableLayout)
  // 表头右缘的热区：右缘往里 2 像素、垂直居中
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
  const savedOf = (page: Page, key: string) => page.evaluate((name) => globalThis.localStorage.getItem(`autobom.colwidths.${name}`), key)
  const expectWidths = (actual: number[], expected: number[], note: string) => {
    expect(actual, note).toHaveLength(expected.length)
    actual.forEach((width, index) => expect(width, `${note}：第 ${index + 1} 列`).toBeCloseTo(expected[index], 0))
  }
  // 等到这张表各列的宽与期望的相差都不到半像素
  const settledAt = async (scope: Locator, expected: number[], message: string) => {
    try {
      await expect
        .poll(async () => {
          const now = await widthsOf(scope)
          return now.length === expected.length ? Math.max(...now.map((width, at) => Math.abs(width - expected[at]))) : Number.POSITIVE_INFINITY
        }, { message })
        .toBeLessThan(0.6)
    } catch (error) {
      // 没等到就把两边的宽度写进报错，查起来不用再猜
      const now = JSON.stringify(await widthsOf(scope))
      throw new Error([message, `现在是 ${now}`, `期望 ${JSON.stringify(expected)}`, String(error)].join('\n'))
    }
  }
  // 等各列的宽连着两次量到的一样再往下走：复核台接管之后还会再取一次数，行里的内容变了列宽会跟着变
  const settledWidths = async (scope: Locator) => {
    let previous = await widthsOf(scope)
    await expect
      .poll(async () => {
        const now = await widthsOf(scope)
        const same = JSON.stringify(now) === JSON.stringify(previous)
        previous = now
        return same
      }, { message: '列宽稳定下来', intervals: [300] })
      .toBe(true)
    return previous
  }
  // 等包装组件接管完成（挂好监听后在容器上打的标记）再拖：接管之前的拖动会被丢掉，只会选中表头的文字
  const ready = (scope: Locator) => expect(scope).toHaveAttribute('data-resizable-ready', 'true')
  // 按表头文字找一列：返回它的单元格与它在表头里排第几（收起的列也算在序号里）
  const cellOf = async (scope: Locator, text: RegExp) => {
    const cell = scope.locator('thead th', { hasText: text })
    const index = await cell.evaluate((node) => Array.from(node.parentElement!.children).indexOf(node))
    return { cell, index }
  }

  test('BOM 详情「原始行」：限高与操作列吸右还在；窄屏收起两列时看得见的照样能拖，描述这一列拖过单元格原先的最大宽度不被截回，刷新后还原，双击恢复默认', async ({ page }, testInfo) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/bom/${seed.bomFileId}`)
    const wrap = page.locator(RAW)
    await expect(wrap.locator('tbody tr').first()).toBeVisible()
    await ready(wrap)
    // 外层原先带着的样式类与 aria-busy 都还在包装上
    await expect(wrap).toHaveClass(/table-wrap--resizable/)
    await expect(wrap).toHaveClass(/\bbom-rows-table\b/)
    await expect(wrap).toHaveClass(/\bsticky-actions\b/)
    await expect(wrap).toHaveAttribute('aria-busy', 'false')
    await expect(wrap.locator('thead th').last()).toHaveCSS('position', 'sticky')

    const { cell: description, index } = await cellOf(wrap, /^\s*描述\s*$/)
    const before = await widthsOf(wrap)
    // 这一档窗口宽度（1280）下样式会收起「客户料号」「数量」两列：收起的不算在列里，看得见的照样能拖
    const total = before.length
    const visible = before.filter((width) => width > 0).length
    expect(visible).toBe(total - 2)
    // 列没有全都看得见时，记住的宽度另记一条（键后面带上看得见的列数）
    const key = `bom.detail.raw#${visible}`
    expect(await savedOf(page, key)).toBeNull()
    expect(await savedOf(page, 'bom.detail.raw')).toBeNull()
    const edge = await edgeOf(description)
    const cursorAtEdge = () => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!, '::after').cursor, edge)
    expect(await cursorAtEdge()).toBe('col-resize')

    // 拖宽 320 像素：样式里单元格的最大宽度是 280 像素，固定布局之后这一列要能超过它
    await drag(page, description, 320)
    const after = await widthsOf(wrap)
    expect(after[index] - before[index]).toBeGreaterThan(300)
    expect(after[index] - before[index]).toBeLessThan(335)
    expect(after[index]).toBeGreaterThan(280)
    expectWidths(
      after.filter((_, at) => at !== index),
      before.filter((_, at) => at !== index),
      '别的列不动',
    )
    expect(await layoutOf(wrap)).toBe('fixed')
    // 操作列照旧吸在右边
    await expect(wrap.locator('thead th').last()).toHaveCSS('position', 'sticky')
    // 记下的只有看得见的列；天生比拖动下限还窄的列（行号、勾选框）按它实际的宽记，读得回来
    const saved = JSON.parse((await savedOf(page, key))!) as number[]
    expect(saved).toHaveLength(visible)
    expect(saved.some((width) => width < 48)).toBe(true)
    expect(await savedOf(page, 'bom.detail.raw')).toBeNull()
    await page.screenshot({ path: testInfo.outputPath('bom-raw-after-drag.png') })

    // 刷新后还原的是记住的宽度（存下来的是整数像素，还原后与拖完时差不到半像素）
    await page.reload()
    await expect(wrap.locator('tbody tr').first()).toBeVisible()
    await settledAt(wrap, after, '刷新后还原记住的列宽')

    // 双击右缘恢复默认列宽，记住的也清掉。还原之后表格比容器宽，描述这一列的右缘压在吸右的操作列下面，
    // 点的是「位号」这一列的右缘（双击哪一列都是整张表恢复）
    const resetEdge = await edgeOf((await cellOf(page.locator(RAW), /^\s*位号\s*$/)).cell)
    await page.mouse.dblclick(resetEdge.x, resetEdge.y)
    await settledAt(wrap, before, '双击之后恢复默认列宽')
    expect(await layoutOf(wrap)).toBe('')
    // 页面自己写在表头行内样式里的宽（勾选框列 30 像素、操作列 1%）放回原值，没有被一概清掉
    const inlineWidths = () => page.locator(RAW).locator('thead th').evaluateAll((cells) => cells.map((cell) => (cell as HTMLElement).style.width))
    expect((await inlineWidths()).filter(Boolean)).toEqual(['30px', '1%'])
    expect(await savedOf(page, key)).toBeNull()
  })

  test('窗口拉宽、拉窄跨过收起列的那一档：两边拖的各记各的，互不覆盖，露出来的列回到自动布局', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    const narrow = { width: 1280, height: 720 }
    const wide = { width: 1680, height: 900 }
    await page.setViewportSize(narrow)
    await page.goto(`${serverURL}/bom/${seed.bomFileId}`)
    const wrap = page.locator(RAW)
    await expect(wrap.locator('tbody tr').first()).toBeVisible()
    await ready(wrap)
    const total = await wrap.locator('thead th').count()
    const narrowBefore = await widthsOf(wrap)
    expect(await visibleCount(wrap)).toBe(total - 2)

    // 窄屏：拖描述这一列，记在「看得见 6 列」那一条下
    const narrowCell = await cellOf(wrap, /^\s*描述\s*$/)
    await drag(page, narrowCell.cell, 100)
    const narrowAfter = await widthsOf(wrap)
    expect(narrowAfter[narrowCell.index] - narrowBefore[narrowCell.index]).toBeGreaterThan(90)
    expect(await savedOf(page, `bom.detail.raw#${total - 2}`)).not.toBeNull()
    expect(await savedOf(page, 'bom.detail.raw')).toBeNull()

    // 拉宽：收起的两列露出来，这一组列还没有记过，表格回到默认列宽（自动布局）
    await page.setViewportSize(wide)
    await expect.poll(() => visibleCount(wrap), { message: '拉宽之后收起的列露出来' }).toBe(total)
    await expect.poll(() => layoutOf(wrap), { message: '露出来之后回到自动布局' }).toBe('')
    const wideBefore = await widthsOf(wrap)
    expect(wideBefore).toHaveLength(total)
    expect(wideBefore.every((width) => width > 0)).toBe(true)

    // 宽屏：也拖描述这一列（收起的列还在页面里，只是看得见了，它排第几不变），记在另一条下
    const wideCell = await cellOf(wrap, /^\s*描述\s*$/)
    expect(wideCell.index).toBe(narrowCell.index)
    await drag(page, wideCell.cell, 200)
    const wideAfter = await widthsOf(wrap)
    expect(wideAfter[wideCell.index] - wideBefore[wideCell.index]).toBeGreaterThan(190)
    expect(JSON.parse((await savedOf(page, 'bom.detail.raw'))!)).toHaveLength(total)
    expect(JSON.parse((await savedOf(page, `bom.detail.raw#${total - 2}`))!)).toHaveLength(total - 2)

    // 拉窄：还原的是窄屏那一次拖的宽度；再拉宽：还原的是宽屏那一次拖的
    await page.setViewportSize(narrow)
    await expect.poll(() => visibleCount(wrap), { message: '拉窄之后又收起两列' }).toBe(total - 2)
    await settledAt(wrap, narrowAfter, '拉窄之后还原窄屏那次拖的宽度')
    await page.setViewportSize(wide)
    await expect.poll(() => visibleCount(wrap), { message: '再拉宽' }).toBe(total)
    await settledAt(wrap, wideAfter, '再拉宽之后还原宽屏那次拖的宽度')
  })

  test('页签各记各的：「标准化」不受「原始行」记住的宽度影响，它拖过的记在另一个键下', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/bom/${seed.bomFileId}`)
    // 先看「标准化」原先的列宽（这个页签的内容是点了才渲染的）
    await page.getByRole('tab', { name: '标准化' }).click()
    const normalized = page.locator(NORMALIZED)
    await expect(normalized.locator('tbody tr').first()).toBeVisible()
    await ready(normalized)
    const normalizedBefore = await widthsOf(normalized)

    // 「原始行」里拖描述这一列
    await page.getByRole('tab', { name: '原始行' }).click()
    const raw = page.locator(RAW)
    await expect(raw.locator('tbody tr').first()).toBeVisible()
    await ready(raw)
    const { cell: description, index } = await cellOf(raw, /^\s*描述\s*$/)
    const rawBefore = await widthsOf(raw)
    await drag(page, description, 100)
    const rawAfter = await widthsOf(raw)
    expect(rawAfter[index] - rawBefore[index]).toBeGreaterThan(90)
    expect(rawAfter[index] - rawBefore[index]).toBeLessThan(110)
    // 这张表在这一档窗口宽度下有收起的列：记在带上看得见的列数的那一条下
    const rawKey = `bom.detail.raw#${rawBefore.filter((width) => width > 0).length}`
    expect(await savedOf(page, rawKey)).not.toBeNull()
    expect(await savedOf(page, 'bom.detail.normalized')).toBeNull()

    // 「标准化」重新挂上来，列宽还是它自己的
    await page.getByRole('tab', { name: '标准化' }).click()
    await expect(normalized.locator('tbody tr').first()).toBeVisible()
    await settledAt(normalized, normalizedBefore, '「标准化」不被「原始行」影响')

    // 「标准化」里拖第一列：记在自己的键下，与「原始行」记的不是同一份
    await drag(page, normalized.locator('thead th').first(), 60)
    expect((await widthsOf(normalized))[0] - normalizedBefore[0]).toBeGreaterThan(50)
    const normalizedSaved = JSON.parse((await savedOf(page, 'bom.detail.normalized'))!) as number[]
    const rawSaved = JSON.parse((await savedOf(page, rawKey))!) as number[]
    expect(normalizedSaved).toHaveLength(normalizedBefore.length)
    expect(rawSaved).toHaveLength(rawBefore.filter((width) => width > 0).length)
    expect(normalizedSaved).not.toEqual(rawSaved)
  })

  test('复核台：行表的描述列靠自动布局吸收余量，拖别的列之后它保持原来的宽；候选表拖过之后表体与表头对得齐', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/review/${seed.bomFileId}`)
    const rows = page.locator('[data-resizable-table="review.rows"]')
    await expect(rows).toHaveClass(/\brw-table-wrap\b/)
    const body = rows.locator('tbody tr:not(.rw-empty-row)')
    await expect(body.first()).toBeVisible()
    await ready(rows)
    const before = await settledWidths(rows)
    expect(before.length).toBe(5)
    expect(before[3]).toBeGreaterThan(120)
    await drag(page, rows.locator('thead th').nth(1), 60)
    const after = await widthsOf(rows)
    expect(after[1] - before[1]).toBeGreaterThan(50)
    expect(after[1] - before[1], `拖之前 ${JSON.stringify(before)}，拖之后 ${JSON.stringify(after)}`).toBeLessThan(70)
    // 第四列（描述）保持拖动之前的宽，没有被压没
    expect(after[3]).toBeCloseTo(before[3], 0)
    expect(after[3]).toBeGreaterThan(120)
    // 表体的描述单元格与表头一样宽
    const bodyFourth = await body.first().locator('td').nth(3).evaluate((cell) => cell.getBoundingClientRect().width)
    expect(bodyFourth).toBeCloseTo(after[3], 0)
    expect(await savedOf(page, 'review.rows')).not.toBeNull()

    // 候选表：名称一列也是靠自动布局吃掉余量的写法，拖第一列之后它照旧有宽度，表体的名称单元格与表头一样宽
    const candidates = page.locator(CANDIDATES)
    await expect(candidates.locator('tbody tr').first()).toBeVisible()
    await ready(candidates)
    const candidateBefore = await settledWidths(candidates)
    expect(candidateBefore.length).toBe(8)
    const nameAt = await candidates.locator('thead th').filter({ hasText: /名称/ }).evaluate((node) => Array.from(node.parentElement!.children).indexOf(node))
    expect(candidateBefore[nameAt]).toBeGreaterThan(80)
    await drag(page, candidates.locator('thead th').first(), 60)
    const candidateAfter = await widthsOf(candidates)
    expect(candidateAfter[0] - candidateBefore[0]).toBeGreaterThan(50)
    expect(candidateAfter[nameAt]).toBeCloseTo(candidateBefore[nameAt], 0)
    const nameCell = await candidates.locator('tbody tr').first().locator('td').nth(nameAt).evaluate((cell) => cell.getBoundingClientRect().width)
    expect(nameCell).toBeCloseTo(candidateAfter[nameAt], 0)
    expect(await savedOf(page, 'review.candidates')).not.toBeNull()
    expect(await savedOf(page, 'review.rows')).not.toEqual(await savedOf(page, 'review.candidates'))
  })

  test('服务端组件页面上的表：匹配运行详情与物料详情都能拖、都记得住', async ({ page }) => {
    await login({ page, serverURL, user: testUser })
    await page.goto(`${serverURL}/matching-runs/${seed.runId}`)
    const rows = page.locator(RUN_ROWS)
    await expect(rows.locator('tbody tr').first()).toBeVisible()
    await ready(rows)
    // 描述这一列的单元格有自己的最大宽度（run-detail-desc）：拖宽 200 像素要能超过它
    const { cell: description, index } = await cellOf(rows, /^\s*描述\s*$/)
    const before = await widthsOf(rows)
    expect(before).toHaveLength(11)
    await drag(page, description, 200)
    const after = await widthsOf(rows)
    expect(after[index] - before[index]).toBeGreaterThan(190)
    expect(after[index] - before[index]).toBeLessThan(212)
    // 刷新后还原记住的宽度
    await page.reload()
    await expect(rows.locator('tbody tr').first()).toBeVisible()
    await settledAt(rows, after, '匹配运行详情刷新后还原记住的列宽')

    await page.goto(`${serverURL}/materials/${seed.pricedMaterialId}`)
    const parameters = page.locator(PARAMETERS)
    await expect(parameters.locator('tbody tr').first()).toBeVisible()
    await expect(page.locator('[data-resizable-table="materials.detail.aliases"] tbody tr')).toHaveCount(1)
    await ready(parameters)
    const parameterBefore = await widthsOf(parameters)
    expect(parameterBefore).toHaveLength(2)
    await drag(page, parameters.locator('thead th').first(), 60)
    expect((await widthsOf(parameters))[0] - parameterBefore[0]).toBeGreaterThan(50)
    // 两个页面的表各记各的
    expect(await savedOf(page, 'materials.detail.parameters')).not.toBeNull()
    expect(JSON.parse((await savedOf(page, 'materials.detail.parameters'))!)).not.toEqual(JSON.parse((await savedOf(page, 'matching-runs.detail.rows'))!))
  })

  test('英文界面：这些页面上接了列宽拖拽的表，表头都是英文', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: testUser.email, password: testUser.password } })
    expect(response.ok(), 'login').toBe(true)
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await context.newPage()
    // 页面上看得见的表头至少这么多条，而且没有中文、没有没填的占位符
    const checked: Record<string, number> = {}
    const headers = async (label: string, minimum = 3) => {
      await expect(page.locator(`main ${HEADERS}`).first(), `${label}：页面上有接了列宽拖拽的表`).toBeVisible()
      // 下拉里的选项是数据（行的位号与描述）或各种语言用自己的文字写的名字，不采集
      checked[label] = (await expectEnglish(page, label, { text: HEADERS, attributes: [], notWithin: 'select' }, minimum)).length
    }
    // 这一页的表跟着库里的数据走（没有数据时整张表不画）：有表就查，没有就记一笔
    const headersIfAny = async (label: string) => {
      await page.waitForLoadState('networkidle')
      if (await page.locator(`main [data-resizable-table] thead th`).count() === 0) {
        checked[label] = 0
        return
      }
      await headers(label, 0)
    }

    // BOM 详情：五个页签各看一遍（页签按英文的名字点）
    await page.goto(`${serverURL}/bom/${seed.bomFileId}`)
    await expect(page.getByRole('tab', { name: 'Raw rows' })).toHaveAttribute('aria-selected', 'true')
    await headers('BOM_RAW', 6)
    for (const [name, label] of [
      ['Normalized', 'BOM_NORMALIZED'],
      ['Candidates', 'BOM_CANDIDATES'],
      ['Reviews', 'BOM_REVIEWS'],
      ['Audit', 'BOM_AUDIT'],
    ] as const) {
      await page.getByRole('tab', { name }).click()
      await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
      await headers(label, 4)
    }
    await page.goto(`${serverURL}/review/${seed.bomFileId}`)
    await expect(page.locator(CANDIDATES)).toBeVisible()
    await headers('REVIEW', 11)
    await page.goto(`${serverURL}/matching-runs/${seed.runId}`)
    await expect(page.locator(RUN_ROWS)).toBeVisible()
    await headers('RUN_DETAIL', 13)
    await page.goto(`${serverURL}/materials/${seed.pricedMaterialId}`)
    await expect(page.locator(PARAMETERS)).toBeVisible()
    await headers('MATERIAL_DETAIL', 5)
    await page.goto(`${serverURL}/account/security`)
    await headers('ACCOUNT_SECURITY', 3)
    // 下面这些页面的表跟着库里的数据走
    await page.goto(`${serverURL}/materials/governance`)
    await headersIfAny('GOVERNANCE_QUALITY')
    await page.goto(`${serverURL}/materials/governance?tab=taxonomy`)
    await headersIfAny('GOVERNANCE_TAXONOMY')
    for (const tab of ['operations', 'quality', 'reviewers', 'deliveries', 'truth']) {
      await page.goto(`${serverURL}/reports?tab=${tab}`)
      await headersIfAny(`REPORTS_${tab.toUpperCase()}`)
    }
    await page.goto(`${serverURL}/bom-import`)
    await headersIfAny('BOM_IMPORT_JOBS')
    await page.goto(`${serverURL}/account/api-usage`)
    await headersIfAny('API_USAGE')
    await page.goto(`${serverURL}/quotations`)
    await headersIfAny('QUOTATIONS')
    test.info().annotations.push({ type: 'header-counts', description: JSON.stringify(checked) })
    // 跟着数据走的那些页面上，开发库的副本里此刻都有表；一张都查不到说明库里的数据变了，这一段等于没验
    expect(Object.values(checked).filter((count) => count === 0), JSON.stringify(checked)).toEqual([])
    expect(Object.values(checked).reduce((total, count) => total + count, 0)).toBeGreaterThan(120)
  })
})
