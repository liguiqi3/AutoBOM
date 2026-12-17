import { expect, test, type Browser } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import { createExportTemplate, createImportProfile, EXPORT_TEMPLATE_PRESETS, presetTemplate } from '../../src/modules/bom'
import { createMatchingProfile } from '../../src/modules/matching'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 转化方案串联（v0.20.0，BOM 转化自定义第四段收官）：
// 工程师在 /conversion-profiles/new 把导入配置 + 匹配方案 + 导出模板绑定成一套转化方案 →
// 列表页可见完整链路 → 上传页选客户并一键选用该方案，三项下拉自动填上且仍可单改；只读审计员只读、接口 403。
test.describe('全链路转化方案', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', auditor: '', importProfile: '', matchingProfile: '', exportTemplate: '', conversionProfile: '' }
  const emailOf = (name: string) => `e2e-cp-${marker}-${name}@autobom.test`
  const cpName = `E2E 转化方案 ${marker}`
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
      (await payload.create({ collection: 'customers', data: { name: `E2E 转化客户 ${marker}`, code: `E2E-CP-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    const addUser = async (email: string, role: string) =>
      String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })).id)
    ids.engineer = await addUser(emailOf('eng'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('aud'), await roleId(payload, 'auditor'))
    const engDoc = { ...(await payload.findByID({ collection: 'users', id: ids.engineer, depth: 0, overrideAccess: true })), collection: 'users' as const }

    ids.importProfile = (await createImportProfile(payload, engDoc as never, { profileName: `E2E-IP-${marker}`, customerId: ids.customer })).id
    ids.matchingProfile = (await createMatchingProfile(payload, engDoc as never, { name: `E2E-MP-${marker}`, customerId: ids.customer, policy: { version: 1, candidateLimit: 3 } })).id
    ids.exportTemplate = (await createExportTemplate(payload, engDoc as never, { ...presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh'), name: `E2E-ET-${marker}`, code: `e2e-cp-et-${marker}`, customerId: ids.customer })).id
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor].filter(Boolean)
    const targets = [...users, ids.customer, ids.importProfile, ids.matchingProfile, ids.exportTemplate, ids.conversionProfile].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM conversion_profiles WHERE customer_id = $1::uuid', [ids.customer])
    await pool.query('DELETE FROM bom_export_templates WHERE id = $1::uuid', [ids.exportTemplate])
    await pool.query('DELETE FROM matching_profiles WHERE id = $1::uuid', [ids.matchingProfile])
    await pool.query('DELETE FROM bom_import_profiles WHERE id = $1::uuid', [ids.importProfile])
    for (const id of users) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  test('工程师：新建转化方案串联三环节，上传页一键套用自动填充三项', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    const page = await eng.newPage()
    await page.goto(`${serverURL}/conversion-profiles/new`)
    await expect(page.getByTestId('cp-name')).toBeVisible(settled)
    await page.getByTestId('cp-name').fill(cpName)
    await page.getByTestId('cp-customer').selectOption(ids.customer)
    await page.getByTestId('cp-importProfile').selectOption(ids.importProfile)
    await page.getByTestId('cp-matchingProfile').selectOption(ids.matchingProfile)
    await page.getByTestId('cp-exportTemplate').selectOption(ids.exportTemplate)

    const [saveRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/conversion-profiles') && r.request().method() === 'POST'),
      page.getByTestId('cp-save').click(),
    ])
    expect(saveRes.status()).toBe(201)
    const saved = (await saveRes.json()) as { profile?: { id: string } }
    ids.conversionProfile = saved.profile?.id || ''
    expect(ids.conversionProfile).toBeTruthy()
    await page.waitForURL(/\/conversion-profiles\/[0-9a-f-]+$/, settled)

    // 列表页看到完整链路
    await page.goto(`${serverURL}/conversion-profiles`)
    const row = page.getByTestId(`cp-row-${ids.conversionProfile}`)
    await expect(row).toContainText(cpName, settled)
    await expect(row).toContainText(`E2E-IP-${marker}`, settled)
    await expect(row).toContainText(`E2E-MP-${marker}`, settled)
    await expect(row).toContainText(`E2E-ET-${marker}`, settled)

    // 上传页：选客户并一键套用转化方案 → 三个环节下拉全部自动填上
    await page.goto(`${serverURL}/bom-import`)
    await page.locator('select[name="customerId"]').selectOption(ids.customer)
    await page.getByTestId('conversion-profile-select').selectOption(ids.conversionProfile)
    await expect(page.locator('select[name="importProfileId"]')).toHaveValue(ids.importProfile, settled)
    await expect(page.getByTestId('matching-profile-select')).toHaveValue(ids.matchingProfile, settled)
    await expect(page.getByTestId('export-template-select')).toHaveValue(ids.exportTemplate, settled)
    await eng.close()
  })

  test('只读审计员：列表只读无新建按钮，接口写返回 403', async ({ browser }) => {
    const aud = await session(browser, emailOf('aud'))
    const page = await aud.newPage()
    await page.goto(`${serverURL}/conversion-profiles`)
    await expect(page.locator('main h1')).toContainText('转化方案', settled)
    await expect(page.getByTestId('cp-new')).toHaveCount(0)
    expect((await aud.request.post(`${serverURL}/api/conversion-profiles`, { data: { name: 'x', customerId: ids.customer } })).status()).toBe(403)
    expect((await aud.request.delete(`${serverURL}/api/conversion-profiles/${ids.conversionProfile}`)).status()).toBe(403)
    await aud.close()
  })

  // 英文界面（词典第三轮接进来的这一批）：列表页、设计器的标签 / 必填标记 / 表头。方案名、客户名与三个环节下拉里的
  // 配置名是数据：不采集表体单元格与这四个下拉
  test('英文界面：列表页与设计器的界面文字不含中文', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    await eng.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await eng.newPage()
    const dataSelects = ['cp-customer', 'cp-importProfile', 'cp-matchingProfile', 'cp-exportTemplate'].map((id) => `[data-testid="${id}"]`).join(', ')

    await page.goto(`${serverURL}/conversion-profiles`)
    await expect(page.locator('main h1'), 'CP_LIST_H1').toHaveText('BOM Conversion Profiles', settled)
    await expect(page.getByTestId('cp-new'), 'CP_NEW_BUTTON').toHaveText('New conversion profile')
    await expectEnglish(page, 'CP_LIST', { text: 'h1, h3, p.muted, thead th, .button' }, 6)

    await page.goto(`${serverURL}/conversion-profiles/new`)
    await expect(page.getByTestId('cp-name'), 'CP_EDITOR_READY').toBeVisible(settled)
    await expect(page.locator('label[for="cp-name"]'), 'CP_NAME_LABEL').toHaveText('Profile *')
    await expect(page.locator('label[for="cp-customer"]'), 'CP_CUSTOMER_LABEL').toHaveText('Customer *')
    // 三个环节下拉的第一项是「按默认」
    await expect(page.getByTestId('cp-importProfile').locator('option').first(), 'CP_FALLBACK_OPTION').toHaveText('default')
    await expectEnglish(page, 'CP_EDITOR', { text: 'h1, h3, label, p.muted, .et-check', notWithin: dataSelects }, 10)
    await eng.close()
  })
})
