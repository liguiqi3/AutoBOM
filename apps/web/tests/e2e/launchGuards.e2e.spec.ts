import { expect, test } from '@playwright/test'

import { API_MESSAGES_FOUR } from '../../src/i18n/apiMessagesFour'

const serverURL = 'http://localhost:3000'
// 登录接口拒绝公开的默认口令时回的那一句（app/api/auth/login/route.ts 里是同一条常量；这里是它在词典里的键）
const DEFAULT_PASSWORD_MESSAGE =
  '这个口令是文档里公开的默认口令，对外的部署不允许用它登录。管理员请用环境变量 AUTOBOM_ADMIN_PASSWORD 设置新的口令，再执行一次 pnpm seed:dev；其它账号请换一个口令。'

// 上线前的开关（第 127 节）：验证码的通道能不能用，决定了登录页给不给「短信验证码登录」的页签、官网与登录页给不给注册入口。
// 通道能不能用取决于部署本身（生产模式下提供方还是 mock、又没有显式允许把验证码带回来 = 不能用），
// 所以这一份用例对着两种部署各跑一遍：常规的端到端运行是「能用」的那一遍（下面第一组）；
// 「不能用」的那一遍要设 E2E_CHANNELS_OFF=1，并且应用跑在没设 MESSAGING_EXPOSE_MOCK_CODE 的生产模式上（第二组）。
// 两组各在自己的 describe 里跳过，文件顶层不写跳过条件（顶层的会连另一组一起跳掉）
const channelsOff = process.env.E2E_CHANNELS_OFF === '1'

test.describe('验证码通道能用的部署', () => {
  test.skip(channelsOff, '这一遍对着「通道不能用」的部署')

  test('登录页有短信登录页签与注册入口，官网顶栏有注册', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    await expect(page.getByRole('tab', { name: '短信验证码登录' })).toBeVisible()
    await expect(page.locator('main a[href="/register"]')).toHaveCount(1)

    await page.goto(`${serverURL}/`)
    // 官网页头的账号入口有两份：顶栏一份、窄屏的折叠菜单里一份（第 195 节起主题切换与账号一起收进菜单），两份各数各的
    await expect(page.locator('.site-header .site-actions > a[href="/register"]')).toHaveCount(1)
    await expect(page.locator('.site-header .site-menu a[href="/register"]')).toHaveCount(1)
  })

  // 这一句 2026-12-11 之前是登录接口自己拼的响应：词典里早有译文，运行时取不到，五种语言下都是中文。
  // 拒绝默认口令与验证码通道能不能用无关，所以放在这一组里跑；期望的文字直接从词典取
  test('文档里公开的默认口令不能登录：文案跟着请求的语言', async ({ request }) => {
    const response = await request.post(`${serverURL}/api/auth/login`, {
      headers: { origin: serverURL, cookie: 'autobom-locale=ko; payload-lng=ko' },
      data: { identifier: 'admin@autobom.local', password: 'AutoBOM@123456' },
    })
    expect(response.status(), 'DEFAULT_PASSWORD_STATUS').toBe(403)
    expect(response.headers()['set-cookie'], 'DEFAULT_PASSWORD_NO_COOKIE').toBeUndefined()
    expect(((await response.json()) as { message?: string }).message, 'DEFAULT_PASSWORD_KO').toBe(API_MESSAGES_FOUR[DEFAULT_PASSWORD_MESSAGE].ko)
  })
})

test.describe('验证码通道不能用的部署', () => {
  test.skip(!channelsOff, '需要生产模式、提供方 mock、没设 MESSAGING_EXPOSE_MOCK_CODE（E2E_CHANNELS_OFF=1）')

  test('登录页只留密码登录、没有注册入口；注册页只留说明；官网顶栏没有注册', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    // 没有页签这一组控件，账号与密码两栏照常
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(page.locator('#identifier')).toBeVisible()
    await expect(page.locator('#password')).toBeVisible()
    await expect(page.locator('a[href="/register"]')).toHaveCount(0)

    await page.goto(`${serverURL}/register`)
    await expect(page.getByTestId('register-closed')).toBeVisible()
    await expect(page.locator('main form')).toHaveCount(0)

    await page.goto(`${serverURL}/`)
    await expect(page.locator('a[href="/register"]')).toHaveCount(0)
    // 顶栏那一份（窄屏的折叠菜单里另有一份，这里量的是任何宽度下都在页面上的顶栏）
    await expect(page.locator('.site-header .site-actions > a[href="/login"]')).toBeVisible()
    // 行动号召改成去登录（此时它是主按钮）
    await expect(page.locator('.cta a.button.primary[href="/login"]')).toBeVisible()
  })

  test('验证码入口的接口明说不能用（503 并带 code），不留下账号', async ({ request }) => {
    const sendCode = await request.post(`${serverURL}/api/auth/send-code`, { data: { channel: 'sms', target: '13800000001', purpose: 'login' } })
    expect(sendCode.status()).toBe(503)
    expect((await sendCode.json()).code).toBe('sms_unavailable')

    const register = await request.post(`${serverURL}/api/auth/register`, {
      data: { email: `e2e-channels-off-${Date.now()}@autobom.local`, password: 'TestPassword123!', confirmPassword: 'TestPassword123!', agreeTerms: true },
    })
    expect(register.status()).toBe(503)
    expect((await register.json()).code).toBe('email_unavailable')

    const forgot = await request.post(`${serverURL}/api/auth/forgot-password`, { data: { identifier: 'nobody@autobom.local' } })
    expect(forgot.status()).toBe(503)
    expect((await forgot.json()).code).toBe('email_unavailable')
  })

  test('文档里公开的默认口令不能登录：说明原因，不带 cookie', async ({ request }) => {
    // 拒绝发生在查账号之前：拿哪个账号来试都是这一句
    const response = await request.post(`${serverURL}/api/auth/login`, { data: { identifier: 'admin@autobom.local', password: 'AutoBOM@123456' } })
    expect(response.status()).toBe(403)
    expect(response.headers()['set-cookie']).toBeUndefined()
    const body = (await response.json()) as { message?: string }
    expect(body.message).toContain('AUTOBOM_ADMIN_PASSWORD')
  })
})
