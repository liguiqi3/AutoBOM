import { expect, test, type Browser, type BrowserContext, type Page, type Response as PlaywrightResponse } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { getDbPool } from '../../src/lib/db/pool'
import { deleteObject } from '../../src/lib/storage/objectStorage'
import { createImportProfile } from '../../src/modules/bom'
import { updateCustomerPreferences } from '../../src/modules/customers'
import { runMatchingForBomFile } from '../../src/modules/matching'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

type FinalStats = { bomFile?: string; matchingRun?: string; conversionFile?: string; rowCount?: number; skippedByProfile?: number }
type ImportJobDoc = { id: string; status: string; sourceFile: string | { id: string }; finalStats?: FinalStats | null; errorDetails?: unknown }
type BatchResult = { success: boolean; changed?: string[]; skipped?: string[]; needsReason?: string[] | number; confirmed?: number }

// 客户偏好里的「替代料策略」端到端：
// 1. 真实匹配运行之后，复核队列、运行详情与复核台看得到替代料行的标记与客户的策略；
// 2. 客户要求「替代料需重点复核」时，确认替代料要先写核验依据：不写不能确认、写了记在这条确认记录上；
//    原厂料号精确命中的行照常直接确认；批量与一键确认没写依据时替代料行不动，并说清留下几行；
// 3. 客户允许替代料时照常直接确认（对照）；英文界面文案齐全，接口拒绝的报错也是英文（页面打开之后客户才改了偏好的情形）；
// 4. 上传页选「不用方案」：导入任务照常完成；不套方案时单独选的导入配置也生效（合计行被跳过）。
// 用例自建的账号、客户、规则版本、物料、BOM、任务与文件按 ID 清理。
// 匹配显式用本用例的规则版本与系统默认策略：两行替代料一行靠参数、一行靠料号模糊，不依赖库里别的物料
test.describe('客户偏好：替代料策略', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const email = `e2e-sub-${marker}@autobom.test`
  const label = `e2e-bom-sub-${marker}.xlsx`
  const ids = { customer: '', engineer: '', stored: '', ruleVersion: '', importProfile: '', bom: '', rowX: '', rowP: '', rowF: '', run: '' }
  const materialIds: string[] = []
  const jobIds: string[] = []
  const jobBoms: string[] = []
  const jobStored: string[] = []
  let payload: Payload
  let engineer: { id: string; collection: 'users' }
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
      (await payload.create({ collection: 'customers', data: { name: `E2E 替代料客户 ${marker}`, code: `E2E-SUB-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    ids.engineer = String(
      (
        await payload.create({
          collection: 'users',
          data: { email, username: `e2e-sub-${marker}`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
          overrideAccess: true,
        })
      ).id,
    )
    engineer = { ...(await payload.findByID({ collection: 'users', id: ids.engineer, depth: 0, overrideAccess: true })), collection: 'users' }

    // 规则版本：发布但不让它成为别的用例采样到的默认版本（发布要有分类规则、封装规则与参数算子，各补一条）
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `e2e-sub-${marker}`, status: 'draft', hash: `e2e-sub-${marker}` }, overrideAccess: true })).id)
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `电阻 ${marker}`, priority: 10, conditions: { keyword: '贴片电阻' }, outputs: { category: '电阻' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'package-rules',
      data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [{ value: 'C0603' }], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `cap ${marker}`, targetField: '容值标准化', pattern: '(\\d+nF)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.ruleVersion)

    // 物料：一个原厂料号精确命中用的电阻；两个同参数的电容（227nF / 27V 不是标准值，库里别的物料不会撞上同一个组合）
    const makeMaterial = async (data: Record<string, unknown>) => {
      const id = String((await payload.create({ collection: 'materials', data: { lifecycleStatus: 'active', isActive: true, ...data } as never, overrideAccess: true })).id)
      materialIds.push(id)
      return id
    }
    await makeMaterial({ materialCode: `E2E-SUB-R-${marker}`, normalizedName: '贴片电阻', manufacturerPN: `${marker}-PN-X`, category: '电阻', defaultPackage: '0603' })
    for (const suffix of ['1', '2']) {
      const id = await makeMaterial({
        materialCode: `E2E-SUB-C${suffix}-${marker}`,
        normalizedName: `贴片电容 227nF 27V 0603 ${suffix}`,
        manufacturerPN: `${marker}-PN-C${suffix}`,
        category: '电容',
        defaultPackage: '0603',
      })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电容', package: '0603', capacitance: '227nF', voltage: '27V' }, overrideAccess: true })
    }

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: label, originalFilename: label, size: 64, sha256: `e2e-sub-${marker}`, storageKey: `e2e/sub-${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: label, hash: `e2e-sub-${marker}`, parseStatus: 'parsed', rowCount: 3 },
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
    // 三行：原厂料号精确命中、参数匹配（替代料）、料号只差最后一位（模糊命中，替代料）
    ids.rowX = await makeRow(1, { refdes: 'R1', manufacturerPN: `${marker}-PN-X`, description: '贴片电阻' })
    ids.rowP = await makeRow(2, {
      refdes: 'C1',
      packageRaw: 'C0603',
      description: '贴片电容 227nF 27V 0603',
      normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '227nF', voltage: '27V' } },
    })
    ids.rowF = await makeRow(3, { refdes: 'R2', manufacturerPN: `${marker}-PN-X9`, description: '贴片电阻' })

    // 客户要求替代料重点复核 → 跑一次真实匹配
    await updateCustomerPreferences(payload, ids.customer, engineer as never, { substitutePolicy: 'require_approval', preferredManufacturers: [] })
    const outcome = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.customer, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default', triggeredBy: ids.engineer })
    ids.run = outcome.matchingRunId
    // 导入 Worker 在匹配完成后把 BOM 置回 completed；这里直接调的匹配入口，自己补上
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'completed' }, overrideAccess: true })

    // 上传页用的导入配置：跳过「合计」行
    ids.importProfile = (
      await createImportProfile(payload, engineer as never, {
        profileName: `E2E-SUB-IP-${marker}`,
        customerId: ids.customer,
        spec: { version: 1, rowFilters: [{ id: 'f', type: 'contains', sources: ['序号'], value: '合计' }] },
      })
    ).id
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const boms = [ids.bom, ...jobBoms].filter(Boolean)
    const storedIds = [ids.stored, ...jobStored].filter(Boolean)
    const jobs = jobIds.filter(Boolean)
    // 存储对象先删（网络调用）；只删本用例自己的文件记录对应的对象
    if (storedIds.length > 0) {
      const objects = (await pool.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])).rows
      for (const object of objects) await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
    }
    // 只删本用例自建的记录，一律按查出来的 ID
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
    if (jobs.length > 0) {
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [jobs])
      await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobs])
    }
    if (storedIds.length > 0) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
    const users = [ids.engineer].filter(Boolean)
    const targets = [...users, ids.customer, ...boms, ...jobs, ...materialIds, ids.importProfile, ids.ruleVersion].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users])
    if (ids.importProfile) await pool.query('DELETE FROM bom_import_profiles WHERE id = $1::uuid', [ids.importProfile])
    if (materialIds.length > 0) {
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
  // 候选表不横向溢出：来源列加了替代料标记之后，操作列的确认按钮仍要放得下（默认 1280 宽的窗口里中英文都要放得下；
  // 英文的「Medium confidence」「Material name」长得多，靠标记在空格处折成两行、名称表头允许折行、单元格留白收到 5 像素放进去的）
  const candidatesFit = async (page: Page, label = 'the candidate table overflows its panel horizontally') => {
    const overflow = await page.locator('.rw-detail .table-wrap').filter({ has: page.locator('table.rw-candidates') }).evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(overflow, label).toBeLessThanOrEqual(0)
  }
  // 候选表里的置信标记始终一行（中文没有空格，「高置信」不许一个字一个字竖着排；一行约 21 像素，两行约 37 像素）
  const confidenceBadgesOnOneLine = async (page: Page) => {
    const heights = await page
      .locator('.rw-candidates tbody tr td:nth-child(6) .status')
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)))
    expect(heights.length, 'CANDIDATE_BADGE_ZH').toBeGreaterThan(0)
    expect(heights.filter((height) => height > 26), 'CANDIDATE_BADGE_ONE_LINE_ZH').toEqual([])
  }
  // 行列表同样不横向溢出（英文的状态名、标记文字都更长）
  const listFits = async (page: Page) => {
    const overflow = await page.locator('.rw-list .table-wrap').filter({ has: page.locator('table.rw-table') }).evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(overflow, 'the row list overflows its panel horizontally').toBeLessThanOrEqual(0)
  }
  const batchResultOf = async (response: PlaywrightResponse): Promise<BatchResult> => (await response.json()) as BatchResult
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

  test('复核队列与运行详情：看得到替代料的行数与客户的替代料策略', async ({ browser }) => {
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review?status=all&q=${encodeURIComponent(`e2e-bom-sub-${marker}`)}`)
    // 队列：待处理行 3，其中首选是替代料的 2 行单独提示（客户要求重点复核）
    const chip = page.getByTestId(`rq-substitute-${ids.bom}`)
    await expect(chip).toHaveText('替代料 2', settled)
    await expect(chip).toHaveClass(/warn/)

    await page.goto(`${serverURL}/matching-runs/${ids.run}`)
    const panel = page.getByTestId('run-confidence-panel')
    await expect(panel.getByTestId('run-substitute-title')).toHaveText('替代料行', settled)
    await expect(panel.getByTestId('run-substitute-rows').locator('.metric-value')).toHaveText('2')
    await expect(panel).toContainText('客户的替代料策略')
    await expect(panel).toContainText('替代料需重点复核')
    await expect(panel).toContainText('参数匹配')
    await expect(panel).toContainText('料号模糊匹配')
    // 逐行：两行替代料的 Top1 候选带标记，原厂料号精确命中的那一行没有
    await expect(page.getByTestId('run-top1-substitute-2')).toHaveText('替代料')
    await expect(page.getByTestId('run-top1-substitute-3')).toHaveText('替代料')
    await expect(page.getByTestId('run-top1-substitute-1')).toHaveCount(0)
    await lead.close()
  })

  test('复核台：替代料行有标记和筛选；确认替代料要先写核验依据，依据记在确认记录上；原厂料号那一行直接确认', async ({ browser }) => {
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(3, settled)
    await expect(page.getByTestId('rw-substitute-badge')).toHaveCount(2, settled)
    await expect(rowByRefdes(page, 'R1').getByTestId('rw-substitute-badge')).toHaveCount(0)

    // 「替代料」筛选：只列首选是替代料的两行
    const filter = page.getByTestId('rw-view-substitutes')
    await expect(filter, 'SUBSTITUTES_FILTER').toHaveText(/替代料\s*2/)
    await filter.click()
    await expect(page).toHaveURL(/view=substitutes/, settled)
    await expect(rows).toHaveCount(2, settled)
    await expect(filter).toHaveClass(/active/, settled)

    // 选中 C1：说明是哪一种替代来源，并写明确认要写依据；首选候选带标记
    await rowByRefdes(page, 'C1').click()
    await expect(head(page)).toContainText('第 2 行')
    const callout = page.getByTestId('rw-substitute-callout')
    await expect(callout).toHaveClass(/is-required/, settled)
    await expect(callout).toContainText('参数匹配')
    await expect(callout).toContainText('必须写明核验依据')
    await expect(page.getByTestId('rw-candidate-substitute-1')).toHaveCount(1)
    await candidatesFit(page)
    await confidenceBadgesOnOneLine(page)
    await listFits(page)

    // 点「确认」先弹写依据的对话框；不写、或只写空白：留在对话框里，不发请求
    let reviewPosts = 0
    page.on('request', (request) => {
      if (request.url().endsWith(`/api/bom-rows/${ids.rowP}/review`) && request.method() === 'POST') reviewPosts += 1
    })
    await page.getByTestId('rw-confirm-substitute-1').click()
    const dialog = page.getByTestId('rw-substitute-reason-dialog')
    await expect(dialog, 'REASON_DIALOG').toBeVisible(settled)
    await expect(dialog).toContainText('E2E-SUB-C')
    await expect(dialog).toContainText('这个客户要求替代料重点复核')
    await page.getByTestId('rw-substitute-reason-submit').click()
    await expect(dialog.getByRole('alert')).toHaveText('写明核验依据之后才能确认替代料。')
    await page.getByTestId('rw-substitute-reason-input').fill('   ')
    await page.getByTestId('rw-substitute-reason-submit').click()
    await expect(dialog.getByRole('alert')).toHaveText('写明核验依据之后才能确认替代料。')
    expect(reviewPosts).toBe(0)

    // 写了依据：Ctrl + 回车提交，确认成功、对话框关掉，这一行离开「替代料」视图
    const reason = '耐压 27V 高于要求，封装一致，已与硬件确认'
    await page.getByTestId('rw-substitute-reason-input').fill(reason)
    const [confirmed] = await Promise.all([reviewPost(page, ids.rowP), page.getByTestId('rw-substitute-reason-input').press('Control+Enter')])
    expect(confirmed.status()).toBe(200)
    await expect(dialog).toBeHidden(settled)
    await expect(rows).toHaveCount(1, settled)
    const review = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: ids.rowP } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
    expect(review.docs[0]?.comment).toBe(reason)

    // 对照：原厂料号精确命中的那一行没有提示，按 1 直接确认，不弹对话框
    await page.goto(`${serverURL}/review/${ids.bom}?view=all`)
    await expect(rows).toHaveCount(3, settled)
    await ready(page)
    const rowX = rowByRefdes(page, 'R1')
    await expect(rowX).toHaveClass(/is-active/, settled)
    await expect(page.getByTestId('rw-substitute-callout')).toHaveCount(0)
    await expect(page.getByTestId('rw-confirm-substitute-1')).toHaveCount(0)
    const [direct] = await Promise.all([reviewPost(page, ids.rowX), page.keyboard.press('1')])
    expect(direct.status()).toBe(200)
    await expect(rowX).toContainText('已确认', settled)
    await expect(page.getByTestId('rw-substitute-reason-dialog')).toBeHidden()
    await lead.close()
  })

  test('批量与一键确认：没写依据时替代料行不动并说清留下几行；写了依据一起确认', async ({ browser }) => {
    const lead = await session(browser)
    // 整串跑时 C1 已被上一条确认掉：重新打开，和 R2 一起留作两行替代料；单独跑这一条时它还在待处理，不用动
    await reopenIfDecided(lead, ids.rowP)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=substitutes`)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(2, settled)

    const checkBoth = async () => {
      await rows.nth(0).locator('input[type=checkbox]').check()
      await rows.nth(1).locator('input[type=checkbox]').check()
      await expect(page.locator('.rw-batchbar')).toContainText('已勾选 2 行')
      await page.locator('.rw-batchbar').getByRole('button', { name: '确认首选候选', exact: true }).click()
      const dialog = page.locator('dialog.rw-dialog[open]')
      await expect(dialog).toContainText('对 2 行执行「确认首选候选」？')
      await expect(dialog.locator('.rw-batch-reason')).toContainText('选中的行里有 2 行的首选是替代料')
      return dialog
    }

    // 不写依据就执行：两行都不动，接口如实回报留给人工的行，页面提示还剩几行
    const firstDialog = await checkBoth()
    const [withoutReason] = await Promise.all([batchPost(page), firstDialog.getByRole('button', { name: '执行', exact: true }).click()])
    expect(withoutReason.status()).toBe(200)
    const first = await batchResultOf(withoutReason)
    expect(first.changed).toEqual([])
    expect([...(first.needsReason as string[])].sort()).toEqual([ids.rowP, ids.rowF].sort())
    await expect(page.getByTestId('rw-bulk-skipped')).toContainText('2 行替代料没有确认', settled)
    await expect(rows).toHaveCount(2, settled)

    // 写了依据：两行一起确认，「替代料」视图清空
    const secondDialog = await checkBoth()
    await secondDialog.getByTestId('rw-batch-reason').fill('逐行核对过参数与封装')
    const [withReason] = await Promise.all([batchPost(page), secondDialog.getByRole('button', { name: '执行', exact: true }).click()])
    expect(withReason.status()).toBe(200)
    const second = await batchResultOf(withReason)
    expect([...(second.changed ?? [])].sort()).toEqual([ids.rowP, ids.rowF].sort())
    expect(second.needsReason).toEqual([])
    await expect(rows).toHaveCount(0, settled)
    await expect(page.locator('.rw-empty-row')).toHaveText('没有待处理的替代料行。', settled)
    await expect(page.getByTestId('rw-bulk-skipped')).toHaveCount(0, settled)
    await expect(page.getByTestId('rw-view-substitutes')).toHaveText(/替代料\s*0/)

    // 一键「确认全部首选候选」同样留下替代料行，并说清留下几行。
    // 待处理的行数整串跑与单独跑时不一样（整串跑时 R1 已被前面的用例确认掉）：按钮按文字匹配，确认的行数按页面上的数字算
    await reopen(lead, ids.rowF)
    await page.reload()
    await expect(rows).toHaveCount(1, settled)
    const openChip = page.getByRole('link', { name: /待处理/ })
    const openBefore = Number((await openChip.textContent())?.replace(/\D+/g, '') || '0')
    expect(openBefore, 'OPEN_ROWS_BEFORE_BULK').toBeGreaterThanOrEqual(1)
    page.on('dialog', (confirm) => void confirm.accept())
    const [bulk] = await Promise.all([bulkPost(page), page.getByRole('button', { name: /^确认全部首选候选（\d+）$/ }).click()])
    expect(bulk.status()).toBe(200)
    // 留下的只有 R2 这一行替代料；其余有待选候选的行（单独跑时还有 R1）都被确认
    expect(await bulk.json(), 'BULK_RESULT').toMatchObject({ confirmed: openBefore - 1, needsReason: 1 })
    await expect(page.getByTestId('rw-bulk-skipped')).toContainText('1 行替代料没有确认', settled)
    await expect(rows).toHaveCount(1, settled)
    await lead.close()
  })

  test('对照：客户允许替代料时，确认替代料照常直接确认，不弹写依据的对话框', async ({ browser }) => {
    await updateCustomerPreferences(payload, ids.customer, engineer as never, { substitutePolicy: 'allow', preferredManufacturers: [] })
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=substitutes`)
    const rows = rowsOf(page)
    await expect(rows).toHaveCount(1, settled)
    // 标记仍在（是替代料这件事没变），但不再是要重点复核的警示
    const badge = page.getByTestId('rw-substitute-badge')
    await expect(badge).toHaveText('替代料', settled)
    await expect(badge).toHaveClass(/info/)
    await expect(badge).not.toHaveClass(/warn/)
    await rows.nth(0).click()
    const callout = page.getByTestId('rw-substitute-callout')
    await expect(callout).toContainText('确认前请核对参数、封装与品牌', settled)
    await expect(callout).not.toHaveClass(/is-required/)
    const [confirmed] = await Promise.all([reviewPost(page, ids.rowF), page.getByTestId('rw-confirm-substitute-1').click()])
    expect(confirmed.status()).toBe(200)
    await expect(page.getByTestId('rw-substitute-reason-dialog')).toBeHidden()
    await expect(rows).toHaveCount(0, settled)
    await lead.close()
  })

  test('英文界面：标记、筛选、提示与写依据的对话框都是英文；Esc 关闭对话框、这一行不动；页面打开之后客户才要求重点复核时，确认被拒的报错也是英文', async ({ browser }) => {
    await updateCustomerPreferences(payload, ids.customer, engineer as never, { substitutePolicy: 'require_approval', preferredManufacturers: [] })
    const lead = await session(browser, 'en')
    // 整串跑时 R2 已被上一条（对照）确认掉；单独跑这一条时它还在待处理
    await reopenIfDecided(lead, ids.rowF)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=substitutes`)
    // 按位号选行、不按行号：整串跑时「替代料」视图里只剩 R2，单独跑这一条时 C1 也还在
    const fuzzy = rowByRefdes(page, 'R2')
    await expect(fuzzy).toHaveCount(1, settled)
    await expect(page.getByTestId('rw-view-substitutes')).toHaveText(/Substitutes\s*\d+/)
    // 列表下面的条数：只有 1 行时用单数（带数量的词条在数量为 1 时取「键.one」）。
    // 整串跑时这一视图里只剩 R2；单独跑这一条时 C1 也还在，所以按实际行数比对
    const shown = await rowsOf(page).count()
    await expect(page.locator('p.muted').filter({ hasText: /^\d+ records?$/ }), 'RW_RECORDS_SINGULAR').toHaveText(shown === 1 ? '1 record' : `${shown} records`, settled)
    await fuzzy.click()
    await expect(fuzzy).toHaveClass(/is-active/, settled)
    await expect(fuzzy.getByTestId('rw-substitute-badge')).toHaveText('Substitute', settled)
    const callout = page.getByTestId('rw-substitute-callout')
    await expect(callout).toHaveClass(/is-required/, settled)
    await expect(callout).toContainText('needs a written reason', settled)
    // 这一行靠料号模糊命中：来源是短短的 PN，旁边是 Substitute 标记。
    // 候选依据与置信分级按界面语言取词（原文是核心包拼好的中文）：第二行的小字里是「Evidence: Fuzzy PN 85%」这样的英文
    await expect(page.getByTestId('rw-candidate-substitute-1')).toHaveCount(1)
    const subline = page.locator('.rw-candidates tbody tr').first().locator('.rw-candidate-name .rw-subline')
    await expect(subline, 'RW_EVIDENCE_FUZZY').toContainText(/Evidence:.*Fuzzy PN \d+%/, settled)
    // 行上的料号比库里的多出结尾的一段（`…-PN-X9` 对 `…-PN-X`）：模糊命中的置信按它自己的相似度算，
    // 分类规则的加分不再把它抬成高置信（最多是中置信，要人来确认）
    await expect(page.getByTestId('rw-confidence-medium').first(), 'RW_CONFIDENCE_LABEL').toHaveText('Medium confidence', settled)
    // 英文的标记与表头长得多，1280 宽的窗口里候选表同样不横向滚动（置信标记折成两行放进去）
    await candidatesFit(page, 'CANDIDATES_FIT_EN')
    await listFits(page)
    await page.getByTestId('rw-confirm-substitute-1').click()
    const dialog = page.getByTestId('rw-substitute-reason-dialog')
    await expect(dialog.locator('h3')).toHaveText('Confirm substitute', settled)
    await page.getByTestId('rw-substitute-reason-submit').click()
    await expect(dialog.getByRole('alert')).toHaveText('State what you checked before you confirm a substitute.')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden(settled)
    await expect(fuzzy).toHaveCount(1, settled)

    // 页面打开之后客户才改了偏好：页面按旧数据不弹对话框，确认被接口拒绝，报错是英文（接口报错按请求的语言取词）；
    // 失败之后页面刷新一次数据，再点确认就先弹写依据的对话框
    await updateCustomerPreferences(payload, ids.customer, engineer as never, { substitutePolicy: 'allow', preferredManufacturers: [] })
    await page.goto(`${serverURL}/review/${ids.bom}?view=substitutes`)
    await expect(fuzzy).toHaveCount(1, settled)
    await fuzzy.click()
    await expect(fuzzy).toHaveClass(/is-active/, settled)
    await expect(fuzzy.getByTestId('rw-substitute-badge')).not.toHaveClass(/warn/)
    await updateCustomerPreferences(payload, ids.customer, engineer as never, { substitutePolicy: 'require_approval', preferredManufacturers: [] })
    const [refused] = await Promise.all([reviewPost(page, ids.rowF), page.getByTestId('rw-confirm-substitute-1').click()])
    expect(refused.status(), 'REASON_API_MESSAGE_EN').toBe(422)
    await expect(page.locator('p.notif-error-bar').first(), 'REASON_API_MESSAGE_EN').toHaveText(
      'This customer requires review attention for substitutes: state what you checked before you confirm a substitute.',
      settled,
    )
    await expect(dialog).toBeHidden()
    // 失败之后的刷新把客户此刻的偏好带了回来：警示条变成「必须写依据」（这一行靠料号模糊命中），这时再点确认先弹对话框
    await expect(callout, 'STALE_POLICY_REFRESHED').toHaveClass(/is-required/, settled)
    await expect(callout).toContainText('Fuzzy PN match', settled)
    await page.getByTestId('rw-confirm-substitute-1').click()
    await expect(dialog, 'STALE_POLICY_DIALOG').toBeVisible(settled)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden(settled)
    await expect(fuzzy).toHaveCount(1, settled)
    await lead.close()
  })

  test('上传页：选「不用方案」导入任务照常完成；不套方案时单独选的导入配置也生效', async ({ browser }) => {
    const lead = await session(browser)
    const page = await lead.newPage()
    const uploadWorkbook = async (qty: number) => {
      const ExcelJS = (await import('exceljs')).default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('客户BOM')
      ws.addRow(['序号', '位号', '制造商零件编号', '描述', '数量'])
      ws.addRow([1, 'R1', `${marker}-PN-X`, '贴片电阻 10K 0603', qty])
      ws.addRow(['合计', '', '', '', ''])
      return Buffer.from(await wb.xlsx.writeBuffer())
    }
    // 每次上传的文件内容不同（数量不一样）：同一份字节再传一次会被当成重复文件，不再建任务
    const upload = async (qty: number, withImportProfile: boolean): Promise<ImportJobDoc> => {
      await page.goto(`${serverURL}/bom-import`)
      await page.locator('select[name="customerId"]').selectOption(ids.customer)
      await page.getByTestId('conversion-profile-select').selectOption('none')
      await page.locator('input[name="file"]').setInputFiles({
        name: `e2e-bom-sub-up-${marker}-${qty}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: await uploadWorkbook(qty),
      })
      if (withImportProfile) await page.locator('select[name="importProfileId"]').selectOption(ids.importProfile)
      // 上传前预览：选了导入配置，「合计」行被跳过
      await page.getByTestId('import-preview-btn').click()
      await expect(page.getByTestId('import-preview-result'), 'UPLOAD_PREVIEW').toContainText(withImportProfile ? '将导入 1 行' : '将导入 2 行', settled)

      await Promise.all([page.waitForResponse((response) => response.url().endsWith('/api/bom/import') && response.request().method() === 'POST'), page.locator('button[type="submit"]').click()])
      await expect(page.getByText('任务已创建并进入 BOM 转化队列。')).toBeVisible(settled)
      const jobHref = await page.getByRole('link', { name: '查看任务详情' }).getAttribute('href')
      expect(jobHref).toMatch(/^\/import-jobs\/[0-9a-f-]{36}$/)
      const jobId = (jobHref || '').split('/').pop() || ''
      jobIds.push(jobId)
      // 轮询任务完成（Worker 消费队列）
      let job: ImportJobDoc | null = null
      for (let attempt = 0; attempt < 90; attempt += 1) {
        job = (await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as ImportJobDoc | null
        if (job?.status === 'completed' || job?.status === 'failed') break
        await page.waitForTimeout(2000)
      }
      if (!job) throw new Error(`导入任务 ${jobId} 读不到。`)
      jobStored.push(typeof job.sourceFile === 'string' ? job.sourceFile : job.sourceFile.id)
      if (typeof job.finalStats?.bomFile === 'string') jobBoms.push(job.finalStats.bomFile)
      if (typeof job.finalStats?.conversionFile === 'string') jobStored.push(job.finalStats.conversionFile)
      return job
    }
    const statsOf = (job: ImportJobDoc) => ({ status: job.status, rows: job.finalStats?.rowCount ?? 0, skipped: job.finalStats?.skippedByProfile ?? 0, error: job.errorDetails ? JSON.stringify(job.errorDetails) : '' })

    // 选了「不用方案」+ 导入配置：任务完成，「合计」行按配置跳过
    const withProfile = await upload(11, true)
    expect(statsOf(withProfile)).toEqual({ status: 'completed', rows: 1, skipped: 1, error: '' })
    // 只选「不用方案」：任务照常完成，「合计」行照常入库
    const plain = await upload(12, false)
    expect(statsOf(plain)).toEqual({ status: 'completed', rows: 2, skipped: 0, error: '' })
    await lead.close()
  })

  test('升级之前完成的匹配运行：运行详情如实说明没有记录替代料行，不显示成 0', async ({ browser }) => {
    // 造一条旧格式的运行（统计里没有替代料行这两项）；放在最后，它成了这份 BOM 最近的一次运行，后面的用例不再用这份 BOM
    const legacy = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: ids.ruleVersion, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 3, matchedRows: 3, pendingRows: 0 } } as never,
      overrideAccess: true,
    })
    const lead = await session(browser)
    const page = await lead.newPage()
    await page.goto(`${serverURL}/matching-runs/${legacy.id}`)
    const panel = page.getByTestId('run-confidence-panel')
    await expect(panel.getByTestId('run-substitute-title')).toHaveText('替代料行', settled)
    await expect(panel.getByTestId('run-substitute-not-recorded'), 'RUN_SUBSTITUTE_NOT_RECORDED').toContainText('这次运行没有记录替代料行', settled)
    await expect(page.getByTestId('run-substitute-rows')).toHaveCount(0)
    await lead.close()
  })
})
