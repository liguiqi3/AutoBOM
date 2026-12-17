import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { generateTotpCode } from '../../src/lib/security/totp'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// v0.28.0 上线就绪端到端回归：
// 覆盖生产 HTTP 安全响应头、/materials/governance、/reports、/admin/integrations（签发 API Key 并调用 /api/v1/*）、
// 以及 /account/security 开启 TOTP 2FA → 退出 → 登录页二次校验完整闭环。自建独立账号并在 afterAll 按 ID 清理。
test.describe('v0.28.0：上线就绪全链路端到端验证', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const adminEmail = `e2e-golive-${marker}-admin@autobom.test`
  const createdUserIds: string[] = []
  const createdKeyNames: string[] = []

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const admin = await payload.create({
      collection: 'users',
      data: {
        email: adminEmail,
        username: `golive_${marker}`,
        password: PASSWORD,
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    createdUserIds.push(String(admin.id))
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    if (createdKeyNames.length > 0) {
      // 先按名称查出这几把密钥的 ID，再按 ID 删它们的用量行，最后删密钥
      const keyIds = (await pool.query<{ id: string }>('SELECT id FROM api_keys WHERE name = ANY($1::text[])', [createdKeyNames])).rows.map(
        (row) => row.id,
      )
      if (keyIds.length > 0) await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [keyIds])
      await pool.query('DELETE FROM api_keys WHERE name = ANY($1::text[])', [createdKeyNames])
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        createdUserIds,
        createdUserIds,
      ])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
    }
  })

  test('生产安全响应头与 OpenAPI 3.1 端点可用', async ({ request }) => {
    const deployRes = await request.get(`${serverURL}/deploy`)
    expect(deployRes.status()).toBe(200)
    expect(deployRes.headers()['x-content-type-options']).toBe('nosniff')
    expect(deployRes.headers()['x-frame-options']).toBe('SAMEORIGIN')
    expect(deployRes.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin')

    const specRes = await request.get(`${serverURL}/api/v1/openapi.json`)
    expect(specRes.status()).toBe(200)
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> }
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.paths['/boms']).toBeDefined()
  })

  test('工作台新页面（主数据治理、报表与交付、后台开放集成签发 API Key 并调用 v1）', async ({ page, request }) => {
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', adminEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    // 1. 物料主数据治理页
    await page.goto(`${serverURL}/materials/governance`)
    await expect(page.getByTestId('material-governance-page')).toBeVisible()

    // 2. 报表与交付台账页
    await page.goto(`${serverURL}/reports`)
    await expect(page.getByTestId('reports-page')).toBeVisible()

    // 3. Payload 后台开放集成台：界面签发 API Key 并验证可直接访问 /api/v1/boms
    await page.goto(`${serverURL}/admin/integrations`)
    await expect(page.getByTestId('admin-integrations-view')).toBeVisible()
    const keyName = `e2e-key-${marker}`
    createdKeyNames.push(keyName)
    await page.getByTestId('apikey-name-input').fill(keyName)
    await page.getByTestId('apikey-issue-btn').click()
    await expect(page.getByTestId('issued-api-key-value')).toBeVisible()
    const issuedToken = (await page.getByTestId('issued-api-key-value').innerText()).trim()
    expect(issuedToken).toMatch(/^abk_live_/)

    const v1Boms = await request.get(`${serverURL}/api/v1/boms?limit=5`, {
      headers: { Authorization: `Bearer ${issuedToken}` },
    })
    expect(v1Boms.status()).toBe(200)
    expect(Number(v1Boms.headers()['x-ratelimit-limit'])).toBeGreaterThanOrEqual(10)
  })

  test('账号安全中心自助启用 2FA → 登出 → 登录页要求动态码 → 提交 6 位动态码登录成功', async ({ page }) => {
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', adminEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')

    // 前往账号安全中心配置并启用 TOTP 2FA
    await page.goto(`${serverURL}/account/security`)
    await expect(page.getByTestId('account-security-page')).toBeVisible()
    await page.getByTestId('totp-setup-btn').click()
    await expect(page.getByTestId('totp-secret-value')).toBeVisible()
    const secret = (await page.getByTestId('totp-secret-value').innerText()).trim()

    await page.getByTestId('totp-verify-input').fill(generateTotpCode(secret))
    await page.getByTestId('totp-enable-btn').click()
    await expect(page.getByTestId('totp-status-badge')).toHaveText('已启用')

    // 退出登录
    await page.evaluate(async () => {
      await fetch('/api/users/logout', { method: 'POST' })
    })

    // 重新登录：先不带 2FA 码提交 → 页面应弹出动态码输入框
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', adminEmail)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await expect(page.getByTestId('login-totp-input')).toBeVisible()

    // 填入真实 6 位 TOTP 码 → 成功进入 /dashboard
    await page.getByTestId('login-totp-input').fill(generateTotpCode(secret))
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')
  })
})
