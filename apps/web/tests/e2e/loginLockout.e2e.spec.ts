import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { SECOND_FACTOR_MESSAGES } from '../../src/lib/auth/secondFactor'
import { localizeApiMessage } from '../../src/i18n/apiMessages'
import { API_MESSAGES_FOUR } from '../../src/i18n/apiMessagesFour'
import { generateTotpCode } from '../../src/lib/security/totp'
import { enableTotpForUser, SECOND_FACTOR_MAX_ATTEMPTS, setupTotpForUser } from '../../src/modules/identity'
import { getDbPool } from '../../src/lib/db/pool'
import config from '@/payload.config'
import { roleId } from '../helpers/roles'
import { sameOriginHeaders } from '../helpers/sameOriginHeaders'

const serverURL = 'http://localhost:3000'
const password = 'Lockout@123456'
const wrongPassword = 'NotThePassword#1'

// 密码登录如实回 Payload 自带的临时锁定；动态码按账号、按登录路径限次（2026-12-06 起）；没注册的邮箱回得和注册了的账号一样。
// 界面只负责把接口的文案显示出来，这几条用例守的是「输错之后页面说的是真话」：此前锁定期间密码输对了也显示「邮箱或密码不正确」，
// 没注册的邮箱则一直显示密码错误、从不锁定——从页面上就看得出邮箱有没有注册
test.describe('密码登录的临时锁定与动态码限次', () => {
  const marker = Date.now().toString(36)
  const created: string[] = []
  // 用到的不存在的邮箱（它们的审计以邮箱本身定位目标，收尾时按邮箱删）
  const ghostEmails: string[] = []

  const createUser = async () => {
    const payload = await getPayload({ config: await config })
    const n = created.length + 1
    const email = `e2e-lock-${marker}-${n}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `e2e_lock_${marker}_${n}`, password, role: await roleId(payload, 'user'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    const userId = String(user.id)
    created.push(userId)
    return { payload, email, userId }
  }

  test.afterAll(async () => {
    // 只清这条用例自己的东西：审计先按条件查出 ID 再按 ID 删，账号按 ID 删
    const pool = getDbPool()
    if (ghostEmails.length > 0) {
      const ghostAudits = await pool.query<{ id: string }>('SELECT id FROM audit_logs WHERE target_id = ANY($1::text[])', [ghostEmails])
      const ghostIds = ghostAudits.rows.map((row) => row.id)
      if (ghostIds.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [ghostIds])
    }
    if (created.length === 0) return
    const audits = await pool.query<{ id: string }>('SELECT id FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created, created])
    const ids = audits.rows.map((row) => row.id)
    if (ids.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [ids])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created])
  })

  test('没注册的邮箱连续输错 5 次之后：页面说的和注册了的账号一样', async ({ page }) => {
    const ghost = `e2e-lock-${marker}-nobody@autobom.local`
    ghostEmails.push(ghost)
    await page.goto(`${serverURL}/login`)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await page.locator('#identifier').fill(ghost)
      await page.locator('#password').fill(wrongPassword)
      await page.locator('button[type="submit"]').click()
      await expect(page.locator('form [role="alert"]')).toContainText('邮箱或密码不正确', { timeout: 30_000 })
    }

    // 第 6 次：和注册了的账号锁住时说的是同一句，照旧留在登录页
    await page.locator('#identifier').fill(ghost)
    await page.locator('#password').fill(wrongPassword)
    await page.locator('button[type="submit"]').click()
    await expect(page.locator('form [role="alert"]')).toContainText('账号已临时锁定', { timeout: 30_000 })
    await expect(page).toHaveURL(/\/login/)
  })

  test('连续输错 5 次之后：密码输对了，页面也如实说账号临时锁定', async ({ page }) => {
    const { email } = await createUser()
    await page.goto(`${serverURL}/login`)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await page.locator('#identifier').fill(email)
      await page.locator('#password').fill(wrongPassword)
      await page.locator('button[type="submit"]').click()
      await expect(page.locator('form [role="alert"]')).toContainText('邮箱或密码不正确', { timeout: 30_000 })
    }

    // 第 6 次密码是对的：如实地说明账号临时锁定，还留在登录页
    await page.locator('#identifier').fill(email)
    await page.locator('#password').fill(password)
    await page.locator('button[type="submit"]').click()
    await expect(page.locator('form [role="alert"]')).toContainText('账号已临时锁定', { timeout: 30_000 })
    await expect(page).toHaveURL(/\/login/)
  })

  test(`动态码输错 ${SECOND_FACTOR_MAX_ATTEMPTS} 次之后：输对了，页面也如实说尝试次数过多`, async ({ page, request }) => {
    const { payload, email, userId } = await createUser()
    const actor = await payload.findByID({ collection: 'users', id: userId, depth: 1, overrideAccess: true })
    const setup = await setupTotpForUser(payload, actor as never)
    await enableTotpForUser(payload, { actor: actor as never, code: generateTotpCode(setup.secret) })

    // 次数走接口刷满（密码一直是对的，不会触发密码的锁定）
    for (let attempt = 0; attempt < SECOND_FACTOR_MAX_ATTEMPTS; attempt += 1) {
      const response = await request.post(`${serverURL}/api/auth/login`, {
        headers: { origin: serverURL },
        data: { identifier: email, password, totpCode: '000000' },
      })
      expect(response.status()).toBe(401)
    }

    await page.goto(`${serverURL}/login`)
    await page.locator('#identifier').fill(email)
    await page.locator('#password').fill(password)
    await page.locator('button[type="submit"]').click()
    const totp = page.getByTestId('login-totp-input')
    await expect(totp).toBeVisible({ timeout: 30_000 })
    await totp.fill(generateTotpCode(setup.secret as string))
    await page.locator('button[type="submit"]').click()
    await expect(page.locator('form [role="alert"]')).toContainText('动态码尝试次数过多', { timeout: 30_000 })
    await expect(page).toHaveURL(/\/login/)
  })

  // 这几句 2026-12-11 之前是登录接口自己拼的响应：词典里早有译文，运行时取不到，五种语言下都是中文。
  // 期望的文字从词典取；文案里的秒数与响应头 Retry-After 里的那一个同源。带参数的两句经与接口同一个取词函数取出来：
  // 译文里带着单复数标记（seconde{+s}），接口回的是按秒数解析之后的整句，不能拿表里的原文直接比
  // 来源地址单独给一个（x-forwarded-for）：这一条要连发十几次登录，不占别的用例那一个地址的每分钟额度
  test('要动态码、动态码不对、动态码限次与账号临时锁定：文案跟着请求的语言，requires2FA 与 Retry-After 照带', async ({ request }) => {
    const { payload, email, userId } = await createUser()
    const actor = await payload.findByID({ collection: 'users', id: userId, depth: 1, overrideAccess: true })
    const setup = await setupTotpForUser(payload, actor as never)
    await enableTotpForUser(payload, { actor: actor as never, code: generateTotpCode(setup.secret) })
    const headers = (locale: string) => ({ ...sameOriginHeaders(serverURL), 'x-forwarded-for': '203.0.113.7', cookie: `autobom-locale=${locale}; payload-lng=${locale}` })
    const signIn = (locale: string, identifier: string, data: Record<string, string>) =>
      request.post(`${serverURL}/api/auth/login`, { headers: headers(locale), data: { identifier, ...data } })

    // 密码对了、没给动态码：要动态码的那一句（日文）
    const required = await signIn('ja', email, { password })
    expect(required.status(), 'TOTP_REQUIRED_STATUS').toBe(401)
    expect((await required.json()) as { requires2FA?: boolean; message: string }, 'TOTP_REQUIRED_JA').toEqual({
      success: false,
      requires2FA: true,
      message: API_MESSAGES_FOUR[SECOND_FACTOR_MESSAGES.required].ja,
    })

    // 动态码不对（韩文）
    const wrong = await signIn('ko', email, { password, totpCode: '000000' })
    expect(wrong.status(), 'TOTP_WRONG_STATUS').toBe(401)
    expect((await wrong.json()) as { requires2FA?: boolean; message: string }, 'TOTP_WRONG_KO').toEqual({
      success: false,
      requires2FA: true,
      message: API_MESSAGES_FOUR[SECOND_FACTOR_MESSAGES.wrong].ko,
    })

    // 次数刷满（上一步已经用掉一次）：再输一次就超限，这一次带法文的语言 cookie
    for (let attempt = 1; attempt < SECOND_FACTOR_MAX_ATTEMPTS; attempt += 1) {
      expect((await signIn('zh', email, { password, totpCode: '000000' })).status(), 'TOTP_WRONG_BEFORE_LIMIT').toBe(401)
    }
    const limited = await signIn('fr', email, { password, totpCode: generateTotpCode(setup.secret as string) })
    expect(limited.status(), 'TOTP_LIMIT_STATUS').toBe(429)
    const limitSeconds = String(limited.headers()['retry-after'])
    expect(limitSeconds, 'TOTP_LIMIT_RETRY_AFTER').toMatch(/^\d+$/)
    expect((await limited.json()) as { requires2FA?: boolean; message: string }, 'TOTP_LIMIT_FR').toEqual({
      success: false,
      requires2FA: true,
      message: localizeApiMessage(`动态码尝试次数过多，请在 ${limitSeconds} 秒后重试。`, 'fr').text,
    })

    // 账号临时锁定：另一个账号连续输错 5 次，第 6 次密码输对了，带德文的语言 cookie
    const other = await createUser()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await signIn('zh', other.email, { password: wrongPassword })).status(), 'WRONG_PASSWORD_BEFORE_LOCK').toBe(401)
    }
    const sixth = await signIn('de', other.email, { password })
    expect(sixth.status(), 'LOCKED_STATUS').toBe(429)
    const lockSeconds = String(sixth.headers()['retry-after'])
    expect(lockSeconds, 'LOCKED_RETRY_AFTER').toMatch(/^\d+$/)
    expect((await sixth.json()) as { success: boolean; message: string }, 'LOCKED_DE').toEqual({
      success: false,
      message: localizeApiMessage(`登录失败次数过多，账号已临时锁定，请在 ${lockSeconds} 秒后重试。`, 'de').text,
    })
  })
})
