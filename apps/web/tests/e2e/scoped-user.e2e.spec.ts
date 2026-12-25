import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'
import { cleanupE2eArtifacts } from '../helpers/cleanupE2eArtifacts'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { sameOriginHeaders } from '../helpers/sameOriginHeaders'
import { seedForeignBom } from '../helpers/seedForeignBom'
import { seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const scopedEmail = 'scoped@autobom.local'
const scopedPassword = 'TestPassword123!'

// 普通用户的 BOM 转化链路：上传页只列出自己范围内的客户；上传后能看到任务状态并打开任务详情；
// 后台的任务列表仍不对其开放。v0.12.0 之前普通用户上传后无从跟进任务
test.describe('普通用户的 BOM 转化链路', () => {
  test.describe.configure({ mode: 'serial' })
  let customerId = ''
  let jobPath = ''

  test.beforeAll(async () => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const customer = await payload.find({ collection: 'customers', where: { name: { equals: 'Everfield' } }, limit: 1, overrideAccess: true })
    customerId = String(customer.docs[0]?.id || '')
    // 只授权 Everfield 的普通用户（幂等：已存在则原地更新）
    const fields = { password: scopedPassword, role: await roleId(payload, 'user'), status: 'active', _verified: true, accessibleCustomers: [customerId] }
    const existing = await payload.find({ collection: 'users', where: { email: { equals: scopedEmail } }, limit: 1, overrideAccess: true })
    if (existing.docs[0]) {
      await payload.update({ collection: 'users', id: existing.docs[0].id, data: fields as never, overrideAccess: true })
    } else {
      await payload.create({ collection: 'users', data: { email: scopedEmail, ...fields } as never, overrideAccess: true })
    }
  })

  test.afterAll(async () => {
    // 先清夹具 BOM 及其导入任务（任务由该用户触发，不清掉的话账号删不掉），再清账号与相关审计
    await cleanupE2eArtifacts()
    const payload = await getPayload({ config })
    const existing = await payload.find({ collection: 'users', where: { email: { equals: scopedEmail } }, limit: 1, overrideAccess: true })
    const id = existing.docs[0]?.id
    if (id) {
      await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: String(id) } }, overrideAccess: true }).catch(() => undefined)
      await payload.delete({ collection: 'users', id, overrideAccess: true })
    }
  })

  test('上传页只列出自己客户范围内的客户', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    await page.goto(`${serverURL}/bom-import`)
    await expect(page.locator('main h1')).toBeVisible()
    const options = await page.locator('#customerId option').allInnerTexts()
    expect(options.filter((text) => text.trim() !== '请选择客户')).toEqual(['Everfield'])
  })

  test('上传后可以跟进任务状态并打开任务详情', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    await page.goto(`${serverURL}/bom-import`)
    await page.selectOption('#customerId', { label: 'Everfield' })
    await page.setInputFiles('#file', await makeFixtureBom())
    await page.click('button[type="submit"]')
    await expect(page.getByText('任务已创建并进入 BOM 转化队列。')).toBeVisible({ timeout: 60_000 })

    // 「最近任务」里出现刚提交的任务
    await expect(page.locator('main').getByText('最近任务')).toBeVisible()
    const link = page.getByRole('link', { name: '查看任务详情' })
    await expect(link).toBeVisible()
    // 任务详情是工作台页面（/import-jobs/…），对触发人开放
    jobPath = (await link.getAttribute('href')) || ''
    expect(jobPath).toMatch(/^\/import-jobs\/.+$/)

    // 任务详情对触发人开放：能看到状态，但看不到仅限管理人员的重试操作
    await link.click()
    await expect(page.locator('main h1')).toHaveText('导入任务详情')
    await expect(page.locator('main .status').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: '任务操作' })).toHaveCount(0)
    await expect(page.getByText('无访问权限')).toHaveCount(0)
  })

  test('「最近任务」列出自己的任务；后台任务列表仍无权访问', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    const jobId = jobPath.split('/').pop() || ''
    await page.goto(`${serverURL}/bom-import`)
    await expect(page.locator('main a').filter({ hasText: `${jobId.slice(0, 8)}…` }).first()).toBeVisible()

    // 旧地址也转到后台里的任务列表：普通用户没有「进入后台」权限点，被后台的门禁拦下
    await page.goto(`${serverURL}/admin/import-jobs`)
    await expect(page).toHaveURL(/\/admin\/collections\/import-jobs/)
    await expect(page.locator('.ab-denied')).toBeVisible()
    await expect(page.locator('.ab-denied h1')).toHaveText('没有进入后台的权限')
    // 返回链接只回工作台，页面上没有任何任务数据
    await expect(page.locator('.ab-denied a[href="/dashboard"]')).toBeVisible()
    await expect(page.locator('.ab-denied')).not.toContainText(jobId.slice(0, 8))
  })

  // 页面走服务端查询：Local API 默认绕过访问控制，REST 那层的权限管不到这里。
  // v0.12.0 之前普通用户凭 URL 就能打开别的客户的 BOM 详情、匹配详情和任何导入任务
  test('范围之外的 BOM、匹配详情、任务详情凭 URL 也打不开', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    const payload = await getPayload({ config })
    const foreignQuery = {
      collection: 'bom-files' as const,
      where: { customer: { not_equals: customerId } },
      sort: '-createdAt' as const,
      limit: 5,
      depth: 0 as const,
      overrideAccess: true,
    }
    let foreign = await payload.find(foreignQuery)
    // 全新库里没有其它客户的 BOM：现造一个。这是越权的回归守卫，不能因为没数据就跳过
    if (!foreign.docs.find((doc) => doc.importJob && doc.parseStatus === 'completed')) {
      await seedForeignBom(payload)
      foreign = await payload.find(foreignQuery)
    }
    const target = foreign.docs.find((doc) => doc.importJob && doc.parseStatus === 'completed')
    if (!target) throw new Error('没能准备出其它客户的 BOM，无法验证范围之外的数据是否真的打不开')
    const run = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: String(target.id) } }, limit: 1, depth: 0, overrideAccess: true })
    const jobId = typeof target.importJob === 'object' && target.importJob ? target.importJob.id : String(target.importJob)
    const urls = [`/bom/${target.id}`, `/import-jobs/${jobId}`, `/matching-runs/${String(run.docs[0]?.id || '')}`]

    for (const url of urls) {
      const result = await page.request.get(`${serverURL}${url}`, { headers: sameOriginHeaders(serverURL) })
      const body = await result.text()
      // 详情页不设加载骨架，notFound() 返回的是真实的 404；正文里也不能带出对方的任何数据
      expect(result.status(), url).toBe(404)
      expect(body, url).not.toContain(target.versionLabel)
    }

    // 页面上给出可读的 404 说明，而不是一片空白
    await page.goto(`${serverURL}/bom/${target.id}`)
    await expect(page.getByRole('heading', { name: '页面不存在' })).toBeVisible()
  })

  test('匹配记录只列出自己客户范围内的运行；侧栏不出无权访问的入口', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    const payload = await getPayload({ config })
    await page.goto(`${serverURL}/matching-runs`)

    // 范围外最近的运行：页面上出现它们的前 8 位就算泄露
    const foreign = await payload.find({ collection: 'matching-runs', where: { customer: { not_equals: customerId } }, sort: '-createdAt', limit: 50, depth: 0, overrideAccess: true })
    const foreignShort = new Set(foreign.docs.map((doc) => String(doc.id).slice(0, 8)))
    for (const text of await page.locator('tbody td.mono a').allInnerTexts()) {
      expect(foreignShort.has(text.replace('…', '')), `范围外的运行出现在列表里：${text}`).toBe(false)
    }

    const nav = page.locator('nav.side-nav')
    await expect(nav.getByRole('link', { name: '我的正则规则' })).toBeVisible()
    await expect(nav.getByRole('link', { name: '匹配记录' })).toHaveClass(/active/)
    for (const label of ['导入任务', '用户管理', '角色权限', '审计日志', '规则版本', '正则算子库', '客户真值表']) {
      await expect(nav.getByRole('link', { name: label, exact: true }), label).toHaveCount(0)
    }
    // 任务详情对触发人开放，侧栏高亮的是他进得去的那一页
    await page.goto(`${serverURL}${jobPath}`)
    await expect(nav.getByRole('link', { name: 'BOM 转化', exact: true })).toHaveClass(/active/)
    await expect(nav.getByRole('link', { name: '导入任务', exact: true })).toHaveCount(0)
  })

  // 任务完成时 worker 会写暂存汇总：此前这一步把上传参数（含客户）整个覆盖掉，
  // 普通用户的工作台因此统计不到自己的任务
  test('任务完成后总览能统计到它：「今日导入」按任务的客户归到自己名下', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    const jobId = jobPath.split('/').pop() || ''
    expect(jobId).not.toBe('')
    const payload = await getPayload({ config })
    let stats: Record<string, unknown> = {}
    let status = ''
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const doc = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
      status = String(doc.status)
      if (status === 'completed' || status === 'failed') {
        stats = (doc.stagingStats ?? {}) as Record<string, unknown>
        break
      }
      await page.waitForTimeout(2000)
    }
    expect(status, '任务应在限定时间内完成（需要 worker 在跑）').toBe('completed')
    expect(stats.customerId).toBe(customerId)
    expect(Number(stats.total)).toBeGreaterThan(0)

    await page.goto(`${serverURL}/dashboard`)
    const card = page.locator('.metric-grid .card').filter({ hasText: '今日导入' })
    await expect(card.locator('.metric-value a')).toHaveAttribute('href', '/bom-import')
    expect(Number(await card.locator('.metric-value').innerText())).toBeGreaterThanOrEqual(1)
  })

  // 物料库（清单第 205 节）：普通用户在自己的库里建库、改名、删除；系统库只读；有自己的库之后上传页多出选库的选单
  test('我的物料库：新建、改名、删除自己的库，系统库只读，上传页可以选库', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    await page.goto(`${serverURL}/libraries`)
    await expect(page.locator('main h1')).toHaveText('我的物料库')
    await expect(page.getByRole('navigation').getByRole('link', { name: '我的物料库' })).toBeVisible()

    // 系统库那一行：只有「查看物料」，没有导入、改名与删除（普通用户没有「数据导入」与「物料：维护」）
    const systemRow = page.locator('main tbody tr').filter({ hasText: '系统物料库' })
    await expect(systemRow).toBeVisible()
    await expect(systemRow.getByRole('button', { name: '改名' })).toHaveCount(0)
    await expect(systemRow.getByRole('button', { name: '删除' })).toHaveCount(0)
    await expect(systemRow.getByRole('button', { name: '导入物料' })).toHaveCount(0)
    await expect(systemRow.getByRole('link', { name: '查看物料' })).toHaveAttribute('href', /\/materials\?library=/)

    // 新建：空名字时按钮是灰的，填了名字才能点；新行是私有库
    const name = `e2e 库 ${Date.now().toString(36)}`
    await expect(page.getByTestId('library-create')).toBeDisabled()
    await page.getByTestId('library-name').fill(name)
    await page.getByTestId('library-create').click()
    const row = page.locator('main tbody tr').filter({ hasText: name })
    await expect(row).toBeVisible()
    await expect(row).toContainText('私有库')
    const libraryId = ((await row.getByRole('link', { name: '查看物料' }).getAttribute('href')) || '').split('library=').pop() || ''
    expect(libraryId).toMatch(/^[0-9a-f-]{36}$/)

    // 改名：展开小表单，保存后清单按新名字显示
    const renamed = `${name}（改）`
    await row.getByRole('button', { name: '改名' }).click()
    await page.getByTestId(`library-rename-name-${libraryId}`).fill(renamed)
    await page.getByTestId(`library-rename-save-${libraryId}`).click()
    await expect(page.locator('main tbody tr').filter({ hasText: renamed })).toBeVisible()
    await expect(page.locator('main tbody tr').filter({ hasText: name })).toHaveCount(1)

    // 上传页：有自己的库之后多出「物料库」选单，默认选最近改动的那个（自己的库）
    await page.goto(`${serverURL}/bom-import`)
    const select = page.getByTestId('material-library-select')
    await expect(select).toBeVisible()
    await expect(select.locator('option')).toContainText(['系统物料库', renamed])
    expect(await select.inputValue()).toBe(libraryId)

    // 删除要确认；空库删得掉，清单里不再有它
    page.once('dialog', (dialog) => void dialog.accept())
    await page.goto(`${serverURL}/libraries`)
    await page.getByTestId(`library-delete-${libraryId}`).click()
    await expect(page.locator('main tbody tr').filter({ hasText: renamed })).toHaveCount(0)
    // 库删掉之后上传页的选单收起
    await page.goto(`${serverURL}/bom-import`)
    await expect(page.getByTestId('material-library-select')).toHaveCount(0)
  })

  test('我的物料库在英文界面下的标题与按钮', async ({ page }) => {
    const response = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: scopedEmail, password: scopedPassword } })
    expect(response.ok()).toBe(true)
    await page.context().addCookies([{ name: 'autobom-locale', value: 'en', url: serverURL }])
    await page.goto(`${serverURL}/libraries`)
    await expect(page.locator('main h1')).toHaveText('My material libraries')
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible()
    // 系统库那一行：名字、类型与「查看物料」都是英文；v2.34.0 起系统库也有「导出 Excel」与「修订历史」（能读这个库就能导出、看修订），
    // v2.36.0 起还有「复用报告」；但没有改名、删除、成员与导入（系统库不共享、不能删、导入只在有权限时出现，这个账号没有）
    const systemRow = page.locator('main tbody tr').filter({ hasText: 'System material library' })
    await expect(systemRow).toBeVisible()
    await expect(systemRow).toContainText('System')
    await expect(systemRow.getByRole('link', { name: 'View materials' })).toHaveAttribute('href', /\/materials\?library=/)
    await expect(systemRow.getByRole('button', { name: 'Export Excel' })).toBeVisible()
    await expect(systemRow.getByRole('button', { name: 'Revisions' })).toBeVisible()
    await expect(systemRow.getByRole('button', { name: 'Reuse report' })).toBeVisible()
    await expect(systemRow.getByRole('button')).toHaveCount(3)
  })
})
