import { expect, test, type Browser } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { cjk, expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 匹配方案可视化设计器（v0.19.0，BOM 转化自定义第三段）：
// 工程师从「严格 PN」预设新建 → 调整候选数 → 关掉描述关键词回退 → 在一份真实 BOM 上试跑对比（基线有候选、方案无候选）→
// 保存 → BOM 详情页重跑匹配时能选到它；只读审计员只读、接口 403
test.describe('匹配方案可视化设计器', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', auditor: '', material: '', stored: '', bom: '', run: '', row: '', profile: '' }
  const emailOf = (name: string) => `e2e-mp-${marker}-${name}@autobom.test`
  const profileName = `E2E 匹配方案 ${marker}`
  const pn = `E2E-MP-${marker}-PN`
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
      (await payload.create({ collection: 'customers', data: { name: `E2E 方案客户 ${marker}`, code: `E2E-MP-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    const addUser = async (email: string, role: string) =>
      String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })).id)
    ids.engineer = await addUser(emailOf('eng'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('aud'), await roleId(payload, 'auditor'))
    ids.material = String(
      (await payload.create({ collection: 'materials', data: { materialCode: `E2E-MP-${marker}`, normalizedName: '贴片电阻 10K 0603', manufacturerPN: pn, category: '电阻', defaultPackage: '0603' }, overrideAccess: true })).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `e2e-mp-${marker}.xlsx`, originalFilename: `e2e-mp-${marker}.xlsx`, size: 64, sha256: `mp-${marker}`, storageKey: `e2e/mp-${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.stored, customer: ids.customer, versionLabel: `e2e-mp-${marker}.xlsx`, hash: `mp-${marker}`, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 1, matchedRows: 1 } },
          overrideAccess: true,
        })
      ).id,
    )
    ids.row = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.customer, rowNo: 1, rawData: { 厂商料号: pn }, refdes: 'R1', manufacturerPN: pn, description: '贴片电阻 10K 0603', currentStatus: 'matched', normalizedData: { parameterHints: { category: '电阻', package: '0603' } } },
          overrideAccess: true,
        })
      ).id,
    )
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor].filter(Boolean)
    const targets = [...users, ids.customer, ids.bom, ids.run, ids.row, ids.stored, ids.material, ids.profile].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM matching_candidates WHERE bom_row_id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM matching_profiles WHERE id = $1::uuid', [ids.profile])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM bom_rows WHERE id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM matching_runs WHERE bom_file_id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
    for (const id of users) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  test('工程师：从预设新建、调参、试跑对比、保存；BOM 详情页重跑时能选到方案', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    const page = await eng.newPage()
    await page.goto(`${serverURL}/matching-profiles`)
    await expect(page.locator('main h1')).toContainText('匹配方案', settled)

    // 从「严格 PN」预设进入设计器：模糊匹配与描述关键词已关
    await page.getByTestId('mp-preset-strict-pn').click()
    await expect(page.getByTestId('mp-name')).toBeVisible(settled)
    await expect(page.getByTestId('mp-bool-pnFuzzyEnabled')).not.toBeChecked(settled)
    await expect(page.getByTestId('mp-bool-descriptorEnabled')).not.toBeChecked(settled)
    await page.getByTestId('mp-name').fill(profileName)
    await page.getByTestId('mp-customer').selectOption(ids.customer)
    // 调候选数：预设本身就是 3 项调整（关模糊、关描述关键词、候选数 3）；把候选数改成 2 仍是同一项，所以还是 3
    await page.getByTestId('mp-num-candidateLimit').fill('2')
    await expect(page.getByTestId('mp-tuned-count')).toContainText('3', settled)
    // 再把真值表策略关掉 → 4 项
    await page.getByTestId('mp-strategy-truth-enabled').uncheck()
    await expect(page.getByTestId('mp-tuned-count')).toContainText('4', settled)

    // 试跑对比：选那份只有 PN 命中的 BOM——基线有 1 个候选，方案关掉真值不影响但候选数 2 仍是 1 个，结果一致；
    // 再关掉 PN 策略后那一行失去候选
    await page.getByTestId('mp-trial-bom').selectOption(ids.bom)
    const [trialRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/matching-profiles/trial') && r.request().method() === 'POST'),
      page.getByTestId('mp-trial-run').click(),
    ])
    expect(trialRes.status()).toBe(200)
    await expect(page.getByTestId('mp-trial-summary')).toContainText('前 1 行', settled)
    await expect(page.getByTestId('mp-trial-nochange')).toBeVisible(settled)
    await page.getByTestId('mp-strategy-pn-enabled').uncheck()
    const [trialRes2] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/matching-profiles/trial') && r.request().method() === 'POST'),
      page.getByTestId('mp-trial-run').click(),
    ])
    expect(trialRes2.status()).toBe(200)
    await expect(page.getByTestId('mp-trial-summary')).toContainText('1 行失去候选', settled)
    await expect(page.getByTestId('mp-trial-row')).toHaveCount(1, settled)
    await expect(page.getByTestId('mp-trial-row')).toContainText('没有候选', settled)

    // 保存 → 跳到编辑页；列表里看得到
    const [saveRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/matching-profiles') && r.request().method() === 'POST'),
      page.getByTestId('mp-save').click(),
    ])
    expect(saveRes.status()).toBe(201)
    const saved = (await saveRes.json()) as { profile?: { id: string; policy?: { candidateLimit?: number; disabled?: string[] } } }
    ids.profile = saved.profile?.id || ''
    expect(ids.profile).toBeTruthy()
    expect(saved.profile?.policy?.candidateLimit).toBe(2)
    expect(saved.profile?.policy?.disabled).toContain('pn')
    await page.waitForURL(/\/matching-profiles\/[0-9a-f-]+$/, settled)
    await page.goto(`${serverURL}/matching-profiles`)
    await expect(page.getByTestId(`mp-row-${ids.profile}`)).toContainText(profileName, settled)

    // BOM 详情页：重跑按钮旁出现方案选择器
    await page.goto(`${serverURL}/bom/${ids.bom}`)
    const select = page.getByTestId('matching-profile-select')
    await expect(select).toBeVisible(settled)
    await select.selectOption(ids.profile)
    // 重跑接口按所选方案受理（入队前校验归属与状态）
    const rerun = await eng.request.post(`${serverURL}/api/matching-runs/${ids.run}/rerun`, { data: { matchingProfileId: ids.profile } })
    expect(rerun.status()).toBe(200)
    const rerunJson = (await rerun.json()) as { matchingProfileId?: string }
    expect(rerunJson.matchingProfileId).toBe(ids.profile)
    await eng.close()
  })

  test('只读审计员：看得到列表与设计器但没有写入口；接口写入 403；可以试跑', async ({ browser }) => {
    const aud = await session(browser, emailOf('aud'))
    const page = await aud.newPage()
    await page.goto(`${serverURL}/matching-profiles`)
    await expect(page.locator('main h1')).toContainText('匹配方案', settled)
    await expect(page.getByTestId('mp-new-blank')).toHaveCount(0)
    await page.goto(`${serverURL}/matching-profiles/${ids.profile}`)
    await expect(page.getByTestId('mp-save')).toHaveCount(0, settled)
    const denied = await aud.request.post(`${serverURL}/api/matching-profiles`, { data: { name: 'x', customerId: ids.customer } })
    expect(denied.status()).toBe(403)
    expect((await aud.request.patch(`${serverURL}/api/matching-profiles/${ids.profile}`, { data: { name: 'hijack' } })).status()).toBe(403)
    expect((await aud.request.delete(`${serverURL}/api/matching-profiles/${ids.profile}`)).status()).toBe(403)
    // 审计员有 bom.read：可以试跑（只读）
    const trial = await aud.request.post(`${serverURL}/api/matching-profiles/trial`, { data: { bomFileId: ids.bom, policy: { version: 1 } } })
    expect(trial.status()).toBe(200)
    await aud.close()
  })

  // 英文界面（词典第三轮接进来的这一批）：列表页、设计器的标签 / 表头 / 策略说明 / 下拉、试跑对比的摘要与表头；
  // 从预设建出来的方案名称与说明跟随界面语言。方案名、客户名、物料名与样本 BOM 的描述是数据：
  // 不采集客户下拉、试跑 BOM 的下拉与表体单元格
  test('英文界面：列表页与设计器的界面文字不含中文；预设建出来的方案名称与说明跟随界面语言', async ({ browser }) => {
    const eng = await session(browser, emailOf('eng'))
    await eng.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await eng.newPage()
    const dataSelects = '[data-testid="mp-customer"], [data-testid="mp-trial-bom"]'

    await page.goto(`${serverURL}/matching-profiles`)
    await expect(page.locator('main h1'), 'MP_LIST_H1').toHaveText('BOM Matching Profiles', settled)
    const card = page.locator('.et-preset-card').filter({ has: page.getByTestId('mp-preset-strict-pn') })
    await expect(card.locator('strong'), 'MP_PRESET_NAME').toHaveText('Strict PN (no fuzzy)')
    await expectEnglish(page, 'MP_LIST', { text: 'h1, h3, p.muted, .et-preset-card strong, .et-preset-card p, thead th, .et-list-bar button, .button' }, 10)

    // 从预设新建：名称与说明跟随界面语言（之前不论界面语言都写成中文）
    await page.getByTestId('mp-preset-strict-pn').click()
    await expect(page.getByTestId('mp-name'), 'MP_PRESET_PROFILE_NAME').toHaveValue('Strict PN (no fuzzy)', settled)
    await expect(page.locator('#mp-desc'), 'MP_PRESET_PROFILE_DESC').toHaveValue(
      'Disables fuzzy PN matching and the descriptor fallback; keeps exact / alias hits and parameter matches only.',
    )
    await expect(page.locator('label[for="mp-name"]'), 'MP_NAME_LABEL').toHaveText('Profile *')
    // 设计器：基本信息、策略表（表头、说明）、分值输入的占位、物料过滤
    await expectEnglish(page, 'MP_EDITOR', { text: 'h1, h3, label, th, button, legend, summary, p.muted, span.muted', notWithin: dataSelects }, 40)

    // 试跑对比：摘要、表头与「结果一致」的说明是英文
    await page.getByTestId('mp-trial-bom').selectOption(ids.bom)
    const [trialRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/matching-profiles/trial') && r.request().method() === 'POST'),
      page.getByTestId('mp-trial-run').click(),
    ])
    expect(trialRes.status(), 'MP_TRIAL_STATUS').toBe(200)
    const panel = page.getByTestId('mp-trial-panel')
    await expect(panel.getByTestId('mp-trial-summary'), 'MP_TRIAL_SUMMARY').not.toContainText(cjk, settled)
    // 样本只有 1 行：英文用单数（带数量的词条在数量为 1 时取「键.one」）
    await expect(panel.getByTestId('mp-trial-summary'), 'MP_TRIAL_SUMMARY_SINGULAR').toContainText('First row:', settled)
    // 试跑面板：摘要、表头与按钮是界面文字；试跑 BOM 的下拉里是文件名与客户名（数据），面板之外的策略表已经查过
    await expectEnglish(
      page,
      'MP_TRIAL',
      { text: '[data-testid="mp-trial-panel"] h3, [data-testid="mp-trial-panel"] p.muted, [data-testid="mp-trial-panel"] th, [data-testid="mp-trial-panel"] button', notWithin: dataSelects },
      6,
    )
    await eng.close()
  })
})
