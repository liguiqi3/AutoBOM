import { expect, test, type Browser } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish, visibleTexts } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// BOM 导出模板高度自定义（v0.17.0，对接蓝图 N7-03）：
// 工程师在可视化设计器从预设新建 → 新增自定义列 → 实时预览看到输出文件名与列 → 保存 →
// 在 BOM 详情页下拉选用该模板发起导出；只读审计员只能看和预览，无编辑按钮且接口 403。
test.describe('BOM 导出模板自定义', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', auditor: '', stored: '', bom: '', run: '', row: '', template: '' }
  const emailOf = (name: string) => `e2e-et-${marker}-${name}@autobom.test`
  const templateCode = `e2e-et-${marker}`
  const templateName = `E2E 定制交付 ${marker}`
  let payload: Payload
  const settled = { timeout: 30_000 }

  const session = async (browser: Browser, email: string) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const res = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(res.ok(), `login as ${email}`).toBe(true)
    return context
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `E2E 模板客户 ${marker}`, code: `E2E-ET-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    const addUser = async (email: string, role: string) =>
      String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })).id)
    ids.engineer = await addUser(emailOf('eng'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('aud'), await roleId(payload, 'auditor'))
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `e2e-bom-et-${marker}.xlsx`, originalFilename: `e2e-bom-et-${marker}.xlsx`, size: 64, sha256: `et-${marker}`, storageKey: `e2e/et-${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.stored, customer: ids.customer, versionLabel: `e2e-bom-et-${marker}`, hash: `et-${marker}`, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    ids.row = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.customer, rowNo: 1, rawData: { 单位: 'PCS' }, refdes: 'R1', qty: 2, description: '10K 0603', currentStatus: 'confirmed' },
          overrideAccess: true,
        })
      ).id,
    )
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor].filter(Boolean)
    const targets = [...users, ids.customer, ids.bom, ids.run, ids.row, ids.stored, ids.template].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM bom_export_templates WHERE code = $1', [templateCode])
    await pool.query('DELETE FROM bom_rows WHERE id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    for (const id of users) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  test('工程师：从预设创建自定义模板、实时预览、保存并在 BOM 详情页按模板导出', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    const page = await eng.newPage()
    await page.goto(`${serverURL}/export-templates`)
    await expect(page.locator('main h1')).toContainText('导出模板', settled)

    // 从 ERP 精简交付预设进入可视化设计器
    await page.getByTestId('et-preset-erp-delivery').click()
    await expect(page.getByTestId('et-name')).toBeVisible(settled)
    await page.getByTestId('et-name').fill(templateName)
    await page.getByTestId('et-code').fill(templateCode)
    await page.getByTestId('et-customer').selectOption(ids.customer)

    // 新增一列并点击实时预览
    await page.getByTestId('et-add-col').click()
    const previewRes = Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/export-templates/preview') && r.request().method() === 'POST'),
      page.getByTestId('et-preview-btn').click(),
    ])
    expect((await previewRes)[0].status()).toBe(200)
    await expect(page.getByTestId('et-preview-filename')).toContainText('.xlsx', settled)

    // 保存模板
    const [saveRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/export-templates') && r.request().method() === 'POST'),
      page.getByTestId('et-save-btn').click(),
    ])
    expect(saveRes.status()).toBe(201)
    const saved = (await saveRes.json()) as { template?: { id: string } }
    ids.template = saved.template?.id || ''
    expect(ids.template).toBeTruthy()

    // 回到列表页看得到新模板
    await page.goto(`${serverURL}/export-templates`)
    await expect(page.getByTestId(`et-row-${templateCode}`)).toContainText(templateName, settled)

    // 打开 BOM 详情页：导出按钮旁出现模板选择器，选中新模板触发导出
    await page.goto(`${serverURL}/bom/${ids.bom}`)
    const select = page.getByTestId('export-template-select')
    await expect(select).toBeVisible(settled)
    await select.selectOption(ids.template)
    const exportCall = await eng.request.post(`${serverURL}/api/bom/${ids.bom}/export`, { data: { templateId: ids.template } })
    expect(exportCall.status()).toBe(200)
    const exportJson = (await exportCall.json()) as { templateId?: string; templateName?: string }
    expect(exportJson.templateId).toBe(ids.template)
    expect(exportJson.templateName).toBe(templateName)
    await eng.close()
  })

  test('只读审计员：看得到模板列表但没有新建/保存入口，直接调接口写返回 403', async ({ browser }) => {
    const aud = await session(browser, emailOf('aud'))
    const page = await aud.newPage()
    await page.goto(`${serverURL}/export-templates`)
    await expect(page.locator('main h1')).toContainText('导出模板', settled)
    await expect(page.getByTestId('et-new-blank')).toHaveCount(0)
    const denied = await aud.request.post(`${serverURL}/api/export-templates`, { data: { name: 'forbidden', sheets: [] } })
    expect(denied.status()).toBe(403)
    await aud.close()
  })

  // 英文界面（词典第三轮接进来的这一批）：列表页的筛选按钮与预设卡片、设计器的标签 / 表头 / 占位符 / 数据源下拉、
  // BOM 详情页的「生成交付包」。空白模板的默认名称、工作表名与表头，以及从预设建出来的模板名称与说明，都跟随界面语言。
  // 模板名、客户名是数据（这个用例自己造的就是中文名）：不采集客户下拉、预览数据源的下拉与表体单元格
  test('英文界面：列表页、设计器与 BOM 详情页的交付包按钮不含中文；空白模板与预设的名称跟随界面语言', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    await eng.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await eng.newPage()
    const dataSelects = '[data-testid="et-customer"], [aria-label="Preview data source"]'

    await page.goto(`${serverURL}/export-templates`)
    await expect(page.locator('main h1'), 'ET_LIST_H1').toHaveText('BOM Export Templates', settled)
    const card = page.locator('.et-preset-card').filter({ has: page.getByTestId('et-preset-erp-delivery') })
    await expect(card.locator('strong'), 'ET_PRESET_NAME').toHaveText('ERP Clean Delivery BOM')
    await expect(card.locator('.badge'), 'ET_PRESET_SHEETS').toHaveText('3 sheets')
    // 第三张预设只有一张工作表：英文用单数（带数量的词条在数量为 1 时取「键.one」）
    const singleCard = page.locator('.et-preset-card').filter({ has: page.getByTestId('et-preset-legacy-plus-delivery') })
    await expect(singleCard.locator('.badge'), 'ET_PRESET_SHEETS_ONE').toHaveText('1 sheet')
    await expect(page.getByRole('button', { name: /^All \(\d+\)$/ }), 'ET_FILTER_ALL').toBeVisible()
    await expectEnglish(
      page,
      'ET_LIST',
      { text: 'h1, h3, p.muted, .et-preset-card strong, .et-preset-card p, .et-preset-card .badge, thead th, .et-list-bar button, a.button', attributes: ['title'] },
      10,
    )

    // 空白模板：名称、工作表名、六列默认表头按界面语言给
    await page.goto(`${serverURL}/export-templates/new`)
    await expect(page.getByTestId('et-name'), 'ET_BLANK_NAME').toHaveValue('New export template', settled)
    await expect(page.getByTestId('et-sheet-name'), 'ET_BLANK_SHEET').toHaveValue('BOM delivery list')
    const blankHeaders = await page.locator('[data-testid^="et-col-header-"]').evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value))
    expect(blankHeaders, 'ET_BLANK_HEADERS').toEqual(['Row', 'Refdes', 'Qty', 'Material code', 'Material name', 'Manufacturer part number'])
    await expect(page.locator('label[for="et-name"]'), 'ET_NAME_LABEL').toHaveText('Template *')
    await expect(page.locator('label[for="et-code"]'), 'ET_CODE_LABEL').toHaveText('Template code (blank = generated automatically)')
    await expect(page.getByText('Exclude row statuses:', { exact: true }), 'ET_EXCLUDE_LABEL').toBeVisible()
    // 设计器的两张表：列设计表只到表头为止；预览表的页签、文件名一行是界面文字，预览出来的单元格是样本数据
    await expectEnglish(
      page,
      'ET_EDITOR',
      {
        text: 'h1, h3, label, th, button, .et-check, p.muted, [data-testid="et-preview-filename"], .et-sheet-tab button',
        notWithin: `${dataSelects}, .et-token-chip`,
      },
      120,
    )
    // 文件名变量的小按钮上写的就是变量名本身（{bomName} 这些是给用户插进文件名模板里的），单独逐字核对，不算没填的占位符
    expect(await visibleTexts(page, '.et-token-chip'), 'ET_TOKEN_CHIPS').toEqual([
      '+ {bomName} (BOM base name)',
      '+ {customer} (Customer name)',
      '+ {template} (Template name)',
      '+ {date} (Export date (YYYYMMDD))',
    ])

    // 新增工作表、新增一列、切到汇总：给的默认名称与说明都是英文
    await page.getByTestId('et-add-sheet').click()
    await expect(page.locator('.et-sheet-tab').nth(1), 'ET_NEW_SHEET').toContainText('Sheet 2')
    await expect(page.getByTestId('et-col-header-0'), 'ET_NEW_SHEET_HEADER').toHaveValue('Row')
    await page.getByTestId('et-add-col').click()
    await expect(page.getByTestId('et-col-header-3'), 'ET_NEW_COLUMN').toHaveValue('New column 4')
    await page.getByTestId('et-sheet-mode').selectOption('summary')
    await expect(page.locator('.et-sheet-body p.muted'), 'ET_SUMMARY_HINT').toContainText('The summary sheet is generated automatically', settled)

    // 从预设建出来的模板：名称与说明跟随界面语言
    await page.goto(`${serverURL}/export-templates/new?preset=erp-delivery`)
    await expect(page.getByTestId('et-name'), 'ET_PRESET_TEMPLATE_NAME').toHaveValue('ERP Clean Delivery BOM', settled)
    await expect(page.locator('#et-desc'), 'ET_PRESET_TEMPLATE_DESC').toHaveValue(
      'Lean BOM for ERP / procurement systems: ignored rows are skipped automatically and confirmed part numbers win.',
    )

    // BOM 详情页工具栏上的交付包按钮与它的悬停说明
    await page.goto(`${serverURL}/bom/${ids.bom}`)
    const delivery = page.getByTestId('bom-generate-delivery-btn')
    await expect(delivery, 'BOM_DELIVERY_BUTTON').toHaveText('Generate delivery package', settled)
    await expect(delivery, 'BOM_DELIVERY_TOOLTIP').toHaveAttribute('title', 'Generates the three-sheet delivery workbook and adds it to the delivery ledger')
    await eng.close()
  })
})
