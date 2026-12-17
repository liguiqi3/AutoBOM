import { expect, test, type Browser } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 导入配置的结构化规格（v0.18.0，BOM 转化自定义第二段）：
// 工程师在设计器里选一份真实文件 → 立刻看到解析结果与自动建议 → 采纳建议、加行过滤与推导 → 预览里合计 / DNP 行被跳过、
// 数量按位号个数算出来 → 保存 → 上传页选这份配置预览结果一致；只读审计员只读、接口 403。
// 测试文件在内存里生成（ExcelJS），不依赖夹具目录
test.describe('导入配置可视化设计器', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', auditor: '', profile: '' }
  const emailOf = (name: string) => `e2e-ip-${marker}-${name}@autobom.test`
  const profileName = `E2E 导入配置 ${marker}`
  let payload: Payload
  const settled = { timeout: 30_000 }

  const session = async (browser: Browser, email: string) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const res = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(res.ok(), `login as ${email}`).toBe(true)
    return context
  }

  const sampleWorkbook = async () => {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('客户BOM')
    ws.addRow(['序号', '位号', '客户物料号', '厂商料号', '规格描述', '贴装说明'])
    ws.addRow([1, 'R1,R2', 'C-001', 'RC0603FR-0710KL', '10K 1% 0603', 'SMT'])
    ws.addRow([2, 'C1-C4', 'C-002', 'CL10B104KB8NNNC', '100nF 50V X7R', 'SMT'])
    ws.addRow([3, 'TP1', 'C-003', '', '测试点', 'DNP'])
    ws.addRow(['合计', '', '', '', '', ''])
    ws.addRow([4, 'R5', 'C-004', '', '压接端子', 'SMT'])
    return Buffer.from(await wb.xlsx.writeBuffer())
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `E2E 导入配置客户 ${marker}`, code: `E2E-IP-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    const addUser = async (email: string, role: string) =>
      String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })).id)
    ids.engineer = await addUser(emailOf('eng'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('aud'), await roleId(payload, 'auditor'))
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, [...users, ids.customer, ids.profile].filter(Boolean)])
    if (ids.profile) await pool.query('DELETE FROM bom_import_profiles WHERE id = $1::uuid', [ids.profile])
    for (const id of users) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  test('工程师：选文件即预览、采纳建议、加行过滤与推导、保存；上传页按该配置预览一致', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    const page = await eng.newPage()
    await page.goto(`${serverURL}/import-profiles/new`)
    await expect(page.getByTestId('ip-name')).toBeVisible(settled)
    await page.getByTestId('ip-name').fill(profileName)
    await page.getByTestId('ip-customer').selectOption(ids.customer)

    // 选文件 → 自动预览：按建议映射解析出 5 行，厂商料号落到制造商 PN
    const buffer = await sampleWorkbook()
    const previewResponses: number[] = []
    page.on('response', (response) => {
      if (response.url().endsWith('/api/bom/import/preview') && response.request().method() === 'POST') previewResponses.push(response.status())
    })
    await page.getByTestId('ip-file').setInputFiles({ name: `e2e-${marker}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
    await expect(page.getByTestId('ip-preview-stats')).toContainText('解析到 5 行', settled)
    await expect(page.getByTestId('ip-preview-row')).toHaveCount(5, settled)
    await expect(page.getByTestId('ip-preview-row').first()).toContainText('RC0603FR-0710KL', settled)
    expect(previewResponses.every((status) => status === 200)).toBe(true)

    // 采纳全部建议 → 这份样本没有数量列（留给后面的位号推导），所以建议映射是 4 条（厂商料号 / 客户物料号 / 规格描述 / 位号）
    await page.getByTestId('ip-adopt').click()
    await expect(page.getByTestId('ip-col-0')).toBeVisible(settled)
    await expect(page.locator('[data-testid^="ip-col-"]')).toHaveCount(4, settled)

    // 一键加两条行过滤：跳过合计、跳过 DNP（来源列按表头猜：贴装说明）
    await page.getByTestId('ip-skip-total').click()
    await page.getByTestId('ip-skip-dnp').click()
    await expect(page.locator('[data-testid^="ip-filter-"]')).toHaveCount(2, settled)

    // 位号个数推数量
    await page.getByTestId('ip-derived-qty').click()
    await expect(page.getByTestId('ip-derived-0')).toBeVisible(settled)

    // 预览随之刷新：合计与 DNP 行被跳过，剩 3 行；数量按位号个数算出
    await expect(page.getByTestId('ip-preview-stats')).toContainText('将导入 3 行', settled)
    await expect(page.getByTestId('ip-skipped')).toContainText('第 4 行', settled)
    await expect(page.getByTestId('ip-skipped')).toContainText('第 5 行', settled)
    const qtys = await page.getByTestId('ip-preview-row').locator('td:nth-child(6)').allTextContents()
    expect(qtys).toEqual(['2', '4', '1'])

    // 保存 → 跳到编辑页，列表里看得到
    const [saveRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/import-profiles') && r.request().method() === 'POST'),
      page.getByTestId('ip-save').click(),
    ])
    expect(saveRes.status()).toBe(201)
    const saved = (await saveRes.json()) as { profile?: { id: string; spec?: { columns?: unknown[]; rowFilters?: unknown[]; derivedFields?: unknown[] } } }
    ids.profile = saved.profile?.id || ''
    expect(ids.profile).toBeTruthy()
    expect(saved.profile?.spec?.columns).toHaveLength(4)
    expect(saved.profile?.spec?.rowFilters).toHaveLength(2)
    expect(saved.profile?.spec?.derivedFields).toHaveLength(1)
    await page.waitForURL(/\/import-profiles\/[0-9a-f-]+$/, settled)
    await page.goto(`${serverURL}/import-profiles`)
    await expect(page.getByTestId(`ip-row-${ids.profile}`)).toContainText(profileName, settled)

    // 上传页：选同一份文件 + 这份配置 → 预览结果与设计器一致（同一套解析代码）
    await page.goto(`${serverURL}/bom-import`)
    await page.getByLabel(/客户|Customer/).first().selectOption(ids.customer).catch(async () => {
      await page.locator('select[name="customerId"]').selectOption(ids.customer)
    })
    await page.locator('input[name="file"]').setInputFiles({ name: `e2e-up-${marker}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
    await page.locator('select[name="importProfileId"]').selectOption(ids.profile)
    await page.getByTestId('import-preview-btn').click()
    await expect(page.getByTestId('import-preview-result')).toContainText('将导入 3 行', settled)
    await expect(page.getByTestId('import-preview-row')).toHaveCount(3, settled)
    await expect(page.getByTestId('import-preview-row').first()).toContainText('RC0603FR-0710KL', settled)
    await eng.close()
  })

  test('只读审计员：看得到列表与设计器但没有写入口；接口写入 403；预览接口要上传权限', async ({ browser }) => {
    const aud = await session(browser, emailOf('aud'))
    const page = await aud.newPage()
    await page.goto(`${serverURL}/import-templates`.replace('templates', 'profiles'))
    await expect(page.locator('main h1')).toContainText('导入配置', settled)
    await expect(page.getByTestId('ip-new')).toHaveCount(0)
    await page.goto(`${serverURL}/import-profiles/${ids.profile}`)
    await expect(page.getByTestId('ip-save')).toHaveCount(0, settled)
    const denied = await aud.request.post(`${serverURL}/api/import-profiles`, { data: { profileName: 'x', customerId: ids.customer } })
    expect(denied.status()).toBe(403)
    const deniedPatch = await aud.request.patch(`${serverURL}/api/import-profiles/${ids.profile}`, { data: { profileName: 'hijack' } })
    expect(deniedPatch.status()).toBe(403)
    // 审计员没有「上传 BOM」权限点：预览接口 403
    const buffer = await sampleWorkbook()
    const preview = await aud.request.post(`${serverURL}/api/bom/import/preview`, { multipart: { file: { name: 'a.xlsx', mimeType: 'application/octet-stream', buffer }, spec: '{}' } })
    expect(preview.status()).toBe(403)
    await aud.close()
  })

  // 英文界面（词典第三轮接进来的这一批）：列表页、设计器的标签 / 表头 / 占位符 / 下拉，选文件之后的预览统计与「被跳过的行」。
  // 配置名、客户名，以及样本文件里的中文表头与描述是数据：不采集客户下拉、工作表下拉（选项里带着文件里的工作表名）、表体单元格
  test('英文界面：列表页与设计器的界面文字不含中文；预览统计与跳过的行是英文', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    await eng.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await eng.newPage()
    const dataSelects = '[data-testid="ip-customer"], [data-testid="ip-sheet"]'

    await page.goto(`${serverURL}/import-profiles`)
    await expect(page.locator('main h1'), 'IP_LIST_H1').toHaveText('BOM Import Profiles', settled)
    await expect(page.getByTestId('ip-new'), 'IP_NEW_BUTTON').toHaveText('New import profile')
    await expectEnglish(page, 'IP_LIST', { text: 'h1, h3, thead th, .button', attributes: ['title'] }, 6)

    await page.goto(`${serverURL}/import-profiles/new`)
    await expect(page.getByTestId('ip-name'), 'IP_EDITOR_READY').toBeVisible(settled)
    await expect(page.getByTestId('ip-pick-file'), 'IP_PICK_FILE').toHaveText('Pick a BOM file')
    await expect(page.getByText('No row filters.', { exact: true }), 'IP_NO_FILTERS').toBeVisible()
    // 工作表下拉的「自动（「客户BOM」优先）」里带着解析时优先认的那个工作表名，是约定下来的名字，不算界面文字漏翻
    await expectEnglish(page, 'IP_EDITOR_EMPTY', { text: 'h1, h3, label, th, button, legend, summary, p.muted', notWithin: dataSelects }, 20)

    // 选文件 → 采纳建议 → 加两条行过滤与一条推导：统计、表头、规则行里的叫法与占位符都是英文
    const buffer = await sampleWorkbook()
    await page.getByTestId('ip-file').setInputFiles({ name: `e2e-en-${marker}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
    // 统计一行先写叫法再写数量（Rows parsed: 5 · skipped by rules: 2 · will be imported: 3），数量是 1 时也没有单复数的毛病
    await expect(page.getByTestId('ip-preview-stats'), 'IP_PREVIEW_STATS').toContainText('Rows parsed: 5', settled)
    await page.getByTestId('ip-adopt').click()
    await page.getByTestId('ip-skip-total').click()
    await page.getByTestId('ip-skip-dnp').click()
    await page.getByTestId('ip-derived-qty').click()
    await expect(page.getByTestId('ip-preview-stats'), 'IP_PREVIEW_STATS_FILTERED').toContainText('will be imported: 3', settled)
    const skipped = page.getByTestId('ip-skipped')
    await expect(skipped, 'IP_SKIPPED').toContainText('Row 4', settled)
    await expect(skipped, 'IP_SKIPPED_SEPARATOR').toHaveText('Skipped rows: Row 4, Row 5')
    await expectEnglish(
      page,
      'IP_EDITOR_FILLED',
      { text: 'h1, h3, label, th, button, legend, summary, p.muted, thead th', notWithin: dataSelects },
      40,
    )
    await eng.close()
  })
})
