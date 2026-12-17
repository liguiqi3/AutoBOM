import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { generateTotpCode } from '../../src/lib/security/totp'
import { enableTotpForUser, setupTotpForUser } from '../../src/modules/identity'
import { getDbPool } from '../../src/lib/db/pool'
import config from '@/payload.config'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'

// 开了两步验证的账号用短信验证码登录（2026-12-06 起）：验证码之后页面还要动态码，输错留在登录页，输对进工作台。
// 短信提供方是 mock（仓库默认）：短信不会真的发出去，接口把验证码作为 devCode 带回、页面显示出来。
// 生产模式下要显式设 MESSAGING_EXPOSE_MOCK_CODE=true 才会带回——流水线与本机的生产模式跑法都设了
test.describe('短信验证码登录与两步验证', () => {
  test.describe.configure({ mode: 'serial' })
  const email = `e2e-sms2fa-${Date.now()}@autobom.local`
  const password = 'SmsTwoFa@123456'
  // 1 + 9 + 九位时间戳尾巴：满足手机号格式，又不与别的用例撞号
  const phone = `19${String(Date.now()).slice(-9)}`
  let secret = ''
  let userId = ''

  test.beforeAll(async () => {
    const payload = await getPayload({ config: await config })
    const user = await payload.create({
      collection: 'users',
      data: {
        email,
        username: `e2e_sms2fa_${String(Date.now()).slice(-8)}`,
        password,
        role: await roleId(payload, 'user'),
        status: 'active',
        _verified: true,
        phone,
      },
      overrideAccess: true,
    })
    userId = String(user.id)
    const actor = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
    const setup = await setupTotpForUser(payload, actor as never)
    await enableTotpForUser(payload, { actor: actor as never, code: generateTotpCode(setup.secret) })
    secret = setup.secret as string
  })

  test.afterAll(async () => {
    // 只清理这条用例自己的东西：验证码记录先按手机号查出 ID 再按 ID 删；账号按 ID 删
    const pool = getDbPool()
    const tokens = await pool.query<{ id: string }>('SELECT id FROM verification_tokens WHERE target = $1', [phone])
    const tokenIds = tokens.rows.map((row) => row.id)
    if (tokenIds.length > 0) await pool.query('DELETE FROM verification_tokens WHERE id = ANY($1::uuid[])', [tokenIds])
    const payload = await getPayload({ config: await config })
    const auditIds = await pool.query<{ id: string }>('SELECT id FROM audit_logs WHERE actor_id = $1::uuid OR target_id = $2', [userId, userId])
    const ids = auditIds.rows.map((row) => row.id)
    if (ids.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [ids])
    if (userId) await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
  })

  test('验证码之后要动态码：输错留在登录页且可以重试，输对进入工作台', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    await page.getByRole('tab', { name: '短信验证码登录' }).click()
    await page.locator('#phone').fill(phone)
    await page.getByRole('button', { name: '获取验证码' }).click()

    // mock 下页面上直接显示验证码（表单底部还有一行同样带 muted 样式的链接，所以按文字定位）
    const shown = page.getByText(/验证码已生成|Code generated/)
    await expect(shown).toContainText(/\d{6}/, { timeout: 30_000 })
    const code = ((await shown.textContent()) as string).match(/\d{6}/) as RegExpMatchArray
    await page.locator('#code').fill(code[0])
    await page.locator('button[type="submit"]').click()

    // 第一步通过：动态码输入框出现，仍在登录页；手机号变成只读，验证码输入框收起
    await expect(page.getByTestId('login-totp-input')).toBeVisible({ timeout: 30_000 })
    await expect(page).toHaveURL(/\/login/)
    await expect(page.locator('#phone')).toHaveJSProperty('readOnly', true)
    await expect(page.locator('#code')).toHaveCount(0)

    // 输错动态码：提示错误，输入框还在
    await page.getByTestId('login-totp-input').fill('000000')
    await page.locator('button[type="submit"]').click()
    await expect(page.locator('form [role="alert"]')).toContainText('双因素验证码无效', { timeout: 30_000 })
    await expect(page.getByTestId('login-totp-input')).toBeVisible()

    // 输对：进入工作台
    await page.getByTestId('login-totp-input').fill(generateTotpCode(secret))
    await page.locator('button[type="submit"]').click()
    await page.waitForURL('**/dashboard', { timeout: 30_000 })
  })
})
