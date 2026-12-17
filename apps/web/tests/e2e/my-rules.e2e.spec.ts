import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { login } from '../helpers/login'
import { seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'
const ruleName = '工作温度范围-回归'

// 清掉测试账号名下的同名规则及其审计：开跑前和结束后各执行一次，
// 避免上一次中途失败留下的规则与本次新建的重名
const cleanupRules = async () => {
  const payload = await getPayload({ config })
  const user = await payload.find({ collection: 'users', where: { email: { equals: 'dev@autobom.local' } }, limit: 1, overrideAccess: true })
  const ownerId = String(user.docs[0]?.id || '')
  const rules = await payload.find({
    collection: 'user-regex-rules',
    where: { and: [{ name: { equals: ruleName } }, { owner: { equals: ownerId } }] },
    limit: 10,
    depth: 0,
    overrideAccess: true,
  })
  const ruleIds = rules.docs.map((rule) => String(rule.id))
  if (ruleIds.length > 0) {
    await payload.delete({ collection: 'audit-logs', where: { targetId: { in: ruleIds } }, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'user-regex-rules', where: { id: { in: ruleIds } }, overrideAccess: true })
  }
}

// 正则预览与个人规则页。预览在浏览器里执行用户输入的正则：
// 这里守住两件事——预览显示的提取结果与导入一致；灾难性回溯的表达式不能冻结页面
test.describe('正则预览与个人规则', () => {
  test.beforeAll(async () => {
    await seedTestUser()
    await cleanupRules()
  })

  test.afterAll(async () => {
    await cleanupRules()
  })

  test.beforeEach(async ({ page }) => {
    await login({ page, serverURL, user: { email: 'dev@autobom.local', password: 'TestPassword123!' } })
    await page.goto(`${serverURL}/my-rules`)
    await expect(page.locator('main h1')).toBeVisible()
    await page.getByRole('button', { name: '新建规则' }).click()
    await expect(page.locator('.my-rule-panel .regex-preview')).toBeVisible()
  })

  test('预览显示命中位置、按名称推断的类型与导入时的提取值', async ({ page }) => {
    await page.locator('#rule-new-name').fill('工作温度范围')
    await page.locator('#rule-new-pattern').fill('\\d+~\\+\\d+℃')
    await page.locator('.my-rule-panel textarea').fill('工作温度 0~+85℃')

    const preview = page.locator('.my-rule-panel .regex-preview')
    await expect(preview.locator('mark')).toHaveText('0~+85℃')
    await expect(preview.getByText('导入时提取为 0~+85℃')).toBeVisible()
    // 类型由算子名称里的关键词推断；这里应当被识别为按原文写入的「工作温度」
    await expect(preview.locator('.regex-preview-note.ok')).toContainText('operatingTemperature')
  })

  test('名称里没有参数类型关键词时明确提示该算子导入时不生效', async ({ page }) => {
    await page.locator('#rule-new-name').fill('my rule')
    await page.locator('#rule-new-pattern').fill('\\d+V')
    await expect(page.locator('.my-rule-panel .regex-preview-note.warn').first()).toContainText('通用正则')
  })

  test('灾难性回溯的表达式给出提示，页面保持可操作', async ({ page }) => {
    await page.locator('#rule-new-name').fill('电阻阻值标准化')
    await page.locator('#rule-new-pattern').fill('(a+)+$')
    // 样本换成会触发指数级回溯的内容：预览结果必须来自后台线程的超时判定，而不是在主线程上硬跑
    await page.locator('.my-rule-panel textarea').fill('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaX')

    await expect(page.getByText('存在严重回溯')).toBeVisible({ timeout: 10_000 })
    // 主线程没有被冻结：表单仍然可以正常输入（卡死时这一步会超时）
    await page.locator('#rule-new-name').fill('还能继续输入')
    await expect(page.locator('#rule-new-name')).toHaveValue('还能继续输入')
  })

  test('新建带适用客户的规则、停用、删除', async ({ page }) => {
    await page.locator('#rule-new-name').fill(ruleName)
    await page.locator('#rule-new-pattern').fill('\\d+~\\+\\d+℃')
    const firstCustomer = page.locator('.my-rule-customers input[type="checkbox"]').first()
    await page.locator('.my-rule-customers summary').click()
    const customerName = (await firstCustomer.locator('xpath=..').innerText()).trim()
    await firstCustomer.check()
    await page.locator('.my-rule-actions').getByRole('button', { name: '新建规则' }).click()

    const row = page.locator('tbody tr').filter({ hasText: ruleName })
    await expect(row).toBeVisible()
    await expect(row.locator('.my-rule-chip')).toHaveText(customerName)

    await row.getByRole('button', { name: '停用' }).click()
    await expect(row.locator('.status')).toHaveText('禁用')

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: '删除' }).click()
    await expect(page.getByText('还没有规则')).toBeVisible()
  })

  // 共享算子库在后台里（平台蓝图阶段 2-6）：新建表单的「正则表达式」下面是同一个测试台，
  // 命中位置按样本即时显示。旧地址永久重定向到后台里的算子库
  test('后台算子表单里也有预览', async ({ page }) => {
    await page.goto(`${serverURL}/regex-patterns`)
    await expect(page).toHaveURL(/\/admin\/collections\/regex-patterns/)

    await page.goto(`${serverURL}/admin/collections/regex-patterns/create`)
    const bench = page.locator('.ab-bench')
    await expect(bench).toBeVisible()
    // 名称带参数类型关键词时，测试台还会给出导入时的提取值（与工作台「我的规则」同一条推断）
    await page.locator('#field-name').fill('工作温度范围')
    await page.locator('#field-pattern').fill('\\d+~\\+\\d+℃')
    await bench.locator('textarea').fill('工作温度 0~+85℃')
    await expect(bench.locator('mark')).toHaveText('0~+85℃')
    await expect(bench.locator('.regex-preview-value')).toContainText('0~+85℃')
  })
})
