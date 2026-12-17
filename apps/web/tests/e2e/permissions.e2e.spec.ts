import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { seedDraft } from '../helpers/seedDraftVersion'
import { seedTestUser, testUser } from '../helpers/seedUser'

// 权限点矩阵的端到端部分（平台蓝图 3.8 / 清单 N2-04）。三件事：
// 1. 按角色用地址打开后台页面——页面走的是服务端查询，REST 那层的权限管不到这里，所以必须真的用地址打开；
// 2. 只在路由上守卫的权限点（重试、数据导入、BOM 转化相关）：按真实请求各做一次允许与拒绝；
// 3. 新增一个角色只在后台配置就生效：角色与账号都经接口创建、分派，账号马上按新角色的权限行事，不改代码、不重启，
//    改角色的权限点也对已登录的账号立即生效。
// 用例自建的账号、角色、版本全部按 ID 清理

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
type BuiltIn = 'admin' | 'engineer' | 'auditor' | 'user'
// open 进得去；denied 被 Payload 后台的门禁拦下（没有「进入后台」权限点）；
// hidden 进得了后台，但这个集合没有查看权限：Payload 不把它列在导航里，凭地址打开显示的是自己的「Nothing found」页
type Outcome = 'open' | 'denied' | 'hidden'
type RoutePermission =
  | 'jobs.retry'
  | 'jobs.rollback'
  | 'jobs.import'
  | 'bom.import'
  | 'bom.review'
  | 'bom.reparse'
  | 'bom.export'
  | 'runs.rerun'
  | 'exports.read'
  | 'rules.publish'
  | 'review.claim'
  | 'review.assign'
  | 'review.triage'

// 后台与工作台的语言都固定成英文，断言的文案才稳定
const englishCookies = [
  { name: 'payload-lng', value: 'en', url: serverURL },
  { name: 'autobom-locale', value: 'en', url: serverURL },
]
// 一个格式合法、库里不存在的 ID：用来区分「被权限拦下（403）」和「过了权限这一关（404）」
const missingId = '00000000-0000-4000-8000-00000000e2e1'

