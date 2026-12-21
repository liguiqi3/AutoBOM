import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { REGISTER_TERMS_VERSION } from '../../src/lib/settings'
import { clientHeaders } from '../helpers/clientHeaders'

const base = 'http://localhost:3000'
const PASSWORD = 'Register@123456'

// 自助注册（资料这一轮）的端到端：条款页与注册表单的条款勾选、显示名、
// 注册邀请码（系统设置里填了才显示输入框、带错被拒、带对过）、蜜罐字段（机器人填了回成功但不建号）、
// 邮箱路径仍是「注册 → 页面显示验证码 → 激活」。系统设置改完要恢复原值（注册开关与邮件通道在别的用例也要用）
test.describe('自助注册：条款、邀请码与蜜罐', () => {
  const marker = Date.now().toString(36)
  const savedSettings: { invite: string; enabled: boolean } = { invite: '', enabled: true }
  const createdEmails: string[] = []

  const setInvite = async (value: string) => {
    const payload = await getPayload({ config })
    await payload.updateGlobal({ slug: 'system-settings', data: { registrationInviteCode: value } as never, overrideAccess: true })
  }

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const settings = (await payload.findGlobal({ slug: 'system-settings', overrideAccess: true })) as { registrationInviteCode?: string; enableSelfRegistration?: boolean }
    savedSettings.invite = settings.registrationInviteCode ?? ''
    savedSettings.enabled = settings.enableSelfRegistration ?? true
    await payload.updateGlobal({ slug: 'system-settings', data: { registrationInviteCode: '', enableSelfRegistration: true } as never, overrideAccess: true })
  })

  test.afterAll(async () => {
    const payload = await getPayload({ config })
    await payload.updateGlobal({
      slug: 'system-settings',
      data: { registrationInviteCode: savedSettings.invite, enableSelfRegistration: savedSettings.enabled } as never,
      overrideAccess: true,
    })
    for (const mail of createdEmails) {
      const found = await payload.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
      for (const doc of found.docs) await payload.delete({ collection: 'users', id: doc.id, overrideAccess: true }).catch(() => undefined)
    }
  })

  const fillAndSubmit = async (page: Page, mail: string, extra: Record<string, string> = {}) => {
    await page.goto(`${base}/register`)
    await page.locator('#email').fill(mail)
    await page.locator('#password').fill(PASSWORD)
    await page.locator('#confirmPassword').fill(PASSWORD)
    for (const [selector, value] of Object.entries(extra)) await page.locator(selector).fill(value)
    await page.locator('input[name="agreeTerms"]').check()
    await page.getByRole('button', { name: '创建账号' }).click()
  }

  test('条款页是静态文字：六种语言的界面都能打开，写明这是示例条款', async ({ page }) => {
    await page.goto(`${base}/terms`)
    await expect(page.getByTestId('terms-page')).toContainText('示例条款')
    // 英文界面下没有中文（terms.* 六种语言都有）
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    await page.goto(`${base}/terms`)
    await expect(page.getByTestId('terms-page')).toContainText('sample terms')
    await expect(page.getByTestId('terms-page')).not.toContainText(/[\u3400-\u9fff]/)
  })

  test('注册表单带显示名与条款勾选；勾选框不勾时浏览器拦截，注册成功记录条款时间与版本', async ({ page, request }) => {
    // 条款页从注册表单的链接可达
    await page.goto(`${base}/register`)
    await expect(page.locator('a[href="/terms"]')).toBeVisible()

    const mail = `e2e-reg-terms-${marker}@autobom.test`
    await page.goto(`${base}/register`)
    await page.locator('#email').fill(mail)
    await page.locator('#password').fill(PASSWORD)
    await page.locator('#confirmPassword').fill(PASSWORD)
    await page.locator('#displayName').fill('端到端显示名')
    // 不勾条款：浏览器表单校验拦下，请求根本不发
    await page.getByRole('button', { name: '创建账号' }).click()
    await expect(page.locator('input[name="agreeTerms"]')).toBeVisible()
    const payload0 = await getPayload({ config })
    const none = await payload0.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
    expect(none.docs).toHaveLength(0)

    // 勾上条款再提交：mock 邮件通道下页面显示验证码，账号先建出来（待验证）、记录条款时间与版本
    await page.locator('input[name="agreeTerms"]').check()
    await page.getByRole('button', { name: '创建账号' }).click()
    await expect(page.getByRole('heading', { name: '验证邮箱' })).toBeVisible({ timeout: 30_000 })
    createdEmails.push(mail)
    const payload = await getPayload({ config })
    const user = await payload.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
    expect(user.docs[0]?.termsAcceptedAt).toBeTruthy()
    // 版本号取常量（lib/settings）：条款改版换号时断言跟着常量走，不用记得改这里
    expect(user.docs[0]?.termsVersion).toBe(REGISTER_TERMS_VERSION)
    expect(user.docs[0]?.displayName).toBe('端到端显示名')
    expect(String(user.docs[0]?.publicId)).toMatch(/^U[0-9A-HJ-KM-NP-TV-Z]{8}$/)
    void request
  })

  test('注册邀请码：没设时输入框不出现；设了之后带错被拒、带对注册成功', async ({ page, request }) => {
    // 没设邀请码：表单里没有邀请码输入框
    await page.goto(`${base}/register`)
    await expect(page.locator('#inviteCode')).toHaveCount(0)

    await setInvite(`E2E-${marker}`)
    try {
      const wrong = `e2e-reg-invite-${marker}@autobom.test`
      await page.goto(`${base}/register`)
      await expect(page.locator('#inviteCode')).toBeVisible()
      await fillAndSubmit(page, wrong, { '#inviteCode': `WRONG-${marker}` })
      await expect(page.locator('form [role="alert"]').filter({ hasText: /\S/ })).toContainText('注册邀请码不正确', { timeout: 15_000 })
      const payload = await getPayload({ config })
      const refused = await payload.find({ collection: 'users', where: { email: { equals: wrong } }, limit: 1, overrideAccess: true })
      expect(refused.docs).toHaveLength(0)

      // 接口直接提交（绕过页面）：错的邀请码同样是 422
      const viaApi = await request.post(`${base}/api/auth/register`, {
        headers: clientHeaders(base),
        data: { email: `e2e-reg-invite-api-${marker}@autobom.test`, password: PASSWORD, confirmPassword: PASSWORD, agreeTerms: true, inviteCode: 'WRONG' },
      })
      expect(viaApi.status()).toBe(422)

      // 带对邀请码：走通
      const good = `e2e-reg-invite-ok-${marker}@autobom.test`
      createdEmails.push(good)
      await fillAndSubmit(page, good, { '#inviteCode': `E2E-${marker}` })
      await expect(page.getByRole('heading', { name: '验证邮箱' })).toBeVisible({ timeout: 30_000 })
    } finally {
      await setInvite('')
    }
  })

  test('蜜罐字段：机器人填了 website 也回成功，但账号没有建出来、验证码也没有发', async ({ request }) => {
    // 先真注册一次拿到成功响应的形状（mock 邮件通道下多一个 devCode；配了通道的部署上没有它）
    const realMail = `e2e-reg-shape-${marker}@autobom.test`
    createdEmails.push(realMail)
    const real = await request.post(`${base}/api/auth/register`, {
      headers: clientHeaders(base),
      data: { email: realMail, password: PASSWORD, confirmPassword: PASSWORD, agreeTerms: true },
    })
    expect(real.ok()).toBe(true)
    const realBody = (await real.json()) as Record<string, unknown>

    const mail = `e2e-reg-honeypot-${marker}@autobom.test`
    const response = await request.post(`${base}/api/auth/register`, {
      headers: clientHeaders(base),
      data: {
        email: mail,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        agreeTerms: true,
        // 机器人照表单把蜜罐字段也填上
        website: 'http://spam.example',
      },
    })
    // 响应形状与成功一致：逐字段比对（真注册带 devCode 的环境里它不算差异，蜜罐的占位 userId 也在）
    expect(response.ok()).toBe(true)
    const body = (await response.json()) as Record<string, unknown>
    const keysOf = (record: Record<string, unknown>) => Object.keys(record).filter((key) => record[key] !== undefined).sort()
    expect(keysOf(body)).toEqual(keysOf(realBody).filter((key) => key !== 'devCode'))
    expect(body.success).toBe(true)
    expect(typeof body.userId).toBe('string')
    expect(body.verificationRequired).toBe(true)
    expect(body.devCode).toBeUndefined()

    // 账号清单里没有它，验证码也没有发过
    const payload = await getPayload({ config })
    const none = await payload.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
    expect(none.docs).toHaveLength(0)
    const tokens = await payload.find({
      collection: 'verification-tokens',
      where: { and: [{ target: { equals: mail } }, { purpose: { equals: 'register' } }] },
      limit: 5,
      overrideAccess: true,
    })
    expect(tokens.docs).toHaveLength(0)
  })

  test('邮箱路径不接受手机号：接口带上手机号也丢弃，账号只认邮箱密码、没有验证过的手机号', async ({ request }) => {
    const mail = `e2e-reg-email-phone-${marker}@autobom.test`
    const response = await request.post(`${base}/api/auth/register`, {
      headers: clientHeaders(base),
      data: { email: mail, phone: '13900000001', password: PASSWORD, confirmPassword: PASSWORD, agreeTerms: true },
    })
    expect(response.ok()).toBe(true)
    createdEmails.push(mail)
    const payload = await getPayload({ config })
    const user = await payload.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
    expect(user.docs[0]?.phone ?? null).toBeNull()
    expect(user.docs[0]?.authMethods).toEqual(['email_password'])
    expect(user.docs[0]?.status).toBe('pending_verification')
  })

  test('注册体里塞不进角色、状态与手机号验证时间：建出来的仍是普通用户、待验证', async ({ request }) => {
    const payload = await getPayload({ config })
    const adminRole = (await payload.find({ collection: 'roles', where: { code: { equals: 'admin' } }, limit: 1, overrideAccess: true })).docs[0]
    const mail = `e2e-reg-role-${marker}@autobom.test`
    const response = await request.post(`${base}/api/auth/register`, {
      headers: clientHeaders(base),
      data: {
        email: mail,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        agreeTerms: true,
        // 想给自己塞权限的提交：未知键在 schema 上就被剥掉，建号的数据是路由拼的白名单、角色固定内置 user
        role: adminRole?.id,
        status: 'active',
        accessibleCustomers: ['00000000-0000-0000-0000-000000000001'],
        phoneVerifiedAt: new Date().toISOString(),
      },
    })
    expect(response.ok()).toBe(true)
    createdEmails.push(mail)
    const user = await payload.find({ collection: 'users', where: { email: { equals: mail } }, limit: 1, overrideAccess: true })
    const created = user.docs[0]
    expect(created?.status).toBe('pending_verification')
    const role = created?.role as { code?: string } | string | undefined
    expect(typeof role === 'object' ? role.code : role).toBe('user')
    expect((created as { phoneVerifiedAt?: string | null } | undefined)?.phoneVerifiedAt ?? null).toBeNull()
    expect((created as { accessibleCustomers?: unknown[] } | undefined)?.accessibleCustomers ?? []).toEqual([])
  })

  test('注册接口与页面入口都看 selfRegistrationOpen：设置关闭时接口 403、页面只剩说明', async ({ page, request }) => {
    const payload = await getPayload({ config })
    await payload.updateGlobal({ slug: 'system-settings', data: { enableSelfRegistration: false } as never, overrideAccess: true })
    try {
      const response = await request.post(`${base}/api/auth/register`, {
        headers: clientHeaders(base),
        data: { email: `e2e-reg-closed-${marker}@autobom.test`, password: PASSWORD, confirmPassword: PASSWORD, agreeTerms: true },
      })
      expect(response.status()).toBe(403)
      await page.goto(`${base}/register`)
      await expect(page.getByTestId('register-closed')).toBeVisible()
    } finally {
      await payload.updateGlobal({ slug: 'system-settings', data: { enableSelfRegistration: true } as never, overrideAccess: true })
    }
  })
})
