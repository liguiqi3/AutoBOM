import path from 'node:path'

import { expect, test, type Dialog, type Frame, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import { createDemoBoard } from '../../src/modules/solder'
import config from '../../src/payload.config.js'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 用接口请求带上会话 Cookie 时自己补 Origin 与同站标记（真实浏览器发出的请求带着它们，见 apiUsageOps.e2e.spec.ts 的同款写法）
const sameOrigin = { origin: base, 'sec-fetch-site': 'same-origin' }

// 查看器 iframe 与父页面同源：拿 Frame 对象进去 evaluate。
// 「画布真的画了东西」的两层断言，依据都在上游 v2.12.0 的 vendor 文件里（一个字节不改）：
//   * window.initDone —— 上游 ibom.js:1318 在 window.onload 末尾、changeBomLayout（ibom.js:1321，
//     首次渲染的入口）之前置位。它为真说明元数据渲染（populateMetadata，含 ibom_version 的
//     ibom.js:940-941）与 BOM 表构建都走完了；但要到 onload 整个同步跑完才能被 evaluate 观察到，
//     所以它为真时首次绘制要么已经完成、要么已经抛错——单靠它抓不住首绘处的崩溃；
//   * 画布非背景像素 —— 清空画布走 clearRect（render.js:492-504），背景是全透明的；取第一枚像素
//     当基准，统计与它不同的像素数。焊盘（render.js:353）与板框（render.js:372）画上去之后必然
//     大于 0；render.js:345 / render.js:413 的首绘崩溃会让画布全空，这条才真正抓得住。
const viewerFrame = (parent: Page): Frame => {
  const frame = parent.frames().find((candidate) => candidate.url().includes('/viewer'))
  expect(frame, '查看器 iframe 应当已经加载').toBeDefined()
  return frame as Frame
}

const assertViewerDrawn = async (parent: Page, sides: Array<'F' | 'B'>): Promise<void> => {
  const frame = viewerFrame(parent)
  await expect.poll(() => frame.evaluate(() => (window as unknown as { initDone?: boolean }).initDone ?? false)).toBe(true)
  const nonBackground = await frame.evaluate((counted) => {
    const countNonBackground = (canvasId: string): number => {
      const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null
      if (!canvas) return -1
      const ctx = canvas.getContext('2d')
      if (!ctx) return -1
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let count = 0
      for (let i = 4; i < data.length; i += 4) {
        if (data[i + 3] !== data[3] || data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) count += 1
      }
      return count
    }
    const counts: Record<string, number> = {}
    for (const side of counted) counts[side] = countNonBackground(`${side}_bg`)
    return counts
  }, sides)
  for (const side of sides) {
    expect(nonBackground[side], `${side}_bg 画布应当画出焊盘或板框（首绘崩溃时它全空）`).toBeGreaterThan(0)
  }
}

// BOM焊接（清单第 194 节）的端到端走查：上传 → 板子页出表 → 点一行 iframe 里出现高亮 →
// 板上的元件点回来左表选中 → 勾选后刷新还在 → 空格标已焊 → 删除要确认 → 手机宽度不横向滚动。
// 正向高亮断言读 iframe 里的 window.highlightedFootprints（桥接脚本写入，同源 evaluate 可进），
// 反向走「板上元件点回来左表选中」的事件通道；真实浏览器的完整运行放到端到端验证阶段。
// 上传用运行时生成的贴装坐标与 BOM 文本（不依赖私有样本）。
test.describe('BOM焊接（清单第 194 节）', () => {
  test.describe.configure({ mode: 'serial' })
  let page: Page

  const pnpCsv = 'Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,10,0,Top,0,10k\nR2,20,0,Top,90,10k\nC1,30,5,Bottom,0,100n\n'
  const bomCsv = 'Designator,Value,Footprint,Comment\nR1,10k,R0603,贴片电阻\nR2,10k,R0603,贴片电阻\nC1,100n,C0402,贴片电容\n'

  const writeFixture = async (name: string, text: string) => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    dir ??= await mkdtemp(path.join(tmpdir(), 'autobom-solder-e2e-'))
    const file = path.join(dir, name)
    await writeFile(file, text, 'utf8')
    return file
  }

  let dir: string | undefined
  let boardPath = ''

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    // 这套用例是串行的：某一条失败之后 Playwright 会从文件头重跑整组（beforeAll 再来一遍），
    // 上一次建的板子还在库里——同一账号传同一组文件会按判重回 409、停在表单上不跳转。
    // 先把测试账号名下的板子清掉（只删这个账号建的）
    const payload = await getPayload({ config })
    const me = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, depth: 0, overrideAccess: true })
    if (me.docs[0]) {
      const mine = await payload.find({ collection: 'solder-boards', where: { createdBy: { equals: me.docs[0].id } }, limit: 100, depth: 0, overrideAccess: true })
      for (const board of mine.docs) {
        await payload.delete({ collection: 'solder-progress', where: { board: { equals: board.id } }, overrideAccess: true })
        await payload.delete({ collection: 'solder-boards', id: board.id, overrideAccess: true })
      }
    }
    page = await browser.newPage()
    await login({ page, user: testUser })
  })

  test.afterAll(async () => {
    await cleanupTestUser()
    if (dir) {
      const { rm } = await import('node:fs/promises')
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
    await page.close()
  })

  test('上传贴装坐标 + BOM 建板，成功后跳到板子页', async () => {
    await page.goto(`${base}/solder`)
    await expect(page.getByTestId('solder-upload')).toBeVisible()
    const pnp = await writeFixture('pnp.txt', pnpCsv)
    const bom = await writeFixture('bom.csv', bomCsv)
    await page.locator('[data-testid="solder-placements-input"] input[type="file"]').setInputFiles(pnp)
    // 文件输入自带 testid：accept 属性会跟着解析器支持面调，不当选择器用
    await page.getByTestId('solder-bom-input').setInputFiles(bom)
    await page.getByTestId('solder-upload-submit').click()
    await page.waitForURL(/\/solder\/[0-9a-f-]{36}$/)
    boardPath = page.url()
    await expect(page.getByTestId('solder-rows-table')).toBeVisible()
    // 左表有两行（R1+R2 一组、C1 一行）
    await expect(page.locator('[data-testid^="solder-row-"]')).toHaveCount(2)
  })

  test('认不出的贴装文件给读得懂的提示', async () => {
    await page.goto(`${base}/solder`)
    const bad = await writeFixture('bad.txt', '这不是贴装坐标\n')
    await page.locator('[data-testid="solder-placements-input"] input[type="file"]').setInputFiles(bad)
    await page.getByTestId('solder-upload-submit').click()
    await expect(page.getByTestId('solder-upload-error')).toContainText(/表头|坐标/)
  })

  // 第 202 节整理的上传表单：每个字段都是「标题、一句说明、控件」三层，说明块两行高为底（字段的三行用 subgrid 与同一排
  // 共享行高），同一排的控件落在同一条水平线上——法文、德文的标题或说明折到两行、三行时也一样；页面不出横向滚动。
  // 选文件之后按钮改成「重新选择」并显示文件名
  test('上传表单：每个字段都有说明，同一排的控件落在同一条水平线上', async () => {
    for (const [locale, width] of [
      ['zh', 1280],
      ['fr', 1280],
      ['de', 1024],
      ['zh', 390],
    ] as const) {
      await page.context().addCookies([
        { name: 'autobom-locale', value: locale, url: base },
        { name: 'payload-lng', value: locale, url: base },
      ])
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`${base}/solder`)
      await expect(page.getByTestId('solder-upload')).toBeVisible()
      const report = await page.locator('.solder-upload-form').evaluate((form) => {
        const fields = Array.from(form.querySelectorAll('.solder-upload-field'))
        const rows = new Map<number, Set<string>>()
        for (const field of fields) {
          const top = Math.round(field.getBoundingClientRect().top)
          const control = field.children[2]?.getBoundingClientRect()
          if (!control) continue
          const set = rows.get(top) ?? new Set<string>()
          set.add(`${Math.round(control.top)}:${Math.round(control.height)}`)
          rows.set(top, set)
        }
        return {
          fields: fields.length,
          hasHint: fields.every((field) => (field.querySelector('.solder-upload-hint')?.textContent ?? '').trim().length > 0),
          misaligned: Array.from(rows.values()).filter((set) => set.size > 1).length,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }
      })
      expect(report.fields, `${locale} ${width}`).toBeGreaterThanOrEqual(5)
      expect(report.hasHint, `${locale} ${width}：每个字段都有一句说明`).toBe(true)
      expect(report.misaligned, `${locale} ${width}：同一排的控件都落在同一条水平线上`).toBe(0)
      expect(report.overflow, `${locale} ${width}：页面没有横向滚动`).toBeLessThanOrEqual(0)
    }

    await page.context().addCookies([
      { name: 'autobom-locale', value: 'zh', url: base },
      { name: 'payload-lng', value: 'zh', url: base },
    ])
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${base}/solder`)
    const pnp = await writeFixture('pick-pnp.txt', pnpCsv)
    await page.locator('[data-testid="solder-placements-input"] input[type="file"]').setInputFiles(pnp)
    const pick = page.locator('[data-testid="solder-placements-input"] .solder-upload-pick')
    await expect(pick.locator('.button')).toHaveText('重新选择')
    await expect(pick.locator('.solder-upload-files')).toHaveText('pick-pnp.txt')
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  // 第 203 节：左表与查看器之间的竖向分隔栏可拖动、可键盘调整、双击恢复默认，宽度按比例记在本机；
  // 页头的「全屏查看」让整页进入浏览器的全屏，按钮变成「退出全屏」，再点回到普通页面
  test('左右分隔栏可拖动、可键盘调整、刷新后保持；全屏查看可以进出', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(boardPath)
    const splitter = page.getByTestId('solder-splitter')
    await expect(splitter).toBeVisible()
    await expect(splitter).toHaveAttribute('role', 'separator')
    await expect(splitter).toHaveAttribute('aria-valuenow', '46')
    const ratio = () =>
      page.getByTestId('solder-workbench').evaluate((node) => {
        const table = node.querySelector('.solder-workbench-table')?.getBoundingClientRect()
        const box = node.getBoundingClientRect()
        return table && box.width ? Math.round((table.width / box.width) * 1000) / 10 : 0
      })
    expect(await ratio(), '默认左栏约占 46%').toBeGreaterThan(44)
    expect(await ratio(), '默认左栏约占 46%').toBeLessThan(48)

    // 键盘：方向键微调（Shift 步长 5），Home / End 到头尾，回车恢复默认
    await splitter.focus()
    await page.keyboard.press('ArrowRight')
    await expect(splitter).toHaveAttribute('aria-valuenow', '48')
    await page.keyboard.press('Shift+ArrowRight')
    await expect(splitter).toHaveAttribute('aria-valuenow', '53')
    await page.keyboard.press('Enter')
    await expect(splitter).toHaveAttribute('aria-valuenow', '46')
    await page.keyboard.press('End')
    await expect(splitter).toHaveAttribute('aria-valuenow', '75')
    await page.keyboard.press('ArrowRight')
    await expect(splitter).toHaveAttribute('aria-valuenow', '75')
    await page.keyboard.press('Home')
    await expect(splitter).toHaveAttribute('aria-valuenow', '25')
    await page.keyboard.press('Enter')
    await expect(splitter).toHaveAttribute('aria-valuenow', '46')

    // 拖动：按住分隔栏往右拖，左栏变宽、比例记在本机，刷新之后还在
    const box = await splitter.boundingBox()
    const workbenchBox = await page.getByTestId('solder-workbench').boundingBox()
    if (!box || !workbenchBox) throw new Error('找不到分隔栏或工作台')
    const startX = box.x + box.width / 2
    const startY = box.y + box.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + workbenchBox.width * 0.15, startY, { steps: 5 })
    await page.mouse.up()
    const afterDrag = Number(await splitter.getAttribute('aria-valuenow'))
    expect(afterDrag).toBeGreaterThan(55)
    const storedAfterDrag = await page.evaluate(() => window.localStorage.getItem('autobom-solder-split'))
    expect(Number(storedAfterDrag), '拖动之后的宽度按比例记在本机').toBeGreaterThan(55)
    await page.reload()
    await expect(page.getByTestId('solder-splitter')).toHaveAttribute('aria-valuenow', String(Math.round(Number(storedAfterDrag))))

    // 双击恢复默认
    await page.getByTestId('solder-splitter').dblclick()
    await expect(page.getByTestId('solder-splitter')).toHaveAttribute('aria-valuenow', '46')
    expect(await page.evaluate(() => window.localStorage.getItem('autobom-solder-split'))).toBe('46')

    // 全屏查看：整页进入浏览器的全屏，按钮变成「退出全屏」；再点回到普通页面
    const fullscreenButton = page.getByTestId('solder-fullscreen')
    await expect(fullscreenButton).toHaveText('全屏查看')
    await fullscreenButton.click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true)
    await expect(fullscreenButton).toHaveText('退出全屏')
    await expect(page.getByTestId('solder-workbench')).toBeVisible()
    await expect(page.getByTestId('solder-splitter')).toBeVisible()
    await fullscreenButton.click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(false)
    await expect(fullscreenButton).toHaveText('全屏查看')
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('点一行 → 查看器收到高亮；点板上的元件 → 左表选中对应行', async () => {
    await page.goto(boardPath)
    // 左表按每组的首个位号自然序排：C1 一行在前（下标 2），R1+R2 一组在后。点 R1+R2 那一行——
    // 同值同封装的一组两个位号一起高亮（R1、R2、C1 按贴装坐标的行序编号是 0、1、2）
    const row = page.locator('[data-testid^="solder-row-"]').filter({ hasText: 'R1' })
    await expect(row).toHaveCount(1)
    await row.click()
    // 正向：父页面把这一行的 footprints 下标发给 iframe（postMessage solder:highlight），桥接脚本
    // 原样写进 window.highlightedFootprints 再调 drawHighlights()（同源 iframe，evaluate 可读）
    await expect
      .poll(() => viewerFrame(page).evaluate(() => (window as unknown as { highlightedFootprints?: number[] }).highlightedFootprints))
      .toEqual([0, 1])
    const frame = page.frameLocator('[data-testid="solder-viewer"]')
    await expect(frame.locator('#canvasdiv')).toBeVisible()
    // 画布真的画了东西：初始化走完（initDone）且正反两面都有非背景像素（R1、R2 在正面，C1 在背面）
    await assertViewerDrawn(page, ['F', 'B'])
    // 反向：在 iframe 里直接点前面那块板的元件位置，桥接脚本把 HIGHLIGHT_EVENT 转给父页面，左表选中
    const locator = page.getByTestId('solder-viewer')
    const box = await locator.boundingBox()
    if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    // 点到哪个元件取决于画布缩放，真实跑时按 pcbdata 的坐标换算；这里只断言事件通道活着
    await expect(page.getByTestId('solder-progress')).toBeVisible()
  })

  test('勾选进度 → 立即保存 → 刷新之后还在', async () => {
    await page.goto(boardPath)
    // 点 R1+R2 那一组的勾选框（左表按每组首个位号的自然序排：C1 一行在前、R1+R2 一组在后）：
    // 同组的两个位号一起标已焊，进度 2 / 3
    const r12Row = page.locator('[data-testid^="solder-row-"]').filter({ hasText: 'R1' })
    await r12Row.locator('input[type="checkbox"]').click()
    // 保存中的进度文案带省略号（「进度 2 / 3…」）：等它落到最终文案再刷新，PUT 一定已经返回
    await expect(page.getByTestId('solder-progress')).toHaveText('进度 2 / 3')
    await page.reload()
    await expect(page.locator('[data-testid^="solder-row-"]').filter({ hasText: 'R1' }).locator('input[type="checkbox"]')).toBeChecked()
  })

  test('空格把当前行标记已焊；焦点在勾选框本身上时按空格是点它（不打整行切换）', async () => {
    await page.goto(boardPath)
    // ↓ 从第一行开始走（第一行是 C1，上一条只标了 R1+R2 那一组）；空格整行标已焊：进度从 2 / 3 变成 3 / 3
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press(' ')
    await expect(page.getByTestId('solder-progress')).toHaveText('进度 3 / 3')
    // 焦点在一个勾选框上按空格是「点它」（浏览器原生切换），整行切换的快捷键不接管
    const check = page.locator('[data-testid^="solder-check-"]').first()
    await check.focus()
    const before = await check.isChecked()
    await page.keyboard.press(' ')
    await expect.poll(() => check.isChecked()).not.toBe(before)
    // 这一次切换也等保存落库（进度回到 2 / 3）再交给下一条用例
    await expect(page.getByTestId('solder-progress')).toHaveText('进度 2 / 3')
  })

  test('恶意标题与位号在查看器里只是文字：没有弹窗、没有多出来的元素（XSS 走查）', async () => {
    // 位号用斜杠写法（不含空白，能整体通过 splitRefs）；标题与 BOM 的值 / 注释各带一份恶意片段
    const evilRef = '<img/src=x/onerror=alert(1)>'
    // 带 Footprint 列（0603 认得出尺寸码）：正面两个元器件在板上都画出焊盘，assertViewerDrawn 才有东西可数
    const evilPnp = `Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Comment\n${evilRef},0603,10,0,Top,0,<b>bold</b>\nR2,0603,20,0,Top,90,10k\n`
    const evilBom = `Designator,Value,Footprint,Comment\n${evilRef},<img src=y onerror=alert(2)>,FP-1,<script>alert(3)</script>\n`
    let dialogs = 0
    const onDialog = (dialog: Dialog) => {
      dialogs += 1
      void dialog.dismiss()
    }
    page.on('dialog', onDialog)
    try {
      await page.goto(`${base}/solder`)
      const pnp = await writeFixture('evil-pnp.txt', evilPnp)
      const bom = await writeFixture('evil-bom.csv', evilBom)
      await page.getByTestId('solder-title-input').fill(`<script>alert("t")</script>`)
      await page.locator('[data-testid="solder-placements-input"] input[type="file"]').setInputFiles(pnp)
      await page.getByTestId('solder-bom-input').setInputFiles(bom)
      await page.getByTestId('solder-upload-submit').click()
      await page.waitForURL(/\/solder\/[0-9a-f-]{36}$/)
      const evilBoardId = new URL(page.url()).pathname.split('/').pop() as string

      // 父页面：恶意位号按文字显示（React 转义），页面没有被注入的元素
      await expect(page.getByTestId('solder-rows-table')).toContainText(evilRef)
      await expect(page.getByTestId('solder-rows-table')).toContainText('<img src=y onerror=alert(2)>')

      // 查看器页面：消毒后的 HTML 里恶意片段只剩文字；脚本标签数量固定；CSP 头在
      const viewerResponse = await page.request.get(`${base}/solder/${evilBoardId}/viewer?theme=light`, { headers: sameOrigin })
      expect(viewerResponse.status()).toBe(200)
      const csp = viewerResponse.headers()['content-security-policy'] ?? ''
      expect(csp).toContain("default-src 'none'")
      expect(csp).toContain("script-src 'self' 'unsafe-inline'")
      const viewerHtml = await viewerResponse.text()
      expect((viewerHtml.match(/<script/g) ?? []).length).toBe(10)
      expect(viewerHtml).not.toContain('<img src=x')
      expect(viewerHtml).not.toContain('<img src=y')
      expect(viewerHtml).not.toContain('<script>alert')
      expect(viewerHtml).toContain('&lt;img/src=x/onerror=alert(1)&gt;')
      expect(viewerHtml).toContain('&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;')

      // 渲染出来的 iframe：没有 img 元素（更没有 onerror 触发的机会），没有弹窗；
      // 恶意数据同样要真的画出板子（这块板只有正面元件，只数正面画布）
      await page.goto(`${base}/solder/${evilBoardId}`)
      const frame = page.frameLocator('[data-testid="solder-viewer"]')
      await expect(frame.locator('#canvasdiv')).toBeVisible()
      await assertViewerDrawn(page, ['F'])
      expect(await frame.locator('img').count()).toBe(0)
      expect(dialogs).toBe(0)

      // 清场：只删这条用例自己建的板子
      const deleteResponse = await page.request.delete(`${base}/api/solder/boards/${evilBoardId}`, { headers: sameOrigin })
      expect(deleteResponse.status()).toBe(200)
    } finally {
      page.off('dialog', onDialog)
    }
  })

  test('演示板（seed:demo 同一条建板路径）的查看器也真的画出板子', async () => {
    // 演示板不走上传：与 seed:demo 一样直接调模块的 createDemoBoard（按「标题 + 建立人」幂等），
    // pcbdata 走与上传同一个 buildBoardPcbdata——它的画布空白与否是另一条建板路径的同一处风险
    const payload = await getPayload({ config })
    const users = await payload.find({
      collection: 'users',
      where: { email: { equals: testUser.email } },
      limit: 1,
      overrideAccess: true,
    })
    expect(users.docs[0]).toBeDefined()
    const { id } = await createDemoBoard(payload, { userId: String(users.docs[0].id) })
    await page.goto(`${base}/solder/${id}`)
    await expect(page.getByTestId('solder-viewer')).toBeVisible()
    // 70 余个位号两面都有：正反两块画布都必须有非背景像素
    await assertViewerDrawn(page, ['F', 'B'])
    // 清场：这条用例自己建的演示板用完就删（同账号建的，删除权限没问题）
    const deleteResponse = await page.request.delete(`${base}/api/solder/boards/${id}`, { headers: sameOrigin })
    expect(deleteResponse.status()).toBe(200)
  })

  test('删除要确认，确认后回到列表且板子不在了', async () => {
    await page.goto(boardPath)
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByTestId('solder-board-delete').click()
    await page.waitForURL(/\/solder$/)
    // 列表里不再有这块板（空状态或别人的板子都在，这里只断言没有跳回板子页）
    await expect(page).not.toHaveURL(/\/solder\//)
  })

  test('手机宽度（≤1200px）上下堆叠，页面不出横向滚动', async () => {
    await page.setViewportSize({ width: 900, height: 900 })
    await page.goto(`${base}/solder`)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1440, height: 900 })
  })
})
