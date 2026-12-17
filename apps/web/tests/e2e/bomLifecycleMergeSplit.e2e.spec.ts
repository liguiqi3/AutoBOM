import { test, expect, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { login } from '../helpers/login'
import { seedTestUser, testUser } from '../helpers/seedUser'
import { cleanupLifecycleE2E, seedLifecycleE2E, type LifecycleE2EFixture } from '../helpers/seedLifecycleFixture'

const base = 'http://localhost:3000'

test.describe('N5-03：BOM 生命周期状态机、冻结与合并拆分端到端', () => {
  test.describe.configure({ mode: 'serial' })

  let page: Page
  let fixture: LifecycleE2EFixture

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const payload = await getPayload({ config })
    fixture = await seedLifecycleE2E(payload)
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    await context.addCookies([{ name: 'autobom-locale', value: 'zh', url: base }])
  })

  test.afterAll(async () => {
    await page?.context().close().catch(() => undefined)
    if (fixture) await cleanupLifecycleE2E(fixture)
  })

  test('BOM 详情生命周期栏：冻结/解冻 → 标记已交付 → 撤回交付（含原因）→ 归档/取消归档 → 查看流转历史', async () => {
    await page.goto(`${base}/bom/${fixture.bomReadyId}`)

    const bar = page.getByTestId('bom-lifecycle-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toHaveAttribute('data-stage', 'ready_to_deliver')

    // 冻结 → 出现只读锁定提示，解冻恢复
    await page.getByTestId('lc-action-freeze').click()
    await expect(page.getByTestId('lc-frozen-badge')).toBeVisible()
    await expect(page.getByTestId('lc-locked-banner')).toBeVisible()
    await page.getByTestId('lc-action-unfreeze').click()
    await expect(page.getByTestId('lc-frozen-badge')).toHaveCount(0)

    // 标记已交付 → 阶段切为 delivered
    await page.getByTestId('lc-action-deliver').click()
    await expect(bar).toHaveAttribute('data-stage', 'delivered')
    await expect(page.getByTestId('lc-locked-banner')).toBeVisible()

    // 撤回交付（需填写原因）
    await page.getByTestId('lc-action-reopen_delivery').click()
    await expect(page.getByTestId('lc-note-box')).toBeVisible()
    await page.getByTestId('lc-note-input').fill('客户要求补充替代料')
    await page.getByTestId('lc-note-confirm').click()
    await expect(bar).toHaveAttribute('data-stage', 'ready_to_deliver')

    // 归档 → 取消归档
    await page.getByTestId('lc-action-archive').click()
    await expect(bar).toHaveAttribute('data-stage', 'archived')
    await page.getByTestId('lc-action-unarchive').click()
    await expect(bar).toHaveAttribute('data-stage', 'ready_to_deliver')

    // 接口的拒绝原因按请求的语言取词（清单第 166 节；此前这几句在英文等语言下回的是中文）：
    // 英文界面下对未归档的 BOM 取消归档、给一个不存在的动作，回的都是英文；两次都没有写成流转记录
    const context = page.context()
    await context.addCookies([{ name: 'autobom-locale', value: 'en', url: base }])
    const refused = await context.request.post(`${base}/api/bom/${fixture.bomReadyId}/lifecycle`, { headers: { Origin: base }, data: { action: 'unarchive' } })
    expect(refused.status()).toBe(422)
    expect(((await refused.json()) as { message?: string }).message).toBe('Only an archived BOM can be unarchived.')
    const invalid = await context.request.post(`${base}/api/bom/${fixture.bomReadyId}/lifecycle`, { headers: { Origin: base }, data: { action: 'teleport' } })
    expect(invalid.status()).toBe(422)
    expect(((await invalid.json()) as { message?: string }).message).toBe('Unsupported status transition action.')
    await context.addCookies([{ name: 'autobom-locale', value: 'zh', url: base }])

    // 展开状态流转记录，确认 6 条流转均在列表里
    await page.getByTestId('lc-history-toggle').click()
    const history = page.getByTestId('lc-history')
    await expect(history).toBeVisible()
    await expect(history.locator('tbody tr')).toHaveCount(6)
    await expect(history).toContainText('客户要求补充替代料')
  })

  test('BOM 详情按行非破坏性拆分：勾选 2 行生成新 BOM，含拆分来源追溯且原 BOM 行数不变', async () => {
    await page.goto(`${base}/bom/${fixture.bomReadyId}`)

    await page.getByTestId('split-row-1').check()
    await page.getByTestId('split-row-3').check()
    await expect(page.getByTestId('bom-split-bar')).toBeVisible()
    await page.getByTestId('bom-split-label').fill(`${fixture.marker}-split-sub`)
    await page.getByTestId('bom-split-run-matching').uncheck()
    await page.getByTestId('bom-split-submit').click()

    await expect(page.getByTestId('bom-split-result')).toBeVisible()
    await page.getByTestId('bom-split-result-link').click()
    await page.waitForURL(/\/bom\/[0-9a-f-]+/i)

    await expect(page.getByTestId('lc-provenance')).toContainText(fixture.bomReadyLabel)
    await expect(page.locator('.bom-rows-table tbody tr')).toHaveCount(2)
  })

  test('多文件合并页面 /bom/merge：勾选同客户 2 份 BOM 合并为新 BOM 并展示全部来源链接', async () => {
    await page.goto(`${base}/bom/merge?customerId=${fixture.customerId}`)

    await expect(page.getByTestId('merge-bom-list')).toBeVisible()
    await page.getByTestId(`merge-check-${fixture.bomMergeAId}`).check()
    await page.getByTestId(`merge-check-${fixture.bomMergeBId}`).check()
    await expect(page.getByTestId('merge-selected-summary')).toContainText('3')

    await page.getByTestId('merge-label').fill(`${fixture.marker}-merged-all`)
    await page.getByTestId('merge-run-matching').uncheck()
    await page.getByTestId('merge-submit').click()

    await expect(page.getByTestId('merge-result-banner')).toBeVisible()
    await page.getByTestId('merge-result-link').click()
    await page.waitForURL(/\/bom\/[0-9a-f-]+/i)

    const provenance = page.getByTestId('lc-provenance')
    await expect(provenance).toContainText(fixture.bomMergeALabel)
    await expect(provenance).toContainText(fixture.bomMergeBLabel)
    await expect(page.locator('.bom-rows-table tbody tr')).toHaveCount(3)
  })
})