// 后台页面都在 Payload 后台里（v0.14.0 起手写页面已删除）
const pageMatrix: Array<[path: string, Record<BuiltIn, Outcome>]> = [
  ['/admin', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/truth-records', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/regex-patterns', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/rule-versions', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/import-jobs', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/audit-logs', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  ['/admin/collections/roles', { admin: 'open', engineer: 'open', auditor: 'open', user: 'denied' }],
  // 账号集合只有系统管理员能看：物料工程师与只读审计员进得了后台，但看不到账号
  ['/admin/collections/users', { admin: 'open', engineer: 'hidden', auditor: 'hidden', user: 'denied' }],
]

// 旧的手写后台地址 → 后台里的页面（永久重定向）。各角色跟着跳过去之后的处境，必须与直接打开新地址一致：
// 手写页面原先自带的无权限面板已经没有了，拦人的只剩后台的门禁与集合的访问控制
const movedAdminPaths: Array<[from: string, to: string]> = [
  ['/admin/users', '/admin/collections/users'],
  ['/admin/roles', '/admin/collections/roles'],
  ['/admin/audit-logs', '/admin/collections/audit-logs'],
  ['/admin/import-jobs', '/admin/collections/import-jobs'],
  ['/truth-tables', '/admin/collections/truth-records'],
  ['/regex-patterns', '/admin/collections/regex-patterns'],
  ['/rule-versions', '/admin/collections/rule-versions'],
]

const assertOutcome = async (page: Page, outcome: Outcome) => {
  const denied = page.locator('.ab-denied')
  if (outcome === 'denied') {
    await expect(denied).toBeVisible()
    await expect(denied.locator('h1')).toHaveText('No access to the admin panel')
    return
  }
  await expect(denied).toHaveCount(0)
  if (outcome === 'hidden') {
    await expect(page.getByRole('heading', { name: /nothing found/i })).toBeVisible({ timeout: 30_000 })
    return
  }
  // 后台首页有总览的数字标签；集合页有列表容器。不能拿表格当标志：列表为空时 Payload 不渲染表格，只显示「没有结果」
  // （全新数据库上端到端全量运行时，导入任务列表轮到这条用例正好是空的，等了 30 秒表格也没出现）
  await expect(page.locator('.ab__kpi-label, .collection-list').first()).toBeVisible({ timeout: 30_000 })
}

test.describe('权限点矩阵', () => {
  let payload: Payload
  let admin: APIRequestContext
  const marker = Date.now().toString(36)
  const created = {
    users: [] as string[],
    roles: [] as string[],
    versions: [] as string[],
    // 导入回滚那条用例现场造的一次 BOM 转化
    customers: [] as string[],
    stored: [] as string[],
    jobs: [] as string[],
    staging: [] as string[],
    bomFiles: [] as string[],
    rows: [] as string[],
    runs: [] as string[],
    candidates: [] as string[],
  }
  const builtIn: Record<BuiltIn, string> = { admin: '', engineer: '', auditor: '', user: '' }
  const emailOf = (suffix: string) => `e2e-perm-${marker}-${suffix}@autobom.test`

  // 登录后的浏览器上下文：里面的页面与接口请求共用 cookie
  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    await context.addCookies(englishCookies)
    return context
  }

  test.beforeAll(async ({ playwright }) => {
    await seedTestUser()
    payload = await getPayload({ config })
    for (const code of Object.keys(builtIn) as BuiltIn[]) {
      const {
        docs: [role],
      } = await payload.find({ collection: 'roles', where: { code: { equals: code } }, limit: 1, depth: 0, overrideAccess: true })
      if (!role) throw new Error(`内置角色不存在：${code}`)
      builtIn[code] = String(role.id)
    }
    // 每个内置角色各建一个账号（全新数据库上没有现成的各角色账号）
    for (const code of Object.keys(builtIn) as BuiltIn[]) {
      const user = await payload.create({
        collection: 'users',
        data: { email: emailOf(code), password: PASSWORD, role: builtIn[code], status: 'active', _verified: true },
        overrideAccess: true,
      })
      created.users.push(String(user.id))
    }
    // 系统管理员的接口上下文：下面的角色与账号都经接口创建、分派（后台表单走的也是这些接口）
    admin = await playwright.request.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const login = await admin.post(`${serverURL}/api/auth/login`, { data: { identifier: testUser.email, password: testUser.password } })
    expect(login.ok()).toBe(true)
  })

  test.afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：先删审计（操作人外键指向账号），再删账号与角色；归档过的版本只能用 SQL 删
    await admin?.dispose()
    const pool = getDbPool()
    const targets = [
      ...created.users,
      ...created.roles,
      ...created.versions,
      ...created.customers,
      ...created.stored,
      ...created.jobs,
      ...created.staging,
      ...created.bomFiles,
      ...created.rows,
      ...created.runs,
      ...created.candidates,
    ]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created.users, targets])
    await pool.query('DELETE FROM user_regex_rules WHERE owner_id = ANY($1::uuid[])', [created.users])
    // BOM 那一棵树正常情况下已被回滚删掉；用例中途失败时按 ID 兜底，从子到父
    await pool.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [created.candidates])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [created.rows])
    await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [created.runs])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
    await pool.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [created.staging])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.stored])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobs])
    await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [created.versions])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    await pool.query('DELETE FROM roles_permissions WHERE parent_id = ANY($1::uuid[])', [created.roles])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [created.roles])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
  })

  // 经接口新建一个角色和一个账号（系统管理员身份）。角色只有给定的权限点，范围是「全部」
  const accountWithRole = async (permissions: string[], suffix: string) => {
    const roleResponse = await admin.post(`${serverURL}/api/roles`, {
      data: { name: `E2E ${suffix}`, code: `e2e-${marker}-${suffix}`, permissions, dataScope: 'all' },
    })
    expect(roleResponse.ok(), `create role ${suffix}: ${await roleResponse.text()}`).toBe(true)
    const role = (await roleResponse.json()) as { doc: { id: string } }
    created.roles.push(role.doc.id)
    const userResponse = await admin.post(`${serverURL}/api/users`, {
      data: { email: emailOf(suffix), password: PASSWORD, role: role.doc.id, status: 'active' },
    })
    expect(userResponse.ok(), `create user ${suffix}: ${await userResponse.text()}`).toBe(true)
    const user = (await userResponse.json()) as { doc: { id: string } }
    created.users.push(user.doc.id)
    return { roleId: role.doc.id, userId: user.doc.id, email: emailOf(suffix) }
  }

  for (const code of ['admin', 'engineer', 'auditor', 'user'] as BuiltIn[]) {
    test(`${code}：按地址打开后台页面，结果与权限矩阵一致`, async ({ browser }) => {
      const context = await session(browser, emailOf(code))
      const page = await context.newPage()
      for (const [path, outcomes] of pageMatrix) {
        await page.goto(`${serverURL}${path}`)
        await assertOutcome(page, outcomes[code])
      }
      // 旧地址跟着永久重定向过去之后，处境与直接打开新地址一致
      const outcomeOf = new Map(pageMatrix)
      for (const [from, to] of movedAdminPaths) {
        const expected = outcomeOf.get(to)
        if (!expected) throw new Error(`矩阵里没有 ${to}`)
        await page.goto(`${serverURL}${from}`)
        await assertOutcome(page, expected[code])
      }
      // 工作台页头的后台入口：有「进入后台」权限点的才看得到
      await page.goto(`${serverURL}/dashboard`)
      await expect(page.locator('main h1').first()).toBeVisible()
      await expect(page.locator('a.header-link-cms')).toHaveCount(pageMatrix[0][1][code] === 'denied' ? 0 : 1)
      await context.close()
    })
  }

  test('只在路由上守卫的权限点：有它的账号过得去，没有的账号一律 403', async ({ browser }) => {
    // 「过得去」的标志是过了权限这一关：ID 不存在得到 404、缺文件得到 422；规则版本流转是真的做成功一次
    const routes: Array<{ permission: RoutePermission; allowed: number; call: (request: APIRequestContext, draftId: string) => Promise<APIResponse> }> = [
      { permission: 'jobs.retry', allowed: 404, call: (request) => request.post(`${serverURL}/api/import-jobs/${missingId}/retry`) },
      { permission: 'jobs.rollback', allowed: 404, call: (request) => request.post(`${serverURL}/api/import-jobs/${missingId}/rollback`) },
      {
        permission: 'jobs.import',
        allowed: 422,
        call: (request) => request.post(`${serverURL}/api/admin/imports`, { multipart: { jobType: 'rule_import' } }),
      },
      { permission: 'bom.import', allowed: 422, call: (request) => request.post(`${serverURL}/api/bom/import`, { multipart: {} }) },
      {
        permission: 'bom.review',
        allowed: 404,
        call: (request) => request.post(`${serverURL}/api/bom-rows/${missingId}/review`, { data: { action: 'mark_pending' } }),
      },
      { permission: 'bom.reparse', allowed: 404, call: (request) => request.post(`${serverURL}/api/bom/${missingId}/reparse`) },
      { permission: 'bom.export', allowed: 404, call: (request) => request.post(`${serverURL}/api/bom/${missingId}/export`) },
      { permission: 'runs.rerun', allowed: 404, call: (request) => request.post(`${serverURL}/api/matching-runs/${missingId}/rerun`) },
      { permission: 'exports.read', allowed: 404, call: (request) => request.get(`${serverURL}/api/exports/e2e-missing-job`) },
      // 归档一份用例自建的草稿（归档草稿不需要通过发布门槛）
      {
        permission: 'rules.publish',
        allowed: 200,
        call: (request, draftId) => request.post(`${serverURL}/api/rule-versions/${draftId}/transition`, { data: { status: 'archived' } }),
      },
      // 复核队列：领取与分派走同一个接口（带不带 assigneeId 区分），分诊是另一个。过了权限这一关之后 BOM 不存在 → 404
      { permission: 'review.claim', allowed: 404, call: (request) => request.post(`${serverURL}/api/bom/${missingId}/review-claim`, { data: {} }) },
      { permission: 'review.assign', allowed: 404, call: (request) => request.post(`${serverURL}/api/bom/${missingId}/review-claim`, { data: { assigneeId: missingId } }) },
      { permission: 'review.triage', allowed: 404, call: (request) => request.patch(`${serverURL}/api/bom/${missingId}/review-triage`, { data: { priority: 'high' } }) },
    ]

    // 没有这些权限点的账号：只有「物料查看」，与上面任何一个路由都无关
    const outsider = await accountWithRole(['materials.read'], 'none')
    const outsiderSession = await session(browser, outsider.email)
    for (const route of routes) {
      const response = await route.call(outsiderSession.request, missingId)
      expect(response.status(), `${route.permission}: without it`).toBe(403)
    }
    await outsiderSession.close()

    for (const route of routes) {
      const account = await accountWithRole([route.permission], route.permission.replace('.', '-'))
      const context = await session(browser, account.email)
      const draftId = await seedDraft()
      created.versions.push(draftId)
      const response = await route.call(context.request, draftId)
      expect(response.status(), `${route.permission}: with it (${await response.text()})`).toBe(route.allowed)
      await context.close()
    }
  })

  test('新增一个角色只在后台配置就生效：分派给账号后马上按新角色行事，改权限点也对已登录的账号立即生效', async ({ browser }) => {
    // 一个只能看导入任务的自定义角色
    const account = await accountWithRole(['admin.access', 'jobs.read'], 'jobs-only')
    const context = await session(browser, account.email)
    const page = await context.newPage()

    await page.goto(`${serverURL}/admin/collections/import-jobs`)
    await assertOutcome(page, 'open')
    await page.goto(`${serverURL}/admin/collections/truth-records`)
    await assertOutcome(page, 'hidden')
    expect((await context.request.get(`${serverURL}/api/import-jobs?limit=1`)).status()).toBe(200)
    expect((await context.request.get(`${serverURL}/api/truth-records?limit=1`)).status()).toBe(403)

    // 给这个角色加上「规则：查看」。账号不用重新登录：下一次请求就按新的权限点走
    const updated = await admin.patch(`${serverURL}/api/roles/${account.roleId}`, {
      data: { permissions: ['admin.access', 'jobs.read', 'rules.read'] },
    })
    expect(updated.ok(), await updated.text()).toBe(true)
    expect((await context.request.get(`${serverURL}/api/truth-records?limit=1`)).status()).toBe(200)
    await page.goto(`${serverURL}/admin/collections/truth-records`)
    await assertOutcome(page, 'open')

    // 账号集合仍然看不了：能做什么由角色上的权限点决定，与内置的四个角色无关。
    // 旧地址转到这里之后也一样：拦人的是访问控制，与从哪个地址来无关
    await page.goto(`${serverURL}/admin/users`)
    await expect(page).toHaveURL(/\/admin\/collections\/users/)
    await assertOutcome(page, 'hidden')
    await context.close()
  })

  test('用户管理接口与后台表单是同一处规则：只有「管理用户」权限点的账号经接口也造不出系统管理员、动不了系统管理员的账号', async ({ browser }) => {
    // 这条接口原先以系统身份建号（不经过用户集合的钩子）：一个只有「管理用户」权限点的账号给自己造一个系统管理员就成功了
    const manager = await accountWithRole(['users.manage'], 'limited-admin')
    const context = await session(browser, manager.email)
    const {
      docs: [root],
    } = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, depth: 0, overrideAccess: true })
    if (!root) throw new Error('找不到系统管理员账号')

    // 万一「本应被拒绝」的建号成功了，把建出来的账号记下来，收尾时清掉（否则库里会留下一个系统管理员）
    const refused = async (response: APIResponse, status: number, label: string) => {
      const body = (await response.json().catch(() => ({}))) as { userId?: string }
      if (body.userId && !created.users.includes(body.userId)) created.users.push(body.userId)
      expect(response.status(), `${label}: ${JSON.stringify(body)}`).toBe(status)
    }
    const createUser = (suffix: string, role: string) => context.request.post(`${serverURL}/api/admin/users`, { data: { email: emailOf(suffix), password: PASSWORD, role } })

    await refused(await createUser('minted', 'admin'), 403, '分派系统管理员角色')
    await refused(await createUser('beyond', 'engineer'), 422, '分派权限超过自己的角色')
    await refused(await context.request.patch(`${serverURL}/api/admin/users/${root.id}`, { data: { phone: '13800000000' } }), 403, '改系统管理员的账号')
    for (const suffix of ['minted', 'beyond']) {
      const { totalDocs } = await payload.count({ collection: 'users', where: { email: { equals: emailOf(suffix) } }, overrideAccess: true })
      expect(totalDocs, `被拒绝的建号没有留下账号：${suffix}`).toBe(0)
    }

    // 分派一个权限不超过自己的角色（就是他自己的角色）：可以；审计只记一条 admin_create_user
    const allowed = await createUser('deputy', `e2e-${marker}-limited-admin`)
    expect(allowed.status(), await allowed.text()).toBe(200)
    const { userId } = (await allowed.json()) as { userId: string }
    created.users.push(userId)
    const deputy = await payload.findByID({ collection: 'users', id: userId, depth: 0, overrideAccess: true })
    expect(deputy.roleCode).toBe(`e2e-${marker}-limited-admin`)
    const audits = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: userId } }, depth: 0, overrideAccess: true })
    expect(audits.docs.map((log) => [log.module, log.action])).toEqual([['users', 'admin_create_user']])
    await context.close()
  })

  test('导入回滚走完整条链路：接口受理、Worker 在队列里执行、数据撤销、审计留痕', async () => {
    // 现场造一次已经完成的 BOM 转化：任务、暂存行、BOM 与三行、一次匹配运行与两个候选、一份转化结果文件。
    // 造出来的每一样都先记下 ID：用例中途失败时收尾也能清干净
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 回滚 ${marker}`, code: `e2e-rb-${marker}`, status: 'active' },
      overrideAccess: true,
    })
    created.customers.push(String(customer.id))
    const storedFile = async (suffix: string, sourceType: 'bom' | 'export') => {
      const file = await payload.create({
        collection: 'stored-files',
        data: {
          filename: `e2e-rb-${marker}-${suffix}.bin`,
          originalFilename: `e2e-rb-${marker}-${suffix}.bin`,
          size: 16,
          sha256: `e2e-rb-${marker}-${suffix}`,
          storageKey: `e2e/${marker}-${suffix}.bin`,
          bucket: 'autobom',
          sourceType,
        },
        overrideAccess: true,
      })
      created.stored.push(String(file.id))
      return String(file.id)
    }
    const sourceFileId = await storedFile('src', 'bom')
    const conversionFileId = await storedFile('out', 'export')
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: sourceFileId,
        sourceHash: `e2e-rb-${marker}`,
        status: 'completed',
        rollbackable: true,
        stagingStats: { customerId: customer.id },
        finalStats: {},
      },
      overrideAccess: true,
    })
    created.jobs.push(String(job.id))
    const staging = await payload.create({
      collection: 'staging-bom-rows',
      data: { importJob: job.id, sourceFile: sourceFileId, rowNo: 1, rawPayload: { marker }, validationStatus: 'valid' },
      overrideAccess: true,
    })
    created.staging.push(String(staging.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: sourceFileId, customer: customer.id, versionLabel: `e2e-rb-${marker}`, hash: `e2e-rb-${marker}`, parseStatus: 'completed', importJob: job.id },
      overrideAccess: true,
    })
    created.bomFiles.push(String(bomFile.id))
    const rowIds: string[] = []
    for (const rowNo of [1, 2, 3]) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: customer.id, rowNo, rawData: { rowNo }, description: `E2E 回滚 ${marker}`, currentStatus: 'parsed' },
        overrideAccess: true,
      })
      rowIds.push(String(row.id))
      created.rows.push(String(row.id))
    }
    const ruleVersion = await ensureDefaultRuleVersion(payload)
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFile.id, customer: customer.id, ruleVersion: ruleVersion.id, status: 'completed' },
      overrideAccess: true,
    })
    created.runs.push(String(run.id))
    for (const [index, rowId] of rowIds.slice(0, 2).entries()) {
      const candidate = await payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: run.id, bomRow: rowId, customer: customer.id, rank: index + 1, score: 90 },
        overrideAccess: true,
      })
      created.candidates.push(String(candidate.id))
    }
    await payload.update({
      collection: 'import-jobs',
      id: job.id,
      data: { finalStats: { bomFile: String(bomFile.id), conversionFile: conversionFileId } },
      overrideAccess: true,
    })

    // 受理：立即返回「回滚中」
    const accepted = await admin.post(`${serverURL}/api/import-jobs/${job.id}/rollback`)
    expect(accepted.status(), await accepted.text()).toBe(200)
    expect(await accepted.json()).toMatchObject({ success: true, status: 'rolling_back' })

    // Worker 在队列里执行：等任务变成「已回滚」
    const statusOf = async () =>
      (await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })).rollbackStatus
    await expect.poll(statusOf, { timeout: 30_000 }).toBe('rolled_back')

    // 数据撤销：BOM 及其行、匹配运行、候选、转化结果文件都没了；来源文件与暂存行保留
    const count = (collection: 'bom-files' | 'bom-rows' | 'matching-runs' | 'matching-candidates', where: Record<string, unknown>) =>
      payload.count({ collection, where: where as never, overrideAccess: true }).then((result) => result.totalDocs)
    expect(await count('bom-rows', { bomFile: { equals: bomFile.id } })).toBe(0)
    expect(await count('matching-runs', { bomFile: { equals: bomFile.id } })).toBe(0)
    expect(await count('matching-candidates', { bomRow: { in: rowIds } })).toBe(0)
    expect(await payload.findByID({ collection: 'bom-files', id: bomFile.id, depth: 0, overrideAccess: true }).catch(() => null)).toBeNull()
    expect(await payload.findByID({ collection: 'stored-files', id: conversionFileId, depth: 0, overrideAccess: true }).catch(() => null)).toBeNull()
    expect(await payload.findByID({ collection: 'stored-files', id: sourceFileId, depth: 0, overrideAccess: true })).not.toBeNull()
    expect(await payload.findByID({ collection: 'staging-bom-rows', id: staging.id, depth: 0, overrideAccess: true })).not.toBeNull()

    // 审计：受理与完成各一条，动作名可检索
    const audit = await payload.find({
      collection: 'audit-logs',
      where: { targetId: { equals: String(job.id) }, action: { equals: 'rollback_import' } },
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    })
    expect(audit.docs.map((log) => (log.afterData as { phase?: string })?.phase)).toEqual(['queued', 'completed'])

    // 已经回滚过的任务不能再受理
    const again = await admin.post(`${serverURL}/api/import-jobs/${job.id}/rollback`)
    expect(again.status(), await again.text()).toBe(422)
  })
})
