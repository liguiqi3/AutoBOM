import { expect, test, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { getPayload, type Payload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { roleId } from '../helpers/roles'
import { seedTestUser, testUser } from '../helpers/seedUser'
import config from '../../src/payload.config.js'

// 企业登录（后台配置的提供方）的端到端（2026-12-19）。四件事：
// 1. 系统管理员经后台建一家 OAuth 2 提供方（密钥只写）、启用，登录页出现「Sign in with ACME Pass」按钮；
// 2. 账号安全页的「企业账号」块：已关联的清单、解除关联（两步确认）的成功、可关联清单与「关联」按钮；
// 3. 没有「企业登录：管理」权限点的人：后台里看不到这个集合，REST 读写一律 403；
// 4. 公开的提供方清单（/api/auth/sso/providers）不要求登录，且只回 slug、名称与类型。
// 完整的「经假提供方登录并建号 / 第二次按外部身份命中 / 解除关联的拒绝」由集成用例覆盖
// （tests/int/ssoLogin.int.spec.ts 对着真库跑；协议层由 src/lib/security/ssoFlow.test.ts 在不连库的情况下全链路核对）。
// 用例自建的记录全部按 ID 清理

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
const PROVIDER_SLUG = `e2e-sso-${randomBytes(3).toString('hex')}`

let payload: Payload
let providerId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  payload = await getPayload({ config })
})

