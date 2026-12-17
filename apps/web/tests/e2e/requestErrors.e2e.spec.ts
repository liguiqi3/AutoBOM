import { randomBytes } from 'node:crypto'
import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 清单第 141 节：接口的意外错误落库之后，管理员在运维台凭响应里的追踪号查得到是哪个接口、哪个账号、什么原因。
// 落库这一步由集成用例（requestErrors.int.spec.ts，直接调路由处理函数）核对；这里在真实的应用上核对读取这一侧：
// 查询接口的权限与返回、运维台上的查询框与最近几条、后台的只读集合，中文与英文各走一遍。
// 记录直接写在库里（生产模式下没有办法稳定地让接口出意外错误）；自建的账号与记录全部按 ID 清理。
test.describe('追踪号落库：运维台按追踪号查接口错误', () => {
  test.describe.configure({ mode: 'serial' })

  const marker = randomBytes(4).toString('hex')
  const emailOf = (tag: string) => `e2e-reqerr-${marker}-${tag}@autobom.test`
  const trackingId = () => randomBytes(6).toString('hex').toUpperCase()
  const signedInId = trackingId()
  const anonymousId = trackingId()
  const requestIds = [signedInId, anonymousId]
  const path = `/api/e2e/request-errors/${marker}`
  const message = `e2e seeded failure ${marker} (password=***)`
  const stack = `Error: ${message}\n    at seeded (e2e/requestErrors.e2e.spec.ts:1:1)`
  const createdUserIds: string[] = []
  let adminId = ''

  test.beforeAll(async () => {
    const payload = await getPayload({ config })
    const makeUser = async (tag: string, roleCode: 'admin' | 'user') => {
      const email = emailOf(tag)
      const doc = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true },
        overrideAccess: true,
      })
      createdUserIds.push(String(doc.id))
      return String(doc.id)
    }
    adminId = await makeUser('admin', 'admin')
    await makeUser('plain', 'user')
    // 时间往后拨几分钟：别的用例在应用里出意外错误时也会落几条，往后拨保证这两条排在「最近几条」的最前面
    await getDbPool().query(
      `INSERT INTO request_errors (request_id, method, path, status, error_name, error_message, error_code, stack, user_id, app_version, created_at, updated_at)
       VALUES ($1, 'POST', $2, 500, 'Error', $3, 'ECONNREFUSED', $4, $5, '9.9.9', now() + interval '2 minutes', now() + interval '2 minutes')`,
      [signedInId, path, message, stack, adminId],
    )
    await getDbPool().query(
      `INSERT INTO request_errors (request_id, status, error_name, error_message, created_at, updated_at)
       VALUES ($1, 500, 'Error', 'e2e seeded failure without a request object', now() + interval '3 minutes', now() + interval '3 minutes')`,
      [anonymousId],
    )
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    await pool.query('DELETE FROM request_errors WHERE request_id = ANY($1::text[])', [requestIds])
    if (createdUserIds.length === 0) return
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [createdUserIds, createdUserIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
  })

  // 走登录页同一条接口，带上可信来源（脚本里的请求不会自带）；lang 是后台的语言（Cookie payload-lng）
  const session = async (browser: Browser, email: string, lang?: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    if (lang) await context.addCookies([{ name: 'payload-lng', value: lang, url: serverURL }])
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  type Json = Record<string, unknown>
  const lookUp = async (request: APIRequestContext, requestId: string) => {
    const response = await request.get(`${serverURL}/api/admin/request-errors?requestId=${encodeURIComponent(requestId)}`)
    return { status: response.status(), body: (await response.json().catch(() => ({}))) as Json }
  }

  test('查询接口：未登录 401、普通用户 403；管理员查得到（不分大小写），查不到与格式不对都回空', async ({ browser }) => {
    const admin = await session(browser, emailOf('admin'))
    const found = await lookUp(admin.request, signedInId.toLowerCase())
    expect(found.status).toBe(200)
    expect(found.body.record).toMatchObject({
      requestId: signedInId,
      method: 'POST',
      path,
      status: 500,
      errorName: 'Error',
      errorMessage: message,
      errorCode: 'ECONNREFUSED',
      userId: adminId,
      appVersion: '9.9.9',
    })
    expect(found.body.accountLabel).toBe(emailOf('admin'))
    expect((found.body.record as Json).stack).toContain('at seeded')

    const anonymous = await lookUp(admin.request, anonymousId)
    expect(anonymous.status).toBe(200)
    expect(anonymous.body.record).toMatchObject({ requestId: anonymousId, method: null, path: null, userId: null, stack: null })
    expect(anonymous.body.accountLabel).toBeNull()

    for (const query of [trackingId(), 'not-a-tracking-id', '']) {
      const missing = await lookUp(admin.request, query)
      expect(missing.status).toBe(200)
      expect(missing.body).toEqual({ success: true, record: null, accountLabel: null })
    }
    await admin.close()

    const plain = await session(browser, emailOf('plain'))
    expect((await lookUp(plain.request, signedInId)).status).toBe(403)
    await plain.close()

    const stranger = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await lookUp(stranger.request, signedInId)).status).toBe(401)
    await stranger.close()
  })

  test('运维台（英文）：最近几条排在最前面，凭追踪号查得出接口、账号、版本与调用栈；格式不对与查不到各有一句说明', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'), 'en')
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/ops`)
    const section = page.getByTestId('ops-request-errors')
    await expect(section).toBeVisible()
    await expect(section.locator('h2')).toHaveText('Look up a request error by tracking ID')

    // 最近几条按时间倒序：没有请求对象的那一条在前
    const rows = section.getByTestId('ops-request-errors-rows').locator('tr')
    await expect(rows.nth(0)).toContainText(anonymousId)
    await expect(rows.nth(0)).toContainText('(not recorded)')
    await expect(rows.nth(0)).toContainText('(no account recognised)')
    await expect(rows.nth(1)).toContainText(signedInId)
    await expect(rows.nth(1)).toContainText(`POST ${path}`)
    await expect(rows.nth(1)).toContainText('9.9.9')
    await expect(rows.nth(1).getByRole('link', { name: emailOf('admin') })).toHaveAttribute('href', `/admin/collections/users/${adminId}`)

    // 界面文字都是英文（表体里的原因是数据，不在采集范围里）。Payload 后台的页面没有 main 元素：不限定容器
    await expectEnglish(
      page,
      'OPS_REQUEST_ERRORS',
      {
        within: '',
        attributes: [],
        text: '[data-testid="ops-request-errors"] h2, [data-testid="ops-request-errors"] h3, [data-testid="ops-request-errors"] p, [data-testid="ops-request-errors"] th, [data-testid="request-error-lookup"] label span, [data-testid="request-error-all"]',
      },
      8,
    )

    const input = page.getByTestId('request-error-input')
    const submit = page.getByTestId('request-error-submit')
    await expect(submit).toBeDisabled()
    await expect(input).toHaveAttribute('placeholder', 'Tracking ID, 12 characters')

    // 追踪号不分大小写：照着响应里抄来的样子填小写也查得到
    await input.fill(signedInId.toLowerCase())
    await Promise.all([
      page.waitForResponse((item) => item.url().includes('/api/admin/request-errors?requestId=') && item.request().method() === 'GET'),
      submit.click(),
    ])
    const record = page.getByTestId('request-error-record')
    await expect(record).toBeVisible()
    await expect(record).toContainText(signedInId)
    await expect(record).toContainText(`POST ${path}`)
    await expect(record).toContainText(emailOf('admin'))
    await expect(record).toContainText('9.9.9')
    await expect(record).toContainText(message)
    await expect(record).toContainText('(ECONNREFUSED)')
    await expect(page.getByTestId('request-error-stack')).toContainText('at seeded')
    await expectEnglish(
      page,
      'OPS_REQUEST_ERROR_RECORD',
      { within: '', attributes: [], text: '[data-testid="request-error-record"] dt, [data-testid="request-error-record"] .ab-lookup__stack-title' },
      6,
    )

    // 没有认出账号的那一条：接口留空，账号一栏是一句说明
    await input.fill(anonymousId)
    await Promise.all([
      page.waitForResponse((item) => item.url().includes('/api/admin/request-errors?requestId=') && item.request().method() === 'GET'),
      submit.click(),
    ])
    await expect(record).toContainText(anonymousId)
    await expect(record).toContainText('(not recorded)')
    await expect(record).toContainText('(no account recognised)')
    await expect(page.getByTestId('request-error-stack')).toHaveCount(0)

    // 格式不对：不发请求，直接说明
    await input.fill('abc')
    await submit.click()
    await expect(page.getByTestId('request-error-invalid')).toHaveText(
      'A tracking ID has 12 upper-case letters and digits (requestId in the body, or the x-request-id header).',
    )
    await expect(record).toHaveCount(0)

    // 查不到：说明可能的原因
    const unknown = trackingId()
    await input.fill(unknown)
    await Promise.all([
      page.waitForResponse((item) => item.url().includes('/api/admin/request-errors?requestId=') && item.request().method() === 'GET'),
      submit.click(),
    ])
    await expect(page.getByTestId('request-error-empty')).toContainText('No record for this tracking ID.')

    // 「全部记录」进到后台的只读集合；最近几条里的追踪号进到那一条记录
    await page.getByTestId('request-error-all').click()
    await expect(page).toHaveURL(/\/admin\/collections\/request-errors(\?|$)/)
    await expect(page.getByText(signedInId).first()).toBeVisible()
    await page.goto(`${serverURL}/admin/ops`)
    await section.getByRole('link', { name: signedInId }).click()
    await expect(page).toHaveURL(/\/admin\/collections\/request-errors\/[0-9a-f-]{36}/)
    await expect(page.locator('#field-requestId')).toHaveValue(signedInId)
    await expect(page.locator('#field-errorMessage')).toHaveValue(message)
    await context.close()
  })

  test('运维台（中文）：同一段界面的文字是中文', async ({ browser }) => {
    const context = await session(browser, emailOf('admin'), 'zh')
    const page = await context.newPage()
    await page.goto(`${serverURL}/admin/ops`)
    const section = page.getByTestId('ops-request-errors')
    await expect(section.locator('h2')).toHaveText('按追踪号查接口错误')
    await expect(section.locator('h3')).toHaveText('最近的接口错误')
    await expect(section.locator('thead')).toContainText('追踪号')
    await expect(page.getByTestId('request-error-input')).toHaveAttribute('placeholder', '追踪号，12 位')
    await expect(page.getByTestId('request-error-all')).toHaveText('全部记录')

    await page.getByTestId('request-error-input').fill(signedInId)
    await Promise.all([
      page.waitForResponse((item) => item.url().includes('/api/admin/request-errors?requestId=') && item.request().method() === 'GET'),
      page.getByTestId('request-error-submit').click(),
    ])
    const record = page.getByTestId('request-error-record')
    await expect(record).toBeVisible()
    await expect(record).toContainText('接口')
    await expect(record).toContainText('状态码')
    await expect(record).toContainText('账号')
    await expect(record).toContainText('版本')
    await expect(page.getByTestId('ops-request-errors').locator('.ab-lookup__stack-title')).toHaveText('调用栈')
    await context.close()
  })
})
