import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { notifyRecipients } from '@/modules/notify'
import { login } from '../helpers/login'
import { seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

test.describe('N5-04：通知中心分类筛选与即时通讯渠道端到端', () => {
  test.describe.configure({ mode: 'serial' })

  let page: Page
  let userId = ''
  const marker = `e2enc-${Date.now().toString(36)}`
  const createdNotificationIds: string[] = []

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    const userRes = await payload.find({ collection: 'users', where: { email: { equals: testUser.email } }, limit: 1, overrideAccess: true })
    userId = String(userRes.docs[0].id)

    await notifyRecipients(payload, {
      recipients: [{ id: userId }],
      kind: 'bom_import_completed',
      data: { bomFileId: `${marker}-bom`, label: `${marker}-job.xlsx`, customer: 'E2E客户', totalRows: 12, openRows: 4 },
      targetId: `${marker}-bom`,
    })
    await notifyRecipients(payload, {
      recipients: [{ id: userId }],
      kind: 'review_approval_requested',
      data: { bomFileId: `${marker}-bom`, label: `${marker}-apv.xlsx`, customer: 'E2E客户', name: '工程师' },
      targetId: `${marker}-bom`,
    })
    const seeded = await payload.find({
      collection: 'notifications',
      where: { and: [{ recipient: { equals: userId } }, { targetId: { equals: `${marker}-bom` } }] },
      limit: 20,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of seeded.docs) createdNotificationIds.push(String(doc.id))

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'zh', url: base }])
  })

  test.afterAll(async () => {
    await page?.context().close().catch(() => undefined)
    if (createdNotificationIds.length > 0) {
      await getDbPool().query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [createdNotificationIds])
    }
  })

  test('通知中心展示渠道状态栏、支持按分类筛选并可一键触发 IM 连通性测试', async ({ request }) => {
    // 匿名访问 test-im 返回 401
    const anon = await request.post(`${base}/api/notifications/test-im`, { headers: { Origin: base } })
    expect(anon.status()).toBe(401)

    await page.goto(`${base}/notifications`)
    await expect(page.getByTestId('notif-channels')).toBeVisible()
    await expect(page.getByTestId('notif-im-provider')).toHaveText('mock')

    // 切换到「任务完成」分类：仅出现导入完成通知，不出现四眼审批通知
    await page.getByTestId('notif-cat-jobs').click()
    await page.waitForURL(/category=jobs/)
    await expect(page.locator('.notif-table')).toContainText(`${marker}-job.xlsx`)
    await expect(page.locator('.notif-table')).not.toContainText(`${marker}-apv.xlsx`)

    // 切换到「四眼审批」分类
    await page.getByTestId('notif-cat-approval').click()
    await page.waitForURL(/category=approval/)
    await expect(page.locator('.notif-table')).toContainText(`${marker}-apv.xlsx`)
    await expect(page.locator('.notif-table')).not.toContainText(`${marker}-job.xlsx`)

    // 一键发送 IM 测试消息
    await page.getByTestId('notif-test-im').click()
    await expect(page.getByTestId('notif-test-im-feedback')).toContainText('mock')
  })
})
