import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { createApiKey } from '../../src/modules/platform'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// v0.42.0 端到端（生产模式，真实 Worker 在跑）：用量运营闭环。
// 「我的 API 用量」页 → 用量导出成 CSV（密钥与登录两种鉴权）→ 额度用到 80% 与 100% 时 Worker 在半分钟内提醒密钥的主人、
// 通知直达用量页 → 后台的「今日已提醒」与全体导出、没有权限点的账号导出不了。
// 自建客户、三个账号与两把密钥；提醒的通知按密钥 ID 清理，全程零外网（消息渠道是 mock）

type UsageReport = { quotaAlerts: string[]; todayUsage: { conversions: number } }

test.describe('v0.42.0：用量运营闭环', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = Date.now().toString(36)
  const created = { userIds: [] as string[], customerIds: [] as string[], apiKeyIds: [] as string[] }
  const emails: Record<'admin' | 'engineer' | 'basic', string> = { admin: '', engineer: '', basic: '' }
  let customerCode = ''
  let opsKeyPlain = ''
  let opsKeyId = ''
  let opsKeyPrefix = ''
  let otherKeyPrefix = ''
  const rows = [{ refdes: 'C1', description: '贴片电容 100nF 0603', packageRaw: '0603', qty: 1 }]

  // 有用例按中文断言后台开放集成台上的文字。后台语言读 payload-lng（不设时随浏览器语言），在这里定成中文
  const signIn = async (page: import('@playwright/test').Page, email: string) => {
    await page.context().addCookies([{ name: 'payload-lng', value: 'zh', url: serverURL }])
    await page.goto(`${serverURL}/login`)
    await page.fill('#identifier', email)
    await page.fill('#password', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/dashboard')
  }

  const convert = (request: import('@playwright/test').APIRequestContext) =>
    request.post(`${serverURL}/api/v1/convert`, { headers: { Authorization: `Bearer ${opsKeyPlain}` }, data: { customerCode, rows } })

  const convertMany = async (request: import('@playwright/test').APIRequestContext, times: number) => {
    for (let index = 0; index < times; index += 1) expect((await convert(request)).status()).toBe(200)
  }

  // 点页面上的下载链接，拿回下载下来的文件。真实浏览器发出的请求带着同站标记（Sec-Fetch-Site），登录会话才认；
  // 用接口请求带上会话 Cookie 时得自己补 Origin 与同站标记
  const downloadBy = async (page: import('@playwright/test').Page, testId: string) => {
    const waiting = page.waitForEvent('download')
    await page.getByTestId(testId).click()
    const download = await waiting
    const stream = await download.createReadStream()
    const chunks: Buffer[] = []
    if (stream) for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    return { filename: download.suggestedFilename(), bytes: Buffer.concat(chunks) }
  }
  const sameOrigin = { origin: serverURL, 'sec-fetch-site': 'same-origin' }

  // 这把密钥的主人今天收到的额度提醒（按时间排）
  const alertKinds = async () => {
    const { rows: found } = await getDbPool().query<{ kind: string }>(
      'SELECT kind FROM notifications WHERE target_id = $1 AND recipient_id = $2 ORDER BY created_at',
      [opsKeyId, created.userIds[0]],
    )
    return found.map((row) => row.kind)
  }

  test.beforeAll(async () => {
    const payload = await getPayload({ config })

    customerCode = `E2E-OPS-${marker}`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 用量运营客户 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    created.customerIds.push(String(customer.id))

    for (const slug of ['admin', 'engineer', 'basic'] as const) {
      const email = `e2e-ops-${marker}-${slug}@autobom.test`
      const user = await payload.create({
        collection: 'users',
        data: {
          email,
          username: `e2e_ops_${slug}_${marker}`,
          password: PASSWORD,
          role: await roleId(payload, slug === 'basic' ? 'user' : slug),
          status: 'active',
          _verified: true,
        },
        overrideAccess: true,
      })
      created.userIds.push(String(user.id))
      emails[slug] = email
    }

    const actorOf = async (index: number) =>
      (await payload.findByID({ collection: 'users', id: created.userIds[index]!, depth: 1, overrideAccess: true })) as never
    const opsKey = await createApiKey(payload, {
      name: `e2e-ops-key-${marker}`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: created.userIds[0]!,
      rateLimitPerMinute: 300,
      dailyConversionQuota: 10,
      actor: await actorOf(0),
    })
    created.apiKeyIds.push(opsKey.id)
    opsKeyPlain = opsKey.plainTextKey
    opsKeyId = opsKey.id
    opsKeyPrefix = opsKey.keyPrefix
    const otherKey = await createApiKey(payload, {
      name: `e2e-ops-other-${marker}`,
      scopes: ['boms:read'],
      ownerId: created.userIds[1]!,
      actor: await actorOf(0),
    })
    created.apiKeyIds.push(otherKey.id)
    otherKeyPrefix = otherKey.keyPrefix
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    // 额度提醒的通知挂在密钥 ID 上、发给密钥的主人：按这两个条件删自己这一份
    await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [created.apiKeyIds])
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      created.userIds,
      [...created.userIds, ...created.apiKeyIds],
    ])
    if (created.apiKeyIds.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
    }
    if (created.userIds.length > 0) await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    if (created.customerIds.length > 0) await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
  })

  test('「我的 API 用量」：密钥的主人看到自己名下密钥的额度与近 7 天，别人的密钥不会出现；没登录进不去', async ({ page }) => {
    await page.goto(`${serverURL}/account/api-usage`)
    await expect(page).toHaveURL(/\/login/)

    await signIn(page, emails.admin)
    await page.goto(`${serverURL}/account/api-usage`)
    await expect(page.getByTestId('account-api-usage-page')).toBeVisible()
    await expect(page.getByTestId(`api-usage-key-${opsKeyPrefix}`)).toBeVisible()
    await expect(page.getByTestId(`api-usage-quota-${opsKeyPrefix}`)).toHaveText('0 / 10')
    await expect(page.getByTestId(`api-usage-key-${otherKeyPrefix}`)).toHaveCount(0)
    // 近 7 天每天一行（没有记录的日子补 0）
    await expect(page.getByTestId('api-usage-days').locator('tr')).toHaveCount(7)
    await expect(page.getByTestId('api-usage-today-conversions')).toHaveText('0')
    for (const days of [7, 30, 90]) await expect(page.getByTestId(`api-usage-export-${days}`)).toHaveAttribute('href', `/api/v1/usage/export?days=${days}`)

    // 账号安全页上有入口
    await page.goto(`${serverURL}/account/security`)
    await page.getByTestId('account-api-usage-link').click()
    await expect(page).toHaveURL(/\/account\/api-usage$/)
    // 页头下面显示的标题走词典
    await expect(page.locator('.breadcrumb .current')).toHaveText('我的 API 用量')
  })

  test('用了之后页面与导出反映出来：密钥鉴权导出这把密钥逐日的用量（带 BOM），登录后导出自己名下的', async ({ page, request }) => {
    await convertMany(request, 8)

    const keyCsv = await request.get(`${serverURL}/api/v1/usage/export?days=3`, { headers: { Authorization: `Bearer ${opsKeyPlain}` } })
    expect(keyCsv.status(), await keyCsv.text()).toBe(200)
    expect(keyCsv.headers()['content-type']).toBe('text/csv; charset=utf-8')
    expect(keyCsv.headers()['content-disposition']).toBe('attachment; filename="autobom-api-usage-key-3d.csv"')
    const bytes = await keyCsv.body()
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const lines = bytes.toString('utf8').slice(1).split('\r\n')
    expect(lines).toHaveLength(5)
    expect(lines[0]).toMatch(/^day,requests,conversions,converted_rows,rate_limited,denied/)
    expect(lines[3]?.split(',')[2]).toBe('8')

    await signIn(page, emails.admin)
    await page.goto(`${serverURL}/account/api-usage`)
    await expect(page.getByTestId(`api-usage-quota-${opsKeyPrefix}`)).toHaveText('8 / 10')
    await expect(page.getByTestId('api-usage-today-conversions')).toHaveText('8')
    await expect(page.getByTestId('api-usage-fullest')).toContainText(`e2e-ops-key-${marker}`)

    // 页面上的下载链接带着登录会话：导出的是自己名下全部密钥的
    const mine = await downloadBy(page, 'api-usage-export-7')
    expect(mine.filename).toBe('autobom-api-usage-mine-7d.csv')
    expect([...mine.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const mineText = mine.bytes.toString('utf8').slice(1)
    expect(mineText.split('\r\n')[0]).toBe('key_prefix,key_name,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied')
    expect(mineText).toContain(opsKeyPrefix)
    expect(mineText).not.toContain(otherKeyPrefix)
  })

  test('额度用到 80%：后台在半分钟内提醒密钥的主人，通知直达「我的 API 用量」，后台显示「今日已提醒」', async ({ page }) => {
    // Worker 每 30 秒扫一次：留出两个周期加余量
    test.setTimeout(180_000)
    await expect.poll(alertKinds, { timeout: 90_000 }).toEqual(['api_quota_warning'])

    await signIn(page, emails.admin)
    await page.goto(`${serverURL}/notifications`)
    // 新的分类只在有这类通知时才有意义：点进去只看到额度提醒
    await page.getByTestId('notif-cat-api').click()
    await expect(page.locator('.notif-table')).toContainText(`API 密钥额度即将用完：e2e-ops-key-${marker}`)
    await expect(page.locator('.notif-table')).toContainText('已用掉 8 / 10（达到 80%）')
    await page.locator('.notif-row-title', { hasText: 'API 密钥额度即将用完' }).first().click()
    await expect(page).toHaveURL(/\/account\/api-usage$/)
    await expect(page.getByTestId(`api-usage-alerts-${opsKeyPrefix}`)).toHaveText('今天已提醒 80%')

    await page.goto(`${serverURL}/admin/integrations`)
    await expect(page.getByTestId(`apikey-alerts-${opsKeyPrefix}`)).toHaveText('80%')
    await expect(page.getByTestId('api-usage-export')).toHaveAttribute('href', '/api/admin/api-keys/usage/export?days=30')
  })

  test('额度用完：提醒换成「已用完」，转化回 429，报表里列出已提醒的阈值，后台显示两档', async ({ page, request }) => {
    test.setTimeout(180_000)
    await convertMany(request, 2)
    const exceeded = await convert(request)
    expect(exceeded.status()).toBe(429)
    expect(((await exceeded.json()) as { code: string }).code).toBe('quota_exceeded')

    await expect.poll(alertKinds, { timeout: 90_000 }).toEqual(['api_quota_warning', 'api_quota_exhausted'])
    const report = (await (
      await request.get(`${serverURL}/api/v1/usage?days=1`, { headers: { Authorization: `Bearer ${opsKeyPlain}` } })
    ).json()) as { data: UsageReport }
    expect(report.data.quotaAlerts).toEqual(['80', '100'])

    await signIn(page, emails.admin)
    await page.goto(`${serverURL}/account/api-usage`)
    await expect(page.getByTestId(`api-usage-quota-${opsKeyPrefix}`)).toHaveText('10 / 10')
    await expect(page.getByTestId(`api-usage-alerts-${opsKeyPrefix}`)).toHaveText('今天已提醒 80%、100%')
    await page.goto(`${serverURL}/admin/integrations`)
    await expect(page.getByTestId(`apikey-alerts-${opsKeyPrefix}`)).toHaveText('80%、100%')
    // 后台用量面板上的导出：全体密钥每一个有记录的日子，带着密钥主人的邮箱
    const all = await downloadBy(page, 'api-usage-export')
    expect(all.filename).toBe('autobom-api-usage-all-30d.csv')
    expect([...all.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const allText = all.bytes.toString('utf8').slice(1)
    expect(allText.split('\r\n')[0]).toBe('key_prefix,key_name,owner_email,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied')
    expect(allText).toContain(`${opsKeyPrefix},e2e-ops-key-${marker},${emails.admin},true,10,`)
    // 别的账号没有因为这把密钥收到提醒
    const others = await getDbPool().query<{ n: string }>(
      'SELECT count(*)::text AS n FROM notifications WHERE target_id = $1 AND recipient_id <> $2',
      [opsKeyId, created.userIds[0]],
    )
    expect(others.rows[0]?.n).toBe('0')
  })

  test('能进后台的账号（不要求「角色：管理」）也能导出全体密钥的用量', async ({ page }) => {
    await signIn(page, emails.engineer)
    const response = await page.request.get(`${serverURL}/api/admin/api-keys/usage/export?days=30`, { headers: sameOrigin })
    expect(response.status(), await response.text()).toBe(200)
    expect(response.headers()['content-type']).toBe('text/csv; charset=utf-8')
    expect(response.headers()['content-disposition']).toBe('attachment; filename="autobom-api-usage-all-30d.csv"')
    expect((await response.body()).toString('utf8')).toContain(opsKeyPrefix)
  })

  test('没有「进入后台」权限点的账号导出不了（403），没登录是 401；没有密钥的账号看到空状态', async ({ page, browser }) => {
    const anonymous = await browser.newContext()
    try {
      expect((await anonymous.request.get(`${serverURL}/api/admin/api-keys/usage/export?days=30`)).status()).toBe(401)
      expect((await anonymous.request.get(`${serverURL}/api/v1/usage/export?days=30`)).status()).toBe(401)
    } finally {
      await anonymous.close()
    }

    await signIn(page, emails.basic)
    const denied = await page.request.get(`${serverURL}/api/admin/api-keys/usage/export?days=30`, { headers: sameOrigin })
    expect(denied.status()).toBe(403)
    // 自己名下没有密钥：导出只有表头，页面是空状态
    const mine = await page.request.get(`${serverURL}/api/v1/usage/export?days=30`, { headers: sameOrigin })
    expect(mine.status()).toBe(200)
    expect(((await mine.body()).toString('utf8').match(/\r\n/g) ?? []).length).toBe(1)
    await page.goto(`${serverURL}/account/api-usage`)
    await expect(page.getByTestId('api-usage-empty')).toBeVisible()
  })
})
