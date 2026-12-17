import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'

const serverURL = 'http://localhost:3000'

// 注册 → 邮箱验证码 → 激活，全程走真实页面与接口。邮件提供方是 mock（仓库默认）：邮件不会真的发出去，
// 接口把验证码作为 devCode 带回、页面显示出来。生产模式下要显式设 MESSAGING_EXPOSE_MOCK_CODE=true 才会带回——
// 流水线与本机的生产模式跑法都设了；没设的话这条用例会停在「等验证码出现」上，那正是预期的保护
test.describe('注册与邮箱验证（邮件提供方是 mock）', () => {
  const email = `e2e-register-${Date.now()}@autobom.local`
  const password = 'Register@123456'

  test.afterAll(async () => {
    // 只删这条用例自己建的账号：先按邮箱查出 ID，再按 ID 删
    const payload = await getPayload({ config: await config })
    const found = await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, overrideAccess: true })
    for (const user of found.docs) {
      await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
    }
  })

  test('注册后用页面上显示的验证码激活账号；错误的验证码被拒绝', async ({ page }) => {
    await page.goto(`${serverURL}/register`)
    await page.locator('#email').fill(email)
    await page.locator('#password').fill(password)
    await page.locator('#confirmPassword').fill(password)
    await page.locator('input[name="agreeTerms"]').check()
    await page.getByRole('button', { name: '创建账号' }).click()

    // 注册成功进入验证面板；mock 下页面上直接显示验证码
    await expect(page.getByRole('heading', { name: '验证邮箱' })).toBeVisible({ timeout: 30_000 })
    const codeElement = page.locator('form p strong')
    await expect(codeElement).toHaveText(/^\d{6}$/, { timeout: 10_000 })
    const code = (await codeElement.textContent()) as string

    // 错误的验证码（Next 自己的路由播报器也带 role=alert，这里只看表单里的那一条）
    const wrong = code === '000000' ? '111111' : '000000'
    await page.locator('#code').fill(wrong)
    await page.getByRole('button', { name: '完成验证' }).click()
    await expect(page.locator('form [role="alert"]')).toContainText('验证码无效或已过期', { timeout: 30_000 })

    // 页面上显示的那个
    await page.locator('#code').fill(code)
    await page.getByRole('button', { name: '完成验证' }).click()
    await expect(page.getByText('邮箱验证通过，账号已激活')).toBeVisible({ timeout: 30_000 })
    await page.waitForURL(/\/login$/, { timeout: 15_000 })

    // 账号确实激活了
    const payload = await getPayload({ config: await config })
    const found = await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, overrideAccess: true })
    expect(found.docs[0]?.status).toBe('active')
    expect(found.docs[0]?.emailVerifiedAt).toBeTruthy()
  })
})
