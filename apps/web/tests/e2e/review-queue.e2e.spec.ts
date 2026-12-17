import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'
import Redis from 'ioredis'

import { getDbPool } from '../../src/lib/db/pool'
import type { Permission } from '../../src/lib/access/permissions'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { cleanupE2eArtifacts } from '../helpers/cleanupE2eArtifacts'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { roleId } from '../helpers/roles'
import { seedForeignBom } from '../helpers/seedForeignBom'
import { seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 复核队列（平台蓝图第 9 节、阶段 3-1）：按角色用地址打开队列页，领取 / 分派 / 分诊 / 释放在页面里走一遍，
// 上传时带上复核安排，总览与 BOM 详情页接入队列。权限点在页面与接口两处都查：
// 页面走的是服务端查询，只查 REST 那层不算数（清单 N3-01）。
// 用例自建的账号、角色按 ID 清理；夹具 BOM 的版本标识以 e2e-bom- 开头，收尾时由 cleanupE2eArtifacts 清掉
test.describe('复核队列', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { everfield: '', aurora: '', scopedRole: '', scopedUser: '', engineer: '', auditor: '', blindRole: '', blind: '', queueBom: '' }
  const emailOf = (name: string) => `e2e-rq-${marker}-${name}@autobom.test`
  const queueLabel = `e2e-bom-rq-${marker}`
  let payload: Payload

  // 登录后的浏览器上下文：页面与接口请求共用 cookie；不带语言 cookie 时界面是中文
  const session = async (browser: Browser, email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }

  const addUser = async (email: string, role: string, accessibleCustomers: string[] = []) => {
    const user = await payload.create({
      collection: 'users',
      data: { email, password: PASSWORD, role, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    return String(user.id)
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    const customer = async (name: string) =>
      String((await payload.find({ collection: 'customers', where: { name: { equals: name } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]?.id || '')
    ids.everfield = await customer('Everfield')
    ids.aurora = await customer('Aurora')
    if (!ids.everfield || !ids.aurora) throw new Error('库里没有客户 Everfield / Aurora，无法准备复核队列的夹具。先执行 pnpm seed:e2e。')

    // 物料工程师、只读审计员（内置角色）；只看得到 Everfield、能领取的普通用户（权限点与内置的「普通用户」角色对齐，另带「客户：查看」才有客户筛选项）；
    // 看不了 BOM 的账号（只有「物料：查看」）
    ids.engineer = await addUser(emailOf('engineer'), await roleId(payload, 'engineer'))
    ids.auditor = await addUser(emailOf('auditor'), await roleId(payload, 'auditor'))
    const customRole = async (suffix: string, permissions: Permission[], dataScope: 'all' | 'customers') => {
      const role = await payload.create({
        collection: 'roles',
        data: { name: `E2E 复核队列 ${suffix} ${marker}`, code: `e2e-rq-${suffix}-${marker}`, permissions, dataScope, isSystem: false, status: 'active' },
        overrideAccess: true,
      })
      return String(role.id)
    }
    ids.scopedRole = await customRole('scoped', ['bom.read', 'bom.review', 'review.claim', 'customers.read'], 'customers')
    ids.scopedUser = await addUser(emailOf('scoped'), ids.scopedRole, [ids.everfield])
    ids.blindRole = await customRole('blind', ['materials.read'], 'all')
    ids.blind = await addUser(emailOf('blind'), ids.blindRole)

    // Everfield 名下一份匹配已完成、还有两条待处理行的 BOM
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${queueLabel}.xlsx`, originalFilename: `${queueLabel}.xlsx`, size: 128, sha256: queueLabel, storageKey: `e2e/${queueLabel}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: stored.id, customer: ids.everfield, versionLabel: queueLabel, hash: queueLabel, parseStatus: 'completed' },
      overrideAccess: true,
    })
    ids.queueBom = String(bomFile.id)
    for (const [index, status] of (['matched', 'needs_review'] as const).entries()) {
      await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: ids.everfield, rowNo: index + 1, rawData: { queueLabel }, description: `E2E 复核队列占位行 ${marker}`, currentStatus: status },
        overrideAccess: true,
      })
    }
  })

  test.afterAll(async () => {
    // 夹具 BOM（含上传剧本产生的那一棵树）按前缀清掉；账号与自建角色按 ID 清，先清它们产生的审计
    await cleanupE2eArtifacts().catch(() => undefined)
    const pool = getDbPool()
    const users = [ids.engineer, ids.auditor, ids.scopedUser, ids.blind].filter(Boolean)
    const roles = [ids.scopedRole, ids.blindRole].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, [...users, ...roles]])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [roles])
  })

  const queueRow = (page: Page, label = queueLabel) => page.locator('tbody tr').filter({ hasText: label })
  // beforeAll 之后才有客户 ID，所以每次现拼
  const geQueue = () => `/review?customer=${ids.everfield}`
  // 行里藏着没打开的分派对话框（选项里有各账号的邮箱），toContainText 连隐藏的文字一起算，
  // 所以断言只看某一格的可见文本（列：0 BOM、1 客户、2 项目、3 优先级、4 截止时间、5 负责人）。
  // 操作之后页面要等服务端重新渲染（开发模式下第一次还要现编译接口），放宽到 30 秒
  const cell = (page: Page, index: number) => queueRow(page).locator('td').nth(index)
  const assigneeCell = (page: Page) => cell(page, 5)
  const settled = { timeout: 30_000 }
  // 点一个会弹出确认框的按钮，返回确认框上的文字。处理器必须在点击之前注册：点击要到确认框被处理完才返回，
  // 先 await 点击再去处理框（或者把两者放进 Promise.all）都会互相等到超时
  const clickWithConfirm = async (page: Page, target: Locator, action: 'accept' | 'dismiss') => {
    let message = ''
    page.once('dialog', async (dialog) => {
      message = dialog.message()
      await dialog[action]()
    })
    await target.click()
    return message
  }
  const assigneeOf = async () => {
    const doc = await payload.findByID({ collection: 'bom-files', id: ids.queueBom, depth: 0, overrideAccess: true })
    return typeof doc.reviewAssignee === 'string' ? doc.reviewAssignee : ''
  }

  test('物料工程师：在队列页领取、释放、分派、分诊、替人释放，每一步页面上都跟着变并留审计', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}${geQueue()}`)
    await expect(page.locator('main h1')).toHaveText('复核队列')
    await expect(page.locator('.side-nav a[href="/review"]')).toBeVisible()
    await expect(page.getByRole('heading', { name: '工作量' })).toBeVisible()

    // 领取
    const row = queueRow(page)
    await expect(row).toBeVisible()
    await expect(assigneeCell(page)).toHaveText('未领取')
    await expect(cell(page, 4)).toHaveText('不限时')
    await row.getByRole('button', { name: '领取', exact: true }).click()
    await expect(assigneeCell(page)).toContainText(emailOf('engineer'), settled)
    expect(await assigneeOf()).toBe(ids.engineer)

    // 自己领取的自己释放（不用确认）
    await row.getByRole('button', { name: '释放', exact: true }).click()
    await expect(assigneeCell(page)).toHaveText('未领取', settled)

    // 分派给只看得到 Everfield 的普通用户（接得了这份 BOM）
    await row.getByRole('button', { name: '分派', exact: true }).click()
    const assignDialog = page.locator('dialog[open]')
    await expect(assignDialog.getByRole('heading', { name: '分派复核' })).toBeVisible()
    await assignDialog.locator('select[name="assigneeId"]').selectOption(ids.scopedUser)
    await assignDialog.getByRole('button', { name: '分派', exact: true }).click()
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await expect(assigneeCell(page)).toContainText(emailOf('scoped'), settled)
    expect(await assigneeOf()).toBe(ids.scopedUser)

    // 分诊：紧急、项目
    await row.getByRole('button', { name: '分诊', exact: true }).click()
    const triageDialog = page.locator('dialog[open]')
    await triageDialog.locator('select[name="priority"]').selectOption('urgent')
    await triageDialog.locator('input[name="projectName"]').fill('E2E 机型 X')
    await triageDialog.getByRole('button', { name: '保存' }).click()
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await expect(cell(page, 3).locator('.status[title="urgent"]')).toHaveText('紧急', settled)
    await expect(cell(page, 2)).toHaveText('E2E 机型 X')
    const triaged = await payload.findByID({ collection: 'bom-files', id: ids.queueBom, depth: 0, overrideAccess: true })
    expect(triaged.reviewPriority).toBe('urgent')
    expect(triaged.projectName).toBe('E2E 机型 X')

    // 替别人释放要先确认：取消就什么都不变，确认才释放
    const release = row.getByRole('button', { name: '释放', exact: true })
    const cancelMessage = await clickWithConfirm(page, release, 'dismiss')
    expect(cancelMessage).toContain(emailOf('scoped'))
    expect(await assigneeOf()).toBe(ids.scopedUser)
    await expect(assigneeCell(page)).toContainText(emailOf('scoped'))
    await clickWithConfirm(page, release, 'accept')
    await expect(assigneeCell(page)).toHaveText('未领取', settled)
    expect(await assigneeOf()).toBe('')

    // 每一步都留了审计
    const audits = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: ids.queueBom }, module: { equals: 'review' } }, sort: 'createdAt', depth: 0, overrideAccess: true })
    expect(audits.docs.map((log) => log.action)).toEqual(['review_claim', 'review_release', 'review_assign', 'review_triage', 'review_release'])
    await context.close()
  })

  test('只读审计员：看得到队列与工作量，页面上没有操作入口，接口上也领不了', async ({ browser }) => {
    const context = await session(browser, emailOf('auditor'))
    const page = await context.newPage()
    await page.goto(`${serverURL}${geQueue()}`)
    await expect(queueRow(page)).toBeVisible()
    for (const name of ['领取', '分派', '分诊', '释放']) await expect(page.getByRole('button', { name })).toHaveCount(0)
    const claimed = await context.request.post(`${serverURL}/api/bom/${ids.queueBom}/review-claim`, { data: {} })
    expect(claimed.status()).toBe(403)
    expect(((await claimed.json()) as { message: string }).message).toBe('当前账号没有「复核：领取」权限。')
    expect((await context.request.patch(`${serverURL}/api/bom/${ids.queueBom}/review-triage`, { data: { priority: 'high' } })).status()).toBe(403)
    expect((await context.request.get(`${serverURL}/api/review/assignees?customerId=${ids.everfield}`)).status()).toBe(403)
    // 队列数据接口对只读账号开放（BOM：查看）
    const queue = await context.request.get(`${serverURL}/api/review/queue?customer=${ids.everfield}`)
    expect(queue.status()).toBe(200)
    expect(((await queue.json()) as { queue: { items: Array<{ id: string }> } }).queue.items.map((item) => item.id)).toContain(ids.queueBom)
    await context.close()
  })

  test('普通用户：只看得到自己客户范围内的 BOM，能领取、不能分派与分诊；范围外的凭地址与接口都碰不到', async ({ browser }) => {
    const context = await session(browser, emailOf('scoped'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/review`)
    await expect(queueRow(page).getByRole('button', { name: '领取', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '分派', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '分诊', exact: true })).toHaveCount(0)
    // 客户筛选项里只有 Everfield
    const options = await page.locator('#rq-filter-customer option').allInnerTexts()
    expect(options.some((text) => text.includes('Aurora'))).toBe(false)
    expect(options.some((text) => text.includes('Everfield'))).toBe(true)

    // Aurora 名下的 BOM（范围外）：接口 403；页面上按 Aurora 筛什么都没有
    const foreign = await seedForeignBom(payload, 'Aurora')
    const denied = await context.request.post(`${serverURL}/api/bom/${foreign.id}/review-claim`, { data: {} })
    expect(denied.status()).toBe(403)
    await page.goto(`${serverURL}/review?customer=${ids.aurora}`)
    await expect(page.getByText('队列里没有符合条件的 BOM。')).toBeVisible()

    // 自己范围内的：接口能领；页面上跟着变；已经被别人领取的没有释放入口（没有分派权限）
    const allowed = await context.request.post(`${serverURL}/api/bom/${ids.queueBom}/review-claim`, { data: {} })
    expect(allowed.status(), await allowed.text()).toBe(200)
    await page.goto(`${serverURL}${geQueue()}`)
    await expect(assigneeCell(page)).toContainText(emailOf('scoped'))
    expect((await context.request.post(`${serverURL}/api/bom/${ids.queueBom}/review-claim`, { data: { assigneeId: ids.engineer } })).status()).toBe(403)
    await context.close()
  })

  test('没有「BOM：查看」权限点的账号：侧边栏没有入口，凭地址打开是说明面板，接口 403', async ({ browser }) => {
    const context = await session(browser, emailOf('blind'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.side-nav a[href="/review"]')).toHaveCount(0)
    await expect(page.getByText('待复核 BOM', { exact: true })).toHaveCount(0)
    await page.goto(`${serverURL}/review`)
    await expect(page.getByRole('heading', { name: '不能查看复核队列' })).toBeVisible()
    await expect(page.getByText('当前账号没有「BOM：查看」权限。需要查看时，请联系系统管理员。')).toBeVisible()
    expect((await context.request.get(`${serverURL}/api/review/queue`)).status()).toBe(403)
    await context.close()
  })

  test('BOM 详情页与总览都接到了队列', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    // 详情页的信息条：负责人、优先级；工具栏里有回队列的入口
    await page.goto(`${serverURL}/bom/${ids.queueBom}`)
    const strip = page.locator('.bom-stat-strip')
    await expect(strip).toContainText('负责人')
    await expect(strip).toContainText(emailOf('scoped'))
    await expect(strip.locator('.status[title="urgent"]')).toHaveText('紧急')
    await expect(page.locator('.inline-action a[href="/review"]')).toBeVisible()
    // 详情页里直接替人释放（同样先确认）：信息条跟着变
    const message = await clickWithConfirm(page, page.locator('.inline-action').getByRole('button', { name: '释放', exact: true }), 'accept')
    expect(message).toContain(emailOf('scoped'))
    await expect(strip).toContainText('未领取', settled)

    // 总览：待复核的数字卡片链到队列，待办清单的标题上有入口
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.metric-grid a[href="/review"]')).toBeVisible()
    await expect(page.locator('#worklist a[href="/review"]')).toBeVisible()
    await context.close()
  })

  test('英文界面：标题、操作与筛选都是英文', async ({ browser }) => {
    const context = await session(browser, emailOf('engineer'))
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    const page = await context.newPage()
    await page.goto(`${serverURL}${geQueue()}`)
    await expect(page.locator('main h1')).toHaveText('Review queue')
    await expect(page.getByRole('heading', { name: 'Workload' })).toBeVisible()
    await expect(queueRow(page).getByRole('button', { name: 'Claim', exact: true })).toBeVisible()
    await expect(queueRow(page).getByRole('button', { name: 'Triage', exact: true })).toBeVisible()
    await expect(page.locator('#rq-filter-sort option').first()).toHaveText('Due date (earliest first)')
    await context.close()
  })

  test('上传时带上复核安排：转化完成后 BOM 带着优先级、截止时间与项目出现在队列里', async ({ browser }) => {
    // 转化要走队列（Worker）；Redis 不可达时跳过
    const redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:16379', { lazyConnect: true, connectTimeout: 2000, maxRetriesPerRequest: 0 })
    const reachable = await redis.connect().then(() => redis.ping()).catch(() => false)
    await redis.disconnect()
    test.skip(!reachable, 'Redis 不可达：转化需要队列（worker 进程）')

    const context = await session(browser, emailOf('engineer'))
    const page = await context.newPage()
    await page.goto(`${serverURL}/bom-import`)
    await page.selectOption('#customerId', ids.everfield)
    await page.setInputFiles('#file', await makeFixtureBom())
    await page.selectOption('#reviewPriority', 'high')
    // datetime-local 填的是浏览器本地时间；表单会换成带时区的 ISO 时间再提交
    await page.fill('#reviewDueAt', '2030-01-15T10:00')
    await page.fill('#projectName', 'E2E 上传带复核安排')
    await page.click('button[type="submit"]')
    const link = page.getByRole('link', { name: '查看任务详情' })
    await expect(link).toBeVisible({ timeout: 60_000 })
    const importJobId = String(await link.getAttribute('href')).split('/').pop()!

    // 轮询任务结束（worker 消费导入队列）
    const readJob = async () => {
      const doc = await payload.findByID({ collection: 'import-jobs', id: importJobId, depth: 0, overrideAccess: true }).catch(() => null)
      return doc ? { status: doc.status, bomFileId: String((doc.finalStats as { bomFile?: unknown } | null)?.bomFile || ''), errorDetails: doc.errorDetails } : null
    }
    let job = await readJob()
    for (let attempt = 0; attempt < 60 && job?.status !== 'completed' && job?.status !== 'failed'; attempt += 1) {
      await page.waitForTimeout(2000)
      job = await readJob()
    }
    if (job?.status !== 'completed') throw new Error(`导入任务没有完成：${JSON.stringify(job?.errorDetails)}`)
    const bomFileId = job.bomFileId

    const bomFile = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true })
    expect(bomFile.reviewPriority).toBe('high')
    expect(bomFile.projectName).toBe('E2E 上传带复核安排')
    expect(bomFile.reviewDueAt).toBe(new Date('2030-01-15T10:00').toISOString())
    // 还有待处理行：在队列里，没有记完成
    expect(bomFile.reviewCompletedAt).toBeNull()
    await page.goto(`${serverURL}/review?customer=${ids.everfield}&priority=high&project=${encodeURIComponent('上传带复核安排')}`)
    await expect(queueRow(page, String(bomFile.versionLabel))).toBeVisible()
    await context.close()
  })
})
