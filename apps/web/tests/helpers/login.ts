import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

export interface LoginOptions {
  page: Page
  serverURL?: string
  user: {
    email: string
    password: string
  }
}

/**
 * 以给定账号登录（走登录页表单同一条接口），然后把浏览器带到后台首页。
 * 全站只有工作台 /login 这一个登录入口，Payload 自带的登录页没登录时也会转到那里，
 * 所以这里不再经过 /admin/login。逐个字段填写登录页、登录后回到原地址的流程由
 * admin.e2e.spec.ts 的「统一登录入口」用例守着
 */
export async function login({
  page,
  serverURL = 'http://localhost:3000',
  user,
}: LoginOptions): Promise<void> {
  const response = await page.request.post(`${serverURL}/api/auth/login`, {
    data: { identifier: user.email, password: user.password },
  })
  expect(response.ok(), `登录接口应成功，实际状态码 ${response.status()}`).toBe(true)

  await page.goto(`${serverURL}/admin`)
  await expect(page.locator('span[title="Dashboard"]').first()).toBeVisible()
}
