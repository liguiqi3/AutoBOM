import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { getDbPool } from '../../src/lib/db/pool'
import { deleteObject } from '../../src/lib/storage/objectStorage'
import { runMatchingForBomFile } from '../../src/modules/matching'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

type BatchResult = { success?: boolean; changed?: string[]; skipped?: string[]; needsReason?: string[]; needsChoice?: string[] }
type BulkResult = { success?: boolean; confirmed?: number; matchingRunId?: string; needsReason?: number; needsChoice?: number }

// 并列候选（路线图第一组「并列候选时降置信」）端到端：
// 1. 真实匹配运行之后，运行详情单独计「首选并列的行」，逐行的首选带标记；
// 2. 复核台有「并列」视图与行上的标记；选中后对照表列出同分的候选在哪一项参数上不同，照着挑一只，这一行离开视图；
// 3. 勾选后批量「确认首选候选」与一键「确认全部首选候选」都不动并列的行：确认框里先说明，执行后说清留下几行并给出「并列」视图的入口；
//    BOM 详情页的一键确认同样留着并列的行；
// 4. 英文界面文案齐全（带数量的句子在数量为 1 时用单数）；
// 5. 升级之前完成的匹配运行没有记录并列的行数：运行详情显示成「—」，不显示成 0。
// 用例自建的账号、客户、规则版本、物料、BOM 与文件按 ID 清理。
// 匹配显式用本用例的规则版本与系统默认策略：四行里两行并列（公差不同的电阻、本体与别名指向的另一只料），对照两行（不同厂家的同规格电容、单候选的集成电路）
test.describe('并列候选：降置信与批量确认时跳过', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const email = `e2e-tie-${marker}@autobom.test`
  const label = `e2e-bom-tie-${marker}.xlsx`
  const ids = { customer: '', engineer: '', stored: '', ruleVersion: '', bom: '', run: '', rowTied: '', rowSameSpec: '', rowSingle: '', rowAlias: '', materialF: '', materialJ: '' }
  const materialIds: string[] = []
  let payload: Payload
  const settled = { timeout: 30_000 }

  const session = async (browser: Browser, locale?: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    if (locale) await context.addCookies([{ name: 'autobom-locale', value: locale, url: serverURL }])
    return context
  }

  test.beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `E2E 并列候选客户 ${marker}`, code: `E2E-TIE-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    ids.engineer = String(
      (
        await payload.create({
          collection: 'users',
          data: { email, username: `e2e-tie-${marker}`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
          overrideAccess: true,
        })
      ).id,
    )

    // 规则版本：发布但不让它成为别的用例采样到的默认版本（发布要有分类规则、封装规则与参数算子，各补一条用不上的）
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `e2e-tie-${marker}`, status: 'draft', hash: `e2e-tie-${marker}` }, overrideAccess: true })).id)
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `分立 ${marker}`, priority: 10, conditions: { keyword: '分立占位' }, outputs: { category: '分立' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({ collection: 'package-rules', data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [], priority: 100, enabled: true }, overrideAccess: true })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `res ${marker}`, targetField: '阻值标准化', pattern: '(\\d+R)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.ruleVersion)

    const makeMaterial = async (data: Record<string, unknown>) => {
      const id = String((await payload.create({ collection: 'materials', data: { lifecycleStatus: 'active', isActive: true, ...data } as never, overrideAccess: true })).id)
      materialIds.push(id)
      return id
    }
    // 参数取 331R / 0.25W 与 313nF / 53V：与别的用例文件用的组合都不同，并行时不会互相进对方的参数候选
    // 两只公差不同的电阻（同分、规格不同）：库里序靠前的排第一
    for (const [suffix, tolerance, order] of [
      ['F', 'F', 1],
      ['J', 'J', 2],
    ] as const) {
      const id = await makeMaterial({
        materialCode: `E2E-TIE-R${suffix}-${marker}`,
        normalizedName: `贴片电阻 331Ω ${suffix}`,
        manufacturerPN: `${marker}-PN-R${suffix}`,
        manufacturer: '示例电子',
        category: '电阻',
        defaultPackage: '0603',
        libraryOrder: order,
      })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电阻', package: '0603', resistance: '331R', tolerance, power: '0.25W' }, overrideAccess: true })
      if (suffix === 'F') ids.materialF = id
      else ids.materialJ = id
    }
    // 两只不同厂家的同规格电容（同分、规格一样）
    for (const [suffix, brand] of [
      ['1', '甲'],
      ['2', '乙'],
    ] as const) {
      const id = await makeMaterial({
        materialCode: `E2E-TIE-C${suffix}-${marker}`,
        normalizedName: `贴片电容 313nF 53V 0603 ${suffix}`,
        manufacturerPN: `${marker}-PN-C${suffix}`,
        manufacturer: brand,
        category: '电容',
        defaultPackage: '0603',
      })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电容', package: '0603', capacitance: '313nF', voltage: '53V' }, overrideAccess: true })
    }
    // 一只只有料号的集成电路（单候选的行）
    await makeMaterial({ materialCode: `E2E-TIE-U-${marker}`, normalizedName: '运算放大器', manufacturerPN: `${marker}-PN-U`, category: '集成电路', defaultPackage: 'SOP-8' })
    // 本体的料号，与别名库里记着同一个料号的另一只料（并列）
    await makeMaterial({ materialCode: `E2E-TIE-OWN-${marker}`, normalizedName: '贴片电阻 0Ω', manufacturerPN: `${marker}-PN-OWN`, category: '电阻', defaultPackage: '0603', libraryOrder: 1 })
    const alternate = await makeMaterial({ materialCode: `E2E-TIE-ALT-${marker}`, normalizedName: '贴片电阻 0Ω（替代）', manufacturerPN: `${marker}-PN-ALT`, category: '电阻', defaultPackage: '0603' })
    await payload.create({ collection: 'material-aliases', data: { material: alternate, aliasType: 'customerPN', aliasValue: `${marker}-PN-OWN` }, overrideAccess: true })

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: label, originalFilename: label, size: 64, sha256: `e2e-tie-${marker}`, storageKey: `e2e/tie-${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: label, hash: `e2e-tie-${marker}`, parseStatus: 'parsed', rowCount: 4 },
      overrideAccess: true,
    })
    ids.bom = String(bom.id)
    const makeRow = async (rowNo: number, data: Record<string, unknown>) =>
      String(
        (
          await payload.create({
            collection: 'bom-rows',
            data: { bomFile: ids.bom, customer: ids.customer, rowNo, rawData: data, currentStatus: 'parsed', ...data } as never,
            overrideAccess: true,
          })
        ).id,
      )
    // 四行：并列（公差不同的电阻）、同规格（两个厂家的电容）、单候选（料号精确命中）、并列（本体与别名）
    ids.rowTied = await makeRow(1, {
      refdes: 'R1',
      packageRaw: '0603',
      description: '贴片电阻 331Ω 0603',
      normalizedData: { parameterHints: { category: '电阻', package: '0603', resistance: '331R', power: '0.25W' } },
    })
    ids.rowSameSpec = await makeRow(2, {
      refdes: 'C1',
      packageRaw: '0603',
      description: '贴片电容 313nF 53V 0603',
      normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '313nF', voltage: '53V' } },
    })
    ids.rowSingle = await makeRow(3, { refdes: 'U1', manufacturerPN: `${marker}-PN-U`, description: '运算放大器' })
    ids.rowAlias = await makeRow(4, { refdes: 'R2', manufacturerPN: `${marker}-PN-OWN`, description: '贴片电阻 0Ω' })

    const outcome = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.customer, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default' })
    ids.run = outcome.matchingRunId
    // 导入 Worker 在匹配完成后把 BOM 置回 completed；这里直接调的匹配入口，自己补上
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'completed' }, overrideAccess: true })
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const boms = [ids.bom].filter(Boolean)
    const storedIds = [ids.stored].filter(Boolean)
    // 存储对象先删（网络调用）；只删本用例自己的文件记录对应的对象
    if (storedIds.length > 0) {
      const objects = (await pool.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])).rows
      for (const object of objects) await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
    }
    // 只删本用例自建的记录，一律按查出来的 ID；先删被引用的 BOM，再删它引用的原始文件（外键不带级联）
    if (boms.length > 0) {
      const rows = (await pool.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [boms])).rows.map((row) => row.id)
      const runs = (await pool.query<{ id: string }>('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [boms])).rows.map((row) => row.id)
      if (rows.length > 0) {
        await pool.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      }
      if (runs.length > 0) {
        await pool.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runs])
        await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      }
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [boms])
    }
    if (storedIds.length > 0) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
    const users = [ids.engineer].filter(Boolean)
    const targets = [...users, ids.customer, ...boms, ...materialIds, ids.ruleVersion].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users])
    if (materialIds.length > 0) {
      await pool.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [materialIds])
      await pool.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [materialIds])
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    }
    if (ids.ruleVersion) {
      await pool.query('DELETE FROM classification_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
      await pool.query('DELETE FROM package_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
      await pool.query('DELETE FROM regex_patterns WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
      await pool.query('DELETE FROM rule_versions WHERE id = $1::uuid', [ids.ruleVersion])
    }
    if (ids.customer) await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  // 空列表的占位行不算数据行
  const rowsOf = (page: Page) => page.locator('.rw-table tbody tr:not(.rw-empty-row)')
  // 按位号找行：只认位号那一格（单元格里第一个 mono）文字完全相等的。不能按「整行的文字包含」找：已确认的行会多出物料编码等文字，
  // 夹具的标记又是随机的，偶尔会让别的行也被算进来（2026-12-15 的一轮全量模拟里「R1」就同时匹配到了两行）
  const rowByRefdes = (page: Page, refdes: string) =>
    rowsOf(page).filter({ has: page.locator('td > span.mono').filter({ hasText: new RegExp(`^${refdes}$`) }) })
  const head = (page: Page) => page.locator('.rw-detail-head')
  // 服务端先出 HTML、客户端随后才接管：快捷键要等接管完成才会响应。点一下第二行、看它变成选中状态，再把选中放回第一行
  const ready = async (page: Page) => {
    await rowsOf(page).nth(1).click()
    await expect(rowsOf(page).nth(1)).toHaveClass(/is-active/, settled)
    await rowsOf(page).nth(0).click()
    await expect(rowsOf(page).nth(0)).toHaveClass(/is-active/, settled)
  }
  const reviewPost = (page: Page, rowId: string) => page.waitForResponse((response) => response.url().endsWith(`/api/bom-rows/${rowId}/review`) && response.request().method() === 'POST')
  // 勾选几行的批量接口是 review-batch；一键确认全部首选候选是 review-bulk
  const batchPost = (page: Page) => page.waitForResponse((response) => response.url().endsWith(`/api/bom/${ids.bom}/review-batch`) && response.request().method() === 'POST')
  const bulkPost = (page: Page) => page.waitForResponse((response) => response.url().endsWith(`/api/bom/${ids.bom}/review-bulk`) && response.request().method() === 'POST')
  // 候选表不横向溢出：来源列加了并列标记之后，操作列的确认按钮仍要放得下（默认 1280 宽的窗口里六种语言都要放得下）。
  // 溢出时把每一列的宽度写进断言的说明里，看得出是哪一列撑宽的。另外量「来源列的标记有没有超出自己那一格」：
  // 来源列的宽度有上限，标记不折行时整表不会变宽，只是压到旁边的列上，只看整表的宽度发现不了
  // allowedOverflow：德文靠浏览器的自动断字折行才放得下，没有断字词典的浏览器里单词折不了，容许整表横向滚动（固定列宽下最多 48 像素）
  const candidatesFit = async (page: Page, label = 'the candidate table overflows its panel horizontally', allowedOverflow = 0) => {
    const measured = await page.locator('.rw-detail .table-wrap').filter({ has: page.locator('table.rw-candidates') }).evaluate((element) => {
      const table = element.querySelector('table.rw-candidates')
      const columns =
        table ?
          [...table.querySelectorAll('thead th')].map((th, index) => {
            const cells = [...table.querySelectorAll(`tbody tr td:nth-child(${index + 1})`)]
            return `${index + 1}:${th.textContent?.trim()}=${Math.max(...cells.map((cell) => Math.round(cell.getBoundingClientRect().width)))}`
          })
        : []
      // 来源列（第 7 列）里的标记右边缘超出所在格子的像素数
      const spill = table ?
        Math.max(
          0,
          ...[...table.querySelectorAll('tbody tr td:nth-child(7)')].flatMap((cell) =>
            [...cell.querySelectorAll('.source-chip, .status')].map((chip) => Math.round(chip.getBoundingClientRect().right - cell.getBoundingClientRect().right)),
          ),
        )
      : 0
      return { overflow: element.scrollWidth - element.clientWidth, spill, panel: element.clientWidth, table: Math.round(table?.getBoundingClientRect().width ?? 0), columns }
    })
    expect(measured.overflow, `${label} ${JSON.stringify(measured)}`).toBeLessThanOrEqual(allowedOverflow)
    expect(measured.spill, `${label}_SOURCE_CHIPS ${JSON.stringify(measured)}`).toBeLessThanOrEqual(allowedOverflow)
    return measured.overflow
  }
  // 行列表同样不横向溢出（多了一个「并列」标记与筛选）
  const listFits = async (page: Page) => {
    const overflow = await page.locator('.rw-list .table-wrap').filter({ has: page.locator('table.rw-table') }).evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(overflow, 'the row list overflows its panel horizontally').toBeLessThanOrEqual(0)
  }
  // 用登录态直接发接口请求，把一行重新打开（带上同站标记）
  const reopen = async (context: BrowserContext, rowId: string) => {
    const response = await context.request.post(`${serverURL}/api/bom-rows/${rowId}/review`, { data: { action: 'reopen' } })
    expect(response.status(), `reopen ${rowId}`).toBe(200)
  }
  // 只在这一行已经有了结论时才重新打开：整串跑时它可能被前面的用例确认掉，单独跑这一条时它还在待处理（重新打开会被拒，422）
  const reopenIfDecided = async (context: BrowserContext, rowId: string) => {
    const row = await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })
    if (row.currentStatus === 'confirmed' || row.currentStatus === 'rejected' || row.currentStatus === 'ignored') await reopen(context, rowId)
  }

  test('运行详情：并列的行数单独计，逐行的首选带标记，同分的一组置信降了一级', async ({ browser }) => {
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/matching-runs/${ids.run}`)
    const panel = page.getByTestId('run-confidence-panel')
    const tiedCard = panel.getByTestId('run-tied-rows')
    await expect(tiedCard.locator('.metric-value'), 'RUN_TIED_ROWS').toHaveText('2', settled)
    await expect(tiedCard).toContainText('首选并列的行')
    // 高 2（同规格的电容、单候选的集成电路）、中 2（并列的两行各降了一级）、低 0、并列 2。
    // 同一张网格里后面还有替代料的两张卡片（行数与客户的策略），只核对前面四张
    const levels = panel.locator('.metric-grid .card .metric-value')
    for (const [index, value] of ['2', '2', '0', '2'].entries()) await expect(levels.nth(index), `RUN_CONFIDENCE_${index}`).toHaveText(value)
    // 逐行：R1、R2 的首选带「并列」标记，置信是中；C1、U1 没有标记，置信是高
    const rowOf = (badge: ReturnType<Page['getByTestId']>) => badge.locator('xpath=ancestor::tr')
    const tied1 = page.getByTestId('run-top1-tied-1')
    await expect(tied1).toHaveText('并列', settled)
    await expect(rowOf(tied1)).toContainText('中置信')
    const tied4 = page.getByTestId('run-top1-tied-4')
    await expect(tied4).toHaveText('并列')
    await expect(rowOf(tied4)).toContainText('中置信')
    await expect(page.getByTestId('run-top1-tied-2')).toHaveCount(0)
    await expect(page.getByTestId('run-top1-tied-3')).toHaveCount(0)
    await expect(page.locator('td.run-detail-refdes[title="C1"]').locator('xpath=ancestor::tr')).toContainText('高置信')
    await lead.close()
  })

  test('复核台：并列的行有标记和「并列」视图；选中后列出候选在哪一项上不同，照着挑一只，这一行离开视图', async ({ browser }) => {
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(4, settled)
    await expect(page.getByTestId('rw-tied-badge')).toHaveCount(2, settled)
    // 同规格的两只电容、单候选的集成电路：不是并列
    await expect(rowByRefdes(page, 'C1').getByTestId('rw-tied-badge')).toHaveCount(0)
    await expect(rowByRefdes(page, 'U1').getByTestId('rw-tied-badge')).toHaveCount(0)

    // 「并列」视图：只列首选并列的两行
    const filter = page.getByTestId('rw-view-tied')
    await expect(filter, 'TIED_FILTER').toHaveText(/并列\s*2/)
    await filter.click()
    await expect(page).toHaveURL(/view=tied/, settled)
    await expect(rows).toHaveCount(2, settled)
    await expect(filter).toHaveClass(/active/, settled)
    await listFits(page)

    // 选中 R1：说明排第一只是因为同分时的先后顺序、一键确认不会动它；对照表只列取值不一样的那一项（公差），一只候选一行
    await ready(page)
    const resistor = rowByRefdes(page, 'R1')
    await expect(resistor).toHaveClass(/is-active/, settled)
    await expect(head(page)).toContainText('第 1 行')
    const callout = page.getByTestId('rw-tied-callout')
    await expect(callout).toContainText('排第一只是因为同分时的先后顺序', settled)
    await expect(callout).toContainText('「确认全部首选候选」不会自动确认这一行')
    const compare = page.getByTestId('rw-tied-specs')
    await expect(compare.locator('thead th')).toHaveText(['并列的候选在这些参数上不同：', '公差'])
    await expect(compare.locator('tbody tr')).toHaveCount(2)
    await expect(compare.locator('tbody tr').nth(0).locator('td').nth(1)).toHaveText('F')
    await expect(compare.locator('tbody tr').nth(1).locator('td').nth(1)).toHaveText('J')
    // 候选表：两只都带并列标记、都是中置信（高置信降了一级），依据里有并列这一条，括号里是同分的另一只
    await expect(page.getByTestId('rw-candidate-tied-1')).toHaveCount(1)
    await expect(page.getByTestId('rw-candidate-tied-2')).toHaveCount(1)
    const candidates = page.locator('.rw-candidates')
    await expect(candidates.locator('[data-testid="rw-confidence-medium"]')).toHaveCount(2)
    await expect(candidates.locator('[data-testid="rw-confidence-high"]')).toHaveCount(0)
    await expect(candidates.locator('.rw-candidate-name .rw-subline').first()).toContainText(`并列(E2E-TIE-RJ-${marker})`)
    await candidatesFit(page)

    // 按 2 挑第二只（公差 J）：是人做的选择，照常确认；这一行离开「并列」视图，记下选中的就是这一只
    const [picked] = await Promise.all([reviewPost(page, ids.rowTied), page.keyboard.press('2')])
    expect(picked.status()).toBe(200)
    await expect(rows).toHaveCount(1, settled)
    await expect(page.getByTestId('rw-view-tied')).toHaveText(/并列\s*1/, settled)
    const review = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: ids.rowTied } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
    const selected = review.docs[0]?.selectedMaterial as { id?: unknown } | string | undefined
    expect(typeof selected === 'object' && selected !== null ? String(selected.id) : String(selected ?? ''), 'PICKED_MATERIAL').toBe(ids.materialJ)
    await lead.close()
  })

  test('批量与一键确认：并列的行不动，确认框里先说明、执行后说清留下几行，并给出「并列」视图的入口', async ({ browser }) => {
    const lead = await session(browser)
    // 整串跑时 R1 已被上一条挑过：重新打开，让两行并列都留着；单独跑这一条时它还在待处理
    await reopenIfDecided(lead, ids.rowTied)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=all`)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(4, settled)
    await ready(page)

    // 勾选 R2（并列）、C1、U1：确认框先说明这一批里有 1 行的首选并列、不会被确认
    for (const refdes of ['R2', 'C1', 'U1']) await rowByRefdes(page, refdes).locator('input[type=checkbox]').check()
    await expect(page.locator('.rw-batchbar')).toContainText('已勾选 3 行')
    await page.locator('.rw-batchbar').getByRole('button', { name: '确认首选候选', exact: true }).click()
    const dialog = page.locator('dialog.rw-dialog[open]')
    await expect(dialog).toContainText('对 3 行执行「确认首选候选」？')
    await expect(dialog.getByTestId('rw-batch-tied-note')).toHaveText('这一批里有 1 行的首选并列，不会被确认：请在「并列」视图里逐行挑选。')
    const [batch] = await Promise.all([batchPost(page), dialog.getByRole('button', { name: '执行', exact: true }).click()])
    expect(batch.status()).toBe(200)
    const result = (await batch.json()) as BatchResult
    expect([...(result.changed ?? [])].sort(), 'BATCH_CHANGED').toEqual([ids.rowSameSpec, ids.rowSingle].sort())
    expect(result.needsChoice, 'BATCH_NEEDS_CHOICE').toEqual([ids.rowAlias])
    await expect(page.getByTestId('rw-tied-skipped')).toContainText('1 行的首选并列，没有自动确认', settled)
    // 客户没有要求替代料重点复核：没有「替代料没有确认」的那条提示
    await expect(page.getByTestId('rw-bulk-skipped')).toHaveCount(0)

    // 一键「确认全部首选候选」：剩下的两行都是并列，一行都不动，接口如实回报
    page.once('dialog', (confirm) => void confirm.accept())
    const [bulk] = await Promise.all([bulkPost(page), page.getByRole('button', { name: /^确认全部首选候选（2）$/ }).click()])
    expect(bulk.status()).toBe(200)
    expect((await bulk.json()) as BulkResult, 'BULK_RESULT').toMatchObject({ confirmed: 0, needsReason: 0, needsChoice: 2 })
    await expect(page.getByTestId('rw-tied-skipped')).toContainText('2 行的首选并列，没有自动确认', settled)
    // 提示里的入口直接进「并列」视图
    await page.getByTestId('rw-tied-show').click()
    await expect(page).toHaveURL(/view=tied/, settled)
    await expect(rows).toHaveCount(2, settled)
    await lead.close()
  })

  test('BOM 详情页：一键确认之后并列的行留着，提示里说清几行并给出「并列」视图的入口', async ({ browser }) => {
    const lead = await session(browser)
    await reopenIfDecided(lead, ids.rowTied)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/bom/${ids.bom}`)
    const bulkButton = page.getByRole('button', { name: /^确认全部首选候选（\d+）$/ })
    await expect(bulkButton).toBeVisible(settled)
    const shown = Number(((await bulkButton.textContent()) || '').replace(/\D+/g, '') || '0')
    // 整串跑时只剩两行并列（前一条把对照的两行确认掉了）；单独跑这一条时同规格的电容与单候选的集成电路还在待处理
    const others = shown - 2
    expect(others === 0 || others === 2, `OPEN_ROWS_BEFORE_BULK_${shown}`).toBe(true)
    page.once('dialog', (confirm) => void confirm.accept())
    const [bulk] = await Promise.all([bulkPost(page), bulkButton.click()])
    expect(bulk.status()).toBe(200)
    expect((await bulk.json()) as BulkResult, 'BOM_BULK_RESULT').toMatchObject({ confirmed: others, needsReason: 0, needsChoice: 2 })
    await expect(page.getByTestId('bom-bulk-skipped')).toContainText('2 行的首选并列，没有自动确认', settled)
    await page.getByTestId('bom-tied-show').click()
    await expect(page).toHaveURL(new RegExp(`/review/${ids.bom}\\?view=tied$`), settled)
    await expect(rowsOf(page)).toHaveCount(2, settled)
    await lead.close()
  })

  // 来源列加了并列标记之后，候选表不横向滚动：1280 宽的窗口里六种语言各量一遍，
  // 390 宽（手机）下中文、英文、德文再量一遍（那张表在手机上看不到封装、得分与置信三列）。
  // 德文在 1280 宽下靠自动断字折行；浏览器没有德文的断字词典时单词折不了，容许整表横向滚动 48 像素（手机宽度下标记不折行，照常放得下）
  test('候选表的来源列：并列的行在六种语言下整表放得下，不横向滚动；手机宽度下中文、英文与德文也放得下', async ({ browser }) => {
    const cases: Array<[string, number | null, number]> = [
      ['zh', null, 0],
      ['en', null, 0],
      ['ja', null, 0],
      ['fr', null, 0],
      ['ko', null, 0],
      ['de', null, 48],
      ['zh', 390, 0],
      ['en', 390, 0],
      ['de', 390, 0],
    ]
    for (const [locale, width, allowedOverflow] of cases) {
      const lead = await session(browser, locale)
      const page = await lead.newPage()
      if (width) await page.setViewportSize({ width, height: 844 })
      await page.goto(`${serverURL}/review/${ids.bom}?view=all`)
      await expect(rowsOf(page)).toHaveCount(4, settled)
      await rowByRefdes(page, 'R1').click()
      await expect(page.getByTestId('rw-tied-callout')).toBeVisible(settled)
      await expect(page.getByTestId('rw-candidate-tied-2')).toHaveCount(1)
      const overflow = await candidatesFit(page, `CANDIDATES_FIT_${locale.toUpperCase()}${width ? `_MOBILE_${width}` : ''}`, allowedOverflow)
      test.info().annotations.push({ type: 'layout', description: `${locale}${width ? ` at ${width}` : ''}: overflow ${overflow}px` })
      await lead.close()
    }
  })

  test('英文界面：标记、视图、对照表、确认框里的说明与执行后的提示都是英文，带数量的句子在数量为 1 时用单数', async ({ browser }) => {
    const lead = await session(browser, 'en')
    await reopenIfDecided(lead, ids.rowTied)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=tied`)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(2, settled)
    await expect(page.getByTestId('rw-view-tied')).toHaveText(/Tied\s*2/)
    await expect(page.locator('p.muted').filter({ hasText: /^\d+ records?$/ }), 'RW_RECORDS').toHaveText('2 records', settled)
    await listFits(page)

    await ready(page)
    const resistor = rowByRefdes(page, 'R1')
    await expect(resistor).toHaveClass(/is-active/, settled)
    await expect(resistor.getByTestId('rw-tied-badge')).toHaveText('Tied', settled)
    const callout = page.getByTestId('rw-tied-callout')
    await expect(callout).toContainText('leads only because of the order among same-score candidates', settled)
    await expect(callout).toContainText('skips this row')
    // 对照表的表头与取值；英文界面上的文字里没有中文（行描述、物料名与原始字段是数据，导出语言下拉里是各种语言自己的名字，不在采集范围里）
    const compare = page.getByTestId('rw-tied-specs')
    await expect(compare.locator('thead th')).toHaveText(['The tied candidates differ in these parameters:', 'Tolerance'])
    const chromeTexts = await expectEnglish(page, 'RW_TIED_EN', { text: '.rw-tied-callout, [data-testid="rw-view-tied"], [data-testid="rw-tied-badge"]', notWithin: 'details.rw-fields, .rw-candidates, .rw-table, .et-inline-select' }, 2)
    expect(chromeTexts, 'RW_TIED_EN_VIEW').toContain('Tied 2')
    await expect(page.getByTestId('rw-candidate-tied-1')).toHaveText('Tied')
    await expect(page.locator('.rw-candidates .rw-candidate-name .rw-subline').first(), 'RW_EVIDENCE_TIED').toContainText(/Evidence:.*Tied with candidates of a different spec/, settled)
    await expect(page.locator('.rw-candidates [data-testid="rw-confidence-medium"]').first(), 'RW_CONFIDENCE_LABEL').toHaveText('Medium confidence', settled)
    await candidatesFit(page, 'CANDIDATES_FIT_EN')

    // 别名指向的另一只料：没有可比的参数记录，提示改成对照料号、描述与封装
    const alias = rowByRefdes(page, 'R2')
    await alias.click()
    await expect(alias).toHaveClass(/is-active/, settled)
    await expect(page.getByTestId('rw-tied-callout')).toContainText('have no parameter records to compare', settled)
    await expect(page.getByTestId('rw-tied-specs')).toHaveCount(0)

    // 只勾 R1：确认框里的说明用单数，执行后的提示也用单数
    await resistor.locator('input[type=checkbox]').check()
    await expect(page.locator('.rw-batchbar')).toContainText('1 row selected')
    await page.locator('.rw-batchbar').getByRole('button', { name: 'Confirm top candidate', exact: true }).click()
    const dialog = page.locator('dialog.rw-dialog[open]')
    await expect(dialog.getByTestId('rw-batch-tied-note')).toHaveText(
      '1 of the selected rows has a tied top candidate. It will not be confirmed: pick one in the “Tied” view.',
    )
    const [batch] = await Promise.all([batchPost(page), dialog.getByRole('button', { name: 'Run', exact: true }).click()])
    expect(batch.status()).toBe(200)
    expect(((await batch.json()) as BatchResult).needsChoice, 'BATCH_NEEDS_CHOICE_EN').toEqual([ids.rowTied])
    await expect(page.getByTestId('rw-tied-skipped')).toContainText('1 tied row was not confirmed automatically', settled)

    // 一键确认：两行都是并列，一行都不动，提示用复数
    page.once('dialog', (confirm) => void confirm.accept())
    const [bulk] = await Promise.all([bulkPost(page), page.getByRole('button', { name: /^Confirm all top candidates（2）$/ }).click()])
    expect(bulk.status()).toBe(200)
    expect((await bulk.json()) as BulkResult, 'BULK_RESULT_EN').toMatchObject({ confirmed: 0, needsChoice: 2 })
    await expect(page.getByTestId('rw-tied-skipped')).toContainText('2 tied rows were not confirmed automatically', settled)

    // 运行详情：并列的行数与逐行的标记
    await page.goto(`${serverURL}/matching-runs/${ids.run}`)
    const tiedCard = page.getByTestId('run-tied-rows')
    await expect(tiedCard.locator('.metric-value')).toHaveText('2', settled)
    await expect(tiedCard).toContainText('Tied top candidates')
    await expect(page.getByTestId('run-top1-tied-1')).toHaveText('Tied')
    await expect(page.getByTestId('run-top1-tied-4')).toHaveText('Tied')
    await lead.close()
  })

  test('升级之前完成的匹配运行：运行详情如实说明没有记录并列的行数，不显示成 0', async ({ browser }) => {
    // 造一条旧格式的运行（统计里没有并列的行数）；放在最后，它成了这份 BOM 最近的一次运行，后面的用例不再用这份 BOM
    const legacy = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: ids.ruleVersion, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 4, matchedRows: 4, pendingRows: 0 } } as never,
      overrideAccess: true,
    })
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/matching-runs/${legacy.id}`)
    const tiedCard = page.getByTestId('run-tied-rows')
    await expect(tiedCard.locator('.metric-value'), 'RUN_TIED_NOT_RECORDED').toHaveText('—', settled)
    await expect(tiedCard).toContainText('首选并列的行')
    await lead.close()
  })
})
