import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 蓝图阶段 5 第一轮（N5-01 项目与客户偏好）：
// 在 /projects 页面新建/编辑/删除项目、进入项目详情并跳转预选 /bom-import、编辑并持久化客户偏好，以及匿名访问受限
test.describe('Projects & customer preferences', () => {
  let page: Page
  let customerId = ''
  const marker = `e2e-prj-${Date.now().toString(36)}`
  const customerName = `${marker}-Customer`

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const created = await payload.create({
      collection: 'customers',
      data: { name: customerName, code: `${marker.toUpperCase()}-C`, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(created.id)

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    if (customerId) {
      const payload = await getPayload({ config })
      const projects = await payload.find({ collection: 'projects', where: { customer: { equals: customerId } }, limit: 50, depth: 0, overrideAccess: true })
      for (const project of projects.docs) {
        await payload.delete({ collection: 'projects', id: project.id, overrideAccess: true }).catch(() => undefined)
      }
      await payload.delete({ collection: 'customers', id: customerId, overrideAccess: true }).catch(() => undefined)
    }
    await cleanupTestUser()
  })

  test('create, view detail, prefill bom-import, edit and delete a project', async () => {
    await page.goto(`${base}/projects`)
    await expect(page.locator('h1').first()).toContainText('Projects & customer preferences')

    // 新建项目
    await page.getByTestId('prj-new').click()
    await expect(page.getByTestId('prj-form')).toBeVisible()
    await page.locator('#prj-customer').selectOption(customerId)
    await page.locator('#prj-name').fill(`${marker}-Alpha`)
    await page.locator('#prj-code').fill(`${marker.toUpperCase()}-A1`)
    await page.locator('#prj-notes').fill('Main board rev A')
    await page.getByTestId('prj-save').click()
    await expect(page.getByTestId('prj-form')).toBeHidden()

    const row = page.locator('tbody tr', { hasText: `${marker}-Alpha` })
    await expect(row).toBeVisible()
    await expect(row).toContainText(`${marker.toUpperCase()}-A1`)

    // 进入项目详情页，验证元数据与预选跳转
    await row.getByRole('link', { name: `${marker}-Alpha` }).click()
    await expect(page.locator('h1').first()).toContainText(`${marker}-Alpha`)
    await expect(page.locator('body')).toContainText('Main board rev A')

    await page.getByRole('link', { name: 'Upload BOM for project' }).click()
    await expect(page).toHaveURL(/\/bom-import\?customerId=.*&projectId=/)
    await expect(page.locator('#customerId')).toHaveValue(customerId)
    const prefilledProject = await page.getByTestId('import-project-select').inputValue()
    expect(prefilledProject.length).toBeGreaterThan(10)

    // 返回项目页编辑并删除
    await page.goto(`${base}/projects`)
    const rowAgain = page.locator('tbody tr', { hasText: `${marker}-Alpha` })
    await expect(rowAgain).toBeVisible()
    await rowAgain.getByRole('button', { name: 'Edit' }).click()
    await page.locator('#prj-name').fill(`${marker}-Alpha-V2`)
    await page.getByTestId('prj-save').click()
    await expect(page.getByTestId('prj-form')).toBeHidden()
    const renamedRow = page.locator('tbody tr', { hasText: `${marker}-Alpha-V2` })
    await expect(renamedRow).toBeVisible()

    page.once('dialog', (dialog) => dialog.accept())
    await renamedRow.getByRole('button', { name: 'Delete' }).click()
    await expect(page.locator('tbody tr', { hasText: `${marker}-Alpha-V2` })).toHaveCount(0)
  })

  test('edit and persist customer preferences from the preferences tab', async () => {
    await page.goto(`${base}/projects?tab=preferences`)
    const prefRow = page.getByTestId(`pref-row-${customerId}`)
    await expect(prefRow).toBeVisible()

    await page.getByTestId(`prj-pref-edit-${customerId}`).click()
    await expect(page.getByTestId('prj-pref-form')).toBeVisible()
    await page.locator('#pref-sub').selectOption('strict_pn')
    await page.locator('#pref-brands').fill('TDK, MURATA')
    await page.locator('#pref-sla').fill('24')
    await page.getByTestId('prj-pref-save').click()
    await expect(page.getByTestId('prj-pref-form')).toBeHidden()

    await expect(prefRow).toContainText('Strict manufacturer PN')
    await expect(prefRow).toContainText('TDK, MURATA')
    await expect(prefRow).toContainText('24h')

    // 刷新页面确认持久化
    await page.reload()
    const reloadedRow = page.getByTestId(`pref-row-${customerId}`)
    await expect(reloadedRow).toContainText('Strict manufacturer PN')
    await expect(reloadedRow).toContainText('TDK, MURATA')
  })

  test('anonymous requests to projects and preferences APIs return 401', async () => {
    const anonymous = await page.context().browser()!.newContext()
    const listRes = await anonymous.request.get(`${base}/api/projects`)
    expect(listRes.status()).toBe(401)
    const prefRes = await anonymous.request.get(`${base}/api/customers/${customerId}/preferences`)
    expect(prefRes.status()).toBe(401)
    const pageRes = await anonymous.request.get(`${base}/projects`, { maxRedirects: 0 })
    expect([302, 307]).toContain(pageRes.status())
    await anonymous.close()
  })
})
