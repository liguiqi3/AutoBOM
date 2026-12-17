import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import { dictionaries } from '@/i18n/dictionaries'
import { getDbPool } from '@/lib/db/pool'
import config from '@/payload.config'
import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'

const base = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 账号上的通知语言（清单第 159 节）：账号安全页上选一种语言、保存，刷新后还在，库里存的也是它；
// 英文界面下这一块没有中文、下拉里还是刚才选的语言；不在六种语言里的取值接口回 422；最后改回「跟随系统默认」。
// 自建一个账号，收尾按 ID 删。
// 每条用例自己把前置条件补齐（见 ensureSaved）：前面某一条失败之后 Playwright 会换一个新进程接着跑后面的用例，
// beforeAll 跟着重跑、建的是一个新账号——第 159 节第一次跑就栽在这里，后面两条读到的空值是新账号的初始值
test.describe('账号上的通知语言', () => {
  const marker = Date.now().toString(36)
  const email = `e2e-nloc-${marker}@autobom.test`
  const userIds: string[] = []
  let page: Page

  const stored = async () =>
    (await getDbPool().query<{ notification_locale: string | null }>('SELECT notification_locale FROM users WHERE id = $1', [userIds[0]])).rows[0]
      .notification_locale

  test.beforeAll(async ({ browser }) => {
    const payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `nloc_${marker}`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(user.id))

    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(base) })
    page = await context.newPage()
    await page.goto(`${base}/login`)
    await page.fill('#identifier', email)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')
  })

  test.afterAll(async () => {
    await getDbPool().query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, userIds])
    await getDbPool().query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  })

  // 界面切成英文（cookie 幂等）并打开账号安全页
  const openInEnglish = async () => {
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    await page.goto(`${base}/account/security`)
    await expect(page.getByTestId('notification-locale-select')).toBeVisible()
  }

  // 库里的通知语言不是 wanted 时，在页面上选它、保存，等到「已保存」的提示（英文界面）
  const ensureSaved = async (wanted: string) => {
    await openInEnglish()
    if ((await stored()) === wanted) return
    await page.getByTestId('notification-locale-select').selectOption(wanted)
    await page.getByTestId('notification-locale-save').click()
    await expect(page.getByRole('status')).toHaveText('Notification language saved.')
    expect(await stored(), `ENSURE_${wanted}`).toBe(wanted)
  }

  test('选一种语言保存，刷新后还在', async () => {
    await page.goto(`${base}/account/security`)
    const select = page.getByTestId('notification-locale-select')
    await expect(select).toBeVisible()
    // 新账号没有设置：下拉停在「跟随系统默认」，没有改动时保存按钮点不了
    await expect(select).toHaveValue('')
    const save = page.getByTestId('notification-locale-save')
    await expect(save).toBeDisabled()
    await expect(page.getByTestId('notification-locale-desc')).toHaveText(dictionaries.zh['sec.notifyLocaleDesc'])
    // 选项：跟随系统默认，加上六种语言各自的名字
    await expect(select.locator('option')).toHaveText(['跟随系统默认（中文）', '中文', 'English', '日本語', 'Français', 'Deutsch', '한국어'])

    await select.selectOption('en')
    await expect(save).toBeEnabled()
    await save.click()
    await expect(page.getByRole('status')).toHaveText('通知语言已保存。')
    await expect(save).toBeDisabled()
    expect(await stored(), 'STORED_EN').toBe('en')

    await page.reload()
    await expect(select).toHaveValue('en')
    await expect(save).toBeDisabled()
  })

  test('英文界面下这一块没有中文，下拉里还是刚才选的语言', async () => {
    await ensureSaved('en')
    await openInEnglish()
    const select = page.getByTestId('notification-locale-select')
    await expect(select).toHaveValue('en')
    await expect(page.getByTestId('notification-locale-desc')).toHaveText(dictionaries.en['sec.notifyLocaleDesc'])
    await expect(page.getByTestId('notification-locale-save')).toHaveText('Save')
    // 选项写每种语言自己的名字（中文、English、日本語……），是有意的：下拉里的文字不在采集范围里（同页头的语言切换器）
    await expect(select.locator('option')).toHaveText(['System default (Chinese)', '中文', 'English', '日本語', 'Français', 'Deutsch', '한국어'])
    const texts = await expectEnglish(page, 'NLOC_CARD', {
      text: '[data-testid="account-security-page"] h3, [data-testid="account-security-page"] p, [data-testid="account-security-page"] button',
      notWithin: '[data-testid="notification-locale-select"]',
    })
    expect(texts, 'NLOC_TITLE').toContain('Notification language')
    // 这一步之后库里的值没有被别的写入冲掉
    expect(await stored(), 'STORED_AFTER_ENGLISH').toBe('en')
  })

  test('不在六种语言里的取值回 422，原先的值不动', async () => {
    await ensureSaved('en')
    const res = await page.evaluate(async () => {
      const response = await fetch('/api/auth/notification-locale', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale: 'xx' }) })
      return { status: response.status, body: (await response.json()) as { success?: boolean; message?: string } }
    })
    expect(res.status, 'INVALID_STATUS').toBe(422)
    expect(res.body.success).toBe(false)
    expect(await stored(), 'INVALID_STORED').toBe('en')
  })

  test('改回「跟随系统默认」', async () => {
    await ensureSaved('fr')
    const select = page.getByTestId('notification-locale-select')
    await expect(select).toHaveValue('fr')
    await select.selectOption('')
    await page.getByTestId('notification-locale-save').click()
    await expect(page.getByRole('status')).toHaveText('Notification language saved.')
    expect(await stored(), 'STORED_DEFAULT').toBeNull()
    await page.reload()
    await expect(select).toHaveValue('')
    await expect(page.getByTestId('notification-locale-save')).toBeDisabled()
  })
})
