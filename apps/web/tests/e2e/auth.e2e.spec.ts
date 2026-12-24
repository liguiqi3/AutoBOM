import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { getDbPool } from '../../src/lib/db/pool'
import { generateTotpCode } from '../../src/lib/security/totp'
import { enableTotpForUser, setupTotpForUser } from '../../src/modules/identity'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const account = { email: 'dev@autobom.local', password: 'TestPassword123!' }

// 应用自带的登录表单与登出（PRD §7.2）。与登录辅助函数不同，这里走 /login 页面本身：
// 错误口令的可读提示与审计、正确口令进入工作台、登出后旧令牌在服务端作废
test.describe('应用登录与登出', () => {
  test.beforeAll(async () => {
    await seedTestUser()
  })

  test.afterAll(async () => {
    // 剧本会产生登录/登出审计，按产品语义禁用账号而不是删除；测试账号的审计记录是剧本产物，清掉以免污染审计页
    const payload = await getPayload({ config })
    const existing = await payload.find({
      collection: 'users',
      where: { email: { equals: account.email } },
      limit: 1,
      overrideAccess: true,
    })
    const id = existing.docs[0]?.id
    if (id) {
      await payload
        .delete({
          collection: 'audit-logs',
          where: { and: [{ targetType: { equals: 'users' } }, { targetId: { equals: String(id) } }, { action: { in: ['login', 'logout', 'login_failed', 'login_blocked'] } }] },
          overrideAccess: true,
        })
        .catch(() => undefined)
      await payload
        .update({ collection: 'users', id, data: { status: 'disabled' }, overrideAccess: true })
        .catch(() => undefined)
    }
  })

  // 测试账号的 id 与它名下某动作的审计记录
  const accountAudits = async (action: string) => {
    const payload = await getPayload({ config })
    const user = await payload.find({
      collection: 'users',
      where: { email: { equals: account.email } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const id = String(user.docs[0]?.id || '')
    const logs = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetType: { equals: 'users' } }, { targetId: { equals: id } }, { action: { equals: action } }] },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    })
    return { id, logs: logs.docs }
  }

  // 审计写入与响应之间可能有毫秒级延迟，轮询等待
  const waitForAudits = async (action: string) => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const { logs } = await accountAudits(action)
      if (logs.length > 0) return { id: (await accountAudits(action)).id, logs }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return accountAudits(action)
  }

  // v2.31.1：登录页的图标与布局——左侧三条要点的图标在 34×34 的方框里居中（原先被说明文字的 .auth-points span
  // 规则改成 block，图标掉到左上角），左侧内容列在面板里横向居中（宽屏不再贴着左边），「记住登录」的勾选框
  // 是 15×15 且与文字垂直居中（原先被全局 input 的 min-height: 30px 撑高）
  test('登录页布局：要点图标居中、内容列居中、记住登录的勾选框对齐', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${serverURL}/login`)
    await expect(page.locator('.auth-aside')).toBeVisible()
    const report = await page.evaluate(() => {
      const r = (el: Element) => el.getBoundingClientRect()
      const icons = Array.from(document.querySelectorAll('.auth-points .point-icon')).map((box) => {
        const svg = box.querySelector('svg')
        if (!svg) return { dx: 999, dy: 999 }
        const b = r(box)
        const s = r(svg)
        return { dx: Math.abs(s.left - b.left - (b.right - s.right)), dy: Math.abs(s.top - b.top - (b.bottom - s.bottom)) }
      })
      const aside = r(document.querySelector('.auth-aside') as Element)
      const inner = r(document.querySelector('.auth-aside-inner') as Element)
      const checkbox = document.querySelector('input[name="rememberMe"]') as HTMLInputElement
      const label = checkbox.closest('label') as HTMLElement
      const c = r(checkbox)
      const l = r(label)
      return {
        icons,
        centerDelta: Math.abs(inner.left + inner.width / 2 - (aside.left + aside.width / 2)),
        checkbox: [Math.round(c.width), Math.round(c.height)],
        checkboxCenterDelta: Math.abs(c.top + c.height / 2 - (l.top + l.height / 2)),
      }
    })
    expect(report.icons.length).toBe(3)
    for (const icon of report.icons) {
      expect(icon.dx, '要点图标横向居中').toBeLessThanOrEqual(1)
      expect(icon.dy, '要点图标纵向居中').toBeLessThanOrEqual(1)
    }
    expect(report.centerDelta, '左侧内容列在面板里横向居中').toBeLessThanOrEqual(2)
    expect(report.checkbox).toEqual([15, 15])
    expect(report.checkboxCenterDelta, '记住登录的勾选框与文字垂直居中').toBeLessThanOrEqual(1)

    // 宽屏（1920）下内容列仍居中
    await page.setViewportSize({ width: 1920, height: 1000 })
    await page.goto(`${serverURL}/login`)
    const wide = await page.evaluate(() => {
      const aside = document.querySelector('.auth-aside')?.getBoundingClientRect()
      const inner = document.querySelector('.auth-aside-inner')?.getBoundingClientRect()
      if (!aside || !inner) return 999
      return Math.abs(inner.left + inner.width / 2 - (aside.left + aside.width / 2))
    })
    expect(wide, '1920 宽下左侧内容列仍居中').toBeLessThanOrEqual(2)
  })

  test('脚本还没加载完成就提交：凭据不进地址栏，原生提交被拦下，表单是 POST', async ({ page }) => {
    // 把前端 bundle 全部拦掉，模拟页面刚出来、React 还没接管的时刻：内联的首屏脚本照常执行
    await page.route('**/_next/static/**', (route) => route.abort())
    await page.goto(`${serverURL}/login`)
    const form = page.locator('main form').first()
    await expect(form).toHaveAttribute('method', 'post')
    await form.locator('#identifier').fill(account.email)
    await form.locator('#password').fill('early-password-on-purpose')
    await form.locator('button[type="submit"]').click()
    await page.waitForTimeout(400)
    // 没有跳去 GET /login?identifier=…&password=…：地址仍是登录页、没有查询串，也没有变成 405 页
    expect(page.url()).toBe(`${serverURL}/login`)
    await expect(form).toBeVisible()
    await expect(form.locator('#password')).toHaveValue('early-password-on-purpose')
    await page.unroute('**/_next/static/**')
  })

  test('登录表单：错误口令给出可读提示并落审计，正确口令进入工作台', async ({ page }) => {
    // 先打开页面再提交：此时服务器由页面入口预热过。v0.10.0 的登录失败分支在这种情况下不生效
    // （Payload 的错误类在服务端被打包了多份副本，跨副本的 instanceof 不成立）
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', account.email)
    await page.fill('#password', 'wrong-password-on-purpose')
    await page.click('form button[type="submit"]')

    // Next.js 自带的路由播报元素也是 role=alert 且恒为空：限定在表单内并等待出现文字
    const alert = page.locator('form [role="alert"]').filter({ hasText: /\S/ })
    await expect(alert).toHaveText('邮箱或密码不正确。', { timeout: 15_000 })
    expect(page.url()).toContain('/login')

    // 失败的尝试按被尝试的账号落审计，且不记口令
    const failed = await waitForAudits('login_failed')
    expect(failed.logs.length).toBeGreaterThan(0)
    expect(JSON.stringify(failed.logs[0].afterData)).not.toContain('wrong-password-on-purpose')

    await page.fill('#password', account.password)
    await page.click('form button[type="submit"]')
    await page.waitForURL('**/dashboard', { timeout: 30_000 })
    await expect(page.locator('main h1')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.user-menu .user-email')).toHaveText(account.email)
  })

  // Payload 自带的登录入口（POST /api/users/login，/admin 的登录表单用的就是它）不提供登录：用户集合的登录钩子只认
  // 应用自己的登录接口带过去的标记。2026-12-06 生产模式实测，此前开了两步验证的账号只凭邮箱 + 密码调它，
  // 就能拿到可用的令牌与 cookie——应用自己的登录接口要求的动态码被整个绕过。现在它一律回 404
  test('Payload 自带登录入口不可用：密码对了也回 404，不种会话、不落审计', async ({ request }) => {
    const payload = await getPayload({ config })
    const marker = Date.now().toString(36)
    const email = `e2e-native-login-${marker}@autobom.test`
    const password = 'NativeLogin@123456'
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `e2e_native_${marker}`, password, role: await roleId(payload, 'user'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    const userId = String(user.id)
    const pool = getDbPool()
    const sessionCount = async () =>
      Number((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM users_sessions WHERE _parent_id = $1', [userId])).rows[0].n)

    try {
      // 开上两步验证：这个入口此前就是绕过它的那条路
      const actor = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
      const setup = await setupTotpForUser(payload, actor as never)
      await enableTotpForUser(payload, { actor: actor as never, code: generateTotpCode(setup.secret) })
      const sessionsBefore = await sessionCount()

      const native = await request.post(`${serverURL}/api/users/login`, { headers: { origin: serverURL }, data: { email, password } })
      expect(native.status()).toBe(404)

      // 没有种会话 cookie，账号下面也没有多出会话记录，拿这个状态去查当前账号查不到人
      expect((await request.storageState()).cookies.some((cookie) => cookie.name === 'payload-token')).toBe(false)
      expect(await sessionCount()).toBe(sessionsBefore)
      const me = await request.get(`${serverURL}/api/users/me`, { headers: { origin: serverURL } })
      const meBody = (await me.json().catch(() => ({}))) as { user?: { id?: string } | null }
      expect(meBody.user?.id ?? null).toBeNull()

      // 不落登录类的审计（建号与开启两步验证的审计不算）
      const audits = await pool.query<{ action: string }>(
        "SELECT DISTINCT action FROM audit_logs WHERE target_id = $1 AND action IN ('login', 'login_failed', 'login_blocked', 'login_2fa_failed')",
        [userId],
      )
      expect(audits.rows).toEqual([])

      // 对照：同一个账号走应用自己的登录接口，密码对了还要动态码
      const appLogin = await request.post(`${serverURL}/api/auth/login`, { headers: { origin: serverURL }, data: { identifier: email, password } })
      expect(appLogin.status()).toBe(401)
      expect(((await appLogin.json()) as { requires2FA?: boolean }).requires2FA).toBe(true)
    } finally {
      // 只清这条用例自己的东西：审计先按条件查出 ID 再按 ID 删，账号按 ID 删
      const audits = await pool.query<{ id: string }>('SELECT id FROM audit_logs WHERE actor_id = $1::uuid OR target_id = $2', [userId, userId])
      const ids = audits.rows.map((row) => row.id)
      if (ids.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [ids])
      await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
    }
  })

  test('登出：清除会话、旧令牌随即失效并落审计', async ({ page, request }) => {
    // 记下登出前的一枚有效令牌，稍后用它证明登出不只是清掉了 cookie
    const login = await page.request.post(`${serverURL}/api/auth/login`, {
      data: { identifier: account.email, password: account.password },
    })
    expect(login.ok()).toBe(true)
    const token = (await page.context().cookies()).find((cookie) => cookie.name === 'payload-token')?.value || ''
    expect(token).not.toBe('')

    await page.goto(`${serverURL}/dashboard`)
    // 资料这一轮起桌面宽度的登出在页头账户菜单里（侧栏底栏的登出只在窄屏的抽屉里显示）
    await page.getByTestId('user-menu-toggle').click()
    const signOut = page.getByTestId('user-menu-panel').getByRole('button', { name: '登出' })
    await expect(signOut).toBeVisible({ timeout: 30_000 })
    await signOut.click()
    await page.waitForURL('**/login', { timeout: 30_000 })

    // 未登录访问工作台被弹回登录页
    await page.goto(`${serverURL}/dashboard`)
    await page.waitForURL('**/login', { timeout: 30_000 })

    // 登出前的令牌在服务端已作废
    const probe = await request.get(`${serverURL}/api/materials/search?q=RC0603`, { headers: { cookie: `payload-token=${token}` } })
    expect(probe.status()).toBe(401)

    // 登出落审计，操作人是本人
    const logout = await waitForAudits('logout')
    expect(logout.logs.length).toBeGreaterThan(0)
    expect(String(logout.logs[0].actor)).toBe(logout.id)
  })
})
