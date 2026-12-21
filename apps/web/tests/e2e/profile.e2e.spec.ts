import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { login } from '../helpers/login'

const base = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 个人资料（资料这一轮）的端到端：改显示名、上传与删除头像（1×1 的 PNG，接口自己裁）、
// 物料收藏与取消（详情页头与检索行的星标）、我的收藏列表、我的 BOM 两个页签（我上传的 / 我复核过的）、
// 头像接口没登录 401、别人的收藏接口看不到、手机宽度下三个账号页面不横向滚动。
// 「我复核过的」只断言空状态与页签切换：造一条人工确认记录要连带规则版本与匹配运行（四张表），
// 那条路的结构由 myBoms 服务与集成层面守，端到端不重复铺这条链
test.describe('个人资料与收藏', () => {
  const marker = Date.now().toString(36)
  const email = `e2e-profile-${marker}@autobom.test`
  const otherEmail = `e2e-profile-other-${marker}@autobom.test`
  const customerName = `端到端客户-${marker}`
  const ids = { users: [] as string[], material: '', bom: '', customer: '', storedFile: '' }
  let page: Page

  // 1×1 PNG（最小编码：文件头 + IHDR + IDAT + IEND），接口按文件头认类型
  const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )

  test.beforeAll(async ({ browser }) => {
    const payload = await getPayload({ config })
    const engineerRole = (await payload.find({ collection: 'roles', where: { code: { equals: 'engineer' } }, limit: 1, overrideAccess: true })).docs[0]
    for (const mail of [email, otherEmail]) {
      const user = await payload.create({
        collection: 'users',
        data: { email: mail, username: mail, password: PASSWORD, role: engineerRole?.id, status: 'active', _verified: true } as never,
        overrideAccess: true,
      })
      ids.users.push(String(user.id))
    }
    // 物料与一份本账号上传的 BOM（stored-files → customers → bom-files），给收藏与「我上传的」页签用
    const material = await payload.create({
      collection: 'materials',
      data: { materialCode: `AB-E2E-${marker}`, normalizedName: '端到端测试电阻', manufacturer: '端到端厂商', manufacturerPN: `E2E-${marker}`, isActive: true } as never,
      overrideAccess: true,
    })
    ids.material = String(material.id)
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: { filename: `e2e-${marker}.xlsx`, originalFilename: `e2e-${marker}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 1, sha256: `e2e${marker}`, storageKey: `raw/bom/e2e/e2e-${marker}.xlsx`, bucket: 'local', sourceType: 'bom' } as never,
      overrideAccess: true,
    })
    ids.storedFile = String(storedFile.id)
    const customer = await payload.create({ collection: 'customers', data: { name: customerName } as never, overrideAccess: true })
    ids.customer = String(customer.id)
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.storedFile, customer: ids.customer, versionLabel: `E2E-${marker}`, hash: `e2e${marker}`, uploadedBy: ids.users[0], parseStatus: 'uploaded' } as never,
      overrideAccess: true,
    })
    ids.bom = String(bom.id)

    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(base) })
    page = await context.newPage()
    await login({ page, user: { email, password: PASSWORD } })
  })

  test.afterAll(async () => {
    const payload = await getPayload({ config })
    // 先清收藏（没有外键依赖的先走），再按建号顺序的倒序删记录
    await payload.delete({ collection: 'material-favorites', where: { user: { in: ids.users } }, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'bom-files', id: ids.bom, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'stored-files', id: ids.storedFile, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'materials', id: ids.material, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'customers', id: ids.customer, overrideAccess: true }).catch(() => undefined)
    await getDbPoolCleanup(ids.users)
    void payload
  })

  const getDbPoolCleanup = async (_ids: string[]) => {
    // 账号最后删：审计与账号的清理与别的端到端同一做法（直接 SQL，按 ID 清）
    const { getDbPool } = await import('../../src/lib/db/pool')
    await getDbPool().query('DELETE FROM users WHERE id = ANY($1::uuid[])', [_ids])
  }

  test('个人资料页：改显示名并保存，库里与页头菜单都是新名字；用户 ID 可见', async () => {
    await page.goto(`${base}/account/profile`)
    await expect(page.getByTestId('account-profile-page')).toBeVisible()
    const publicId = (await page.getByTestId('profile-public-id').textContent()) as string
    expect(publicId).toMatch(/^U[0-9A-HJ-KM-NP-TV-Z]{8}$/)

    await page.getByTestId('profile-display-name').fill('端到端显示名')
    await page.getByTestId('profile-save').click()
    await expect(page.getByTestId('profile-message')).toContainText('已保存', { timeout: 15_000 })

    // 库里存的是新显示名；页头账户菜单的头部也是它
    const payload = await getPayload({ config })
    const user = await payload.findByID({ collection: 'users', id: ids.users[0], depth: 0, overrideAccess: true })
    expect(user.displayName).toBe('端到端显示名')
    await page.getByTestId('user-menu-toggle').click()
    await expect(page.getByTestId('user-menu-panel')).toContainText('端到端显示名')
  })

  test('头像：上传后读取接口回图、个人页显示；删除后读取接口 404；未登录访问读取接口 401', async () => {
    await page.goto(`${base}/account/profile`)
    await page.getByTestId('profile-avatar-input').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: TINY_PNG })
    await page.getByTestId('profile-avatar-upload').click()
    await expect(page.getByTestId('profile-message')).toContainText('头像已更新', { timeout: 15_000 })

    const payload = await getPayload({ config })
    const user = await payload.findByID({ collection: 'users', id: ids.users[0], depth: 0, overrideAccess: true })
    expect(user.avatarUpdatedAt).toBeTruthy()

    // 登录状态下读取接口回图片；没有头像的另一个账号回 404
    const mine = await page.request.get(`${base}/api/account/avatar/${ids.users[0]}`)
    expect(mine.ok()).toBe(true)
    expect(mine.headers()['content-type']).toContain('image/')
    const other = await page.request.get(`${base}/api/account/avatar/${ids.users[1]}`)
    expect(other.status()).toBe(404)

    // 删除头像后指针清空、读取接口 404
    await page.getByTestId('profile-avatar-delete').click()
    await expect(page.getByTestId('profile-message')).toContainText('头像已删除', { timeout: 15_000 })
    const after = await page.request.get(`${base}/api/account/avatar/${ids.users[0]}`)
    expect(after.status()).toBe(404)

    // 未登录访问读取接口一律 401（另一条没有会话的接口客户端）
    const anonymousContext = await page.context().browser()!.newContext({ extraHTTPHeaders: clientHeaders(base) })
    const unauth = await anonymousContext.request.get(`${base}/api/account/avatar/${ids.users[0]}`)
    expect(unauth.status()).toBe(401)
    await anonymousContext.close()
  })

  test('收藏：详情页头星标收藏、列表行星标取消，我的收藏列表跟着变', async () => {
    // 详情页头收藏
    await page.goto(`${base}/materials/${ids.material}`)
    const star = page.getByTestId(`favorite-star-${ids.material}`)
    await expect(star).toBeVisible()
    await star.click()
    await expect(star).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 })

    await page.goto(`${base}/account/favorites`)
    await expect(page.getByTestId('favorites-rows')).toContainText(`AB-E2E-${marker}`, { timeout: 15_000 })

    // 物料检索的行上星标取消（等请求返回后状态翻回）
    await page.goto(`${base}/materials`)
    const rowStar = page.getByTestId(`favorite-star-${ids.material}`)
    await expect(rowStar).toBeVisible()
    await rowStar.click()
    await expect(rowStar).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 })
    await page.goto(`${base}/account/favorites`)
    await expect(page.getByTestId('favorites-empty')).toBeVisible({ timeout: 15_000 })
  })

  test('我的 BOM：两个页签切换，「我上传的」有这份 BOM 并链到详情；别人的看不见', async () => {
    await page.goto(`${base}/account/my-boms`)
    await expect(page.getByTestId('my-boms-tab-uploaded')).toContainText('我上传的')
    await page.getByTestId('my-boms-tab-reviewed').click()
    await expect(page.getByTestId('my-boms-empty')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('my-boms-tab-uploaded').click()
    const row = page.getByTestId(`my-bom-row-${ids.bom}`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    await expect(row.locator('a')).toHaveAttribute('href', `/bom/${ids.bom}`)

    // 另一个账号（同角色）：他名下没有上传过 BOM，也没有收藏
    const otherContext = await page.context().browser()!.newContext({ extraHTTPHeaders: clientHeaders(base) })
    const otherPage = await otherContext.newPage()
    await login({ page: otherPage, user: { email: otherEmail, password: PASSWORD } })
    await otherPage.goto(`${base}/account/my-boms`)
    await expect(otherPage.getByTestId('my-boms-empty')).toBeVisible({ timeout: 15_000 })
    const othersFavorites = await otherPage.request.get(`${base}/api/account/favorites`)
    expect(othersFavorites.ok()).toBe(true)
    const body = (await othersFavorites.json()) as { favorites?: unknown[] }
    expect(body.favorites).toEqual([])
    await otherContext.close()
  })

  test('手机宽度（390px）下三个账号页面不横向滚动', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    for (const path of ['/account/profile', '/account/favorites', '/account/my-boms']) {
      await page.goto(`${base}${path}`)
      await expect(page.getByTestId('account-profile-page').or(page.getByTestId('account-favorites-page')).or(page.getByTestId('account-my-boms-page'))).toBeVisible()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `${path} 在 390px 下横向溢出 ${overflow}px`).toBeLessThanOrEqual(0)
    }
    await page.setViewportSize({ width: 1280, height: 800 })
  })
})