test.afterAll(async () => {
  const pool = getDbPool()
  if (providerId) await pool.query('DELETE FROM sso_providers WHERE id = $1', [providerId])
  if (userIds.length > 0) {
    await pool.query('DELETE FROM sso_identities WHERE user_id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  }
})

const createTestAccount = async (roleCode: string): Promise<{ id: string; email: string }> => {
  const created = await payload.create({
    collection: 'users',
    data: {
      email: `${PROVIDER_SLUG}-${roleCode}-${userIds.length}@autobom.test`,
      username: `${PROVIDER_SLUG}_${roleCode}_${userIds.length}`,
      password: PASSWORD,
      role: await roleId(payload, roleCode),
      status: 'active',
      _verified: true,
    } as never,
    overrideAccess: true,
  })
  userIds.push(String(created.id))
  return { id: String(created.id), email: String(created.email) }
}

const loginViaApi = async (request: import('@playwright/test').APIRequestContext, email: string): Promise<string> => {
  const login = await request.post(`${serverURL}/api/auth/login`, {
    data: { identifier: email, password: PASSWORD },
    headers: { 'x-forwarded-for': '203.0.113.10' },
  })
  expect(login.ok()).toBeTruthy()
  // 登录接口只把会话令牌放在 HttpOnly 的 Set-Cookie 里，正文里不回显；这里按浏览器收到的那个 Cookie 取值
  const setCookie = login.headers()['set-cookie'] ?? ''
  const token = /payload-token=([^;]+)/.exec(setCookie)?.[1] ?? ''
  expect(token).toBeTruthy()
  return token
}

// 工作台与后台固定成英文，断言的文案才稳定；会话经 cookie 带上（goto 不收请求头）
const openWithEnglish = async (page: Page, path: string, token: string): Promise<void> => {
  await page.context().addCookies([
    { name: 'autobom-locale', value: 'en', url: serverURL },
    { name: 'payload-lng', value: 'en', url: serverURL },
    { name: 'payload-token', value: token, url: serverURL },
  ])
  await page.goto(`${serverURL}${path}`)
}

test.describe('企业登录：后台配置 → 登录页按钮 → 账号安全页的企业账号块', () => {
  test('后台建提供方并启用；登录页出按钮，名称按界面语言取', async ({ page, request }) => {
    await seedTestUser()
    const token = await loginViaApi(request, testUser.email)
    // 系统管理员经 REST 建一家 oauth2 提供方（clientSecret 是「只写」输入：提交了才加密入库）
    const created = await request.post(`${serverURL}/api/sso-providers`, {
      headers: { cookie: `payload-token=${token}`, origin: serverURL },
      data: {
        name: 'ACME 通行证',
        nameEn: 'ACME Pass',
        slug: PROVIDER_SLUG,
        kind: 'oauth2',
        enabled: true,
        clientId: 'e2e-client',
        clientSecret: 'e2e-secret',
        authorizationEndpoint: 'https://sso.acme.example/authorize',
        tokenEndpoint: 'https://sso.acme.example/token',
        userinfoEndpoint: 'https://sso.acme.example/userinfo',
        subjectField: 'sub',
      },
    })
    expect(created.ok(), await created.text()).toBeTruthy()
    const createdBody = (await created.json()) as { doc?: { id?: string; clientSecret?: string } }
    providerId = String(createdBody.doc?.id ?? '')
    // 响应里不回显只写输入
    expect(createdBody.doc?.clientSecret ?? '').toBe('')

    // 登录页出现按钮（内置那一家没配置环境变量，不出现）；「或」的分隔与稳定的测试锚点
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    await page.goto(`${serverURL}/login`)
    await expect(page.getByTestId(`login-sso-btn-${PROVIDER_SLUG}`)).toHaveText('Sign in with ACME Pass')
    await expect(page.getByTestId('login-sso-or')).toHaveText('or')

    // 后台列表里看得到 slug / 名称 / 是否启用
    await openWithEnglish(page, `/admin/collections/sso-providers`, token)
    await expect(page.getByText(PROVIDER_SLUG).first()).toBeVisible()
  })

  test('账号安全页的企业账号块：清单、解除关联的两步确认、可关联清单', async ({ page, request }) => {
    const createdAgain = await request
      .post(`${serverURL}/api/sso-providers`, {
        headers: { cookie: `payload-token=${await loginViaApi(request, testUser.email)}`, origin: serverURL },
        data: {
          name: 'ACME 通行证',
          nameEn: 'ACME Pass',
          slug: PROVIDER_SLUG,
          kind: 'oauth2',
          enabled: true,
          clientId: 'e2e-client',
          clientSecret: 'e2e-secret',
          authorizationEndpoint: 'https://sso.acme.example/authorize',
          tokenEndpoint: 'https://sso.acme.example/token',
          userinfoEndpoint: 'https://sso.acme.example/userinfo',
          subjectField: 'sub',
        },
      })
      .catch(() => undefined)
    // 提供方可能已在上一个用例里建好（同一 slug 会被唯一索引挡下）；确认它在
    const found = await payload.find({ collection: 'sso-providers', where: { slug: { equals: PROVIDER_SLUG } }, limit: 1, depth: 0, overrideAccess: true })
    expect(found.docs).toHaveLength(1)
    providerId = String(found.docs[0]!.id)
    // 经 REST 建提供方确实进了应用：要么新建成功（201），要么 slug 撞唯一索引被拒（400）；不能是未登录（401）
    if (createdAgain) {
      expect([201, 400], await createdAgain.text()).toContain(createdAgain.status())
    }

    const account = await createTestAccount('user')
    const token = await loginViaApi(request, account.email)
    // 直接插一条关联（完整登录链路由集成用例覆盖）：与回调里的补绑同一形状
    const identity = await payload.create({
      collection: 'sso-identities',
      data: { user: account.id, providerSlug: PROVIDER_SLUG, subject: `sub-${PROVIDER_SLUG}`, linkedBy: 'self_link' } as never,
      overrideAccess: true,
    })
    await openWithEnglish(page, '/account/security', token)
    const card = page.getByTestId('sso-accounts-card')
    await expect(card).toBeVisible()
    await expect(card).toContainText('ACME Pass')
    // 两步确认：点「Unlink」→「Confirm unlink」→ 成功提示，清单变空（测试锚点是关联记录行的 ID）
    await card.getByTestId(`sso-unlink-${String(identity.id)}`).click()
    await card.getByTestId(`sso-unlink-confirm-${String(identity.id)}`).click()
    await expect(page.getByTestId('sso-accounts-msg')).toHaveText('Unlinked.')
    await expect(page.getByTestId('sso-accounts-empty')).toBeVisible()
    // 可关联清单有按钮（启用的提供方）
    await expect(card.getByTestId(`sso-link-${PROVIDER_SLUG}`)).toHaveText('Link ACME Pass')
  })

  test('没有「企业登录：管理」权限点的人：后台看不到集合，REST 读写 403；公开清单不要求登录', async ({ page, request }) => {
    const account = await createTestAccount('user')
    const token = await loginViaApi(request, account.email)
    const headers = { cookie: `payload-token=${token}`, origin: serverURL }
    const read = await request.get(`${serverURL}/api/sso-providers?limit=1`, { headers })
    expect(read.status()).toBe(403)
    const write = await request.post(`${serverURL}/api/sso-providers`, { headers, data: { name: 'x', slug: `${PROVIDER_SLUG}-x`, kind: 'oauth2', clientId: 'c' } })
    expect(write.status()).toBe(403)
    // 后台导航里没有这个集合（普通用户连后台都进不去；有 admin.access 而没有 sso.manage 的角色看得到清单，
    // 只是建改删都做不了——集合的 read 给的是 admin.access）
    await openWithEnglish(page, '/admin', token)
    await expect(page.getByText('Enterprise SSO providers')).toHaveCount(0)
    // 公开的提供方清单：任何人都拿得到，且只有 slug、名称与类型四个字段
    const publicList = await request.get(`${serverURL}/api/auth/sso/providers`)
    expect(publicList.ok()).toBeTruthy()
    const body = (await publicList.json()) as { providers?: Array<Record<string, unknown>> }
    for (const provider of body.providers ?? []) {
      expect(Object.keys(provider).sort()).toEqual(['kind', 'name', 'nameEn', 'slug'])
    }
  })
})
