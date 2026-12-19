import { test, expect } from '@playwright/test'
import { getPayload } from 'payload'

import { ensureDefaultRuleVersion } from '../../src/modules/matching'
import config from '../../src/payload.config.js'
import { login } from '../helpers/login'
import { chooseLanguage } from '../helpers/languageSwitcher'
import { cleanupTestUser, seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'

// 规则中心（v0.5.2）：真值表 / 算子库 / 规则版本 三个配置页面。
// v0.14.0 起三页都在 Payload 后台里（平台蓝图阶段 2-6）：工作台侧边栏的入口直接指向后台，旧地址永久重定向过去。
// 后台语言跟随浏览器（默认英文），这里的断言按英文写
test.describe('规则中心页面', () => {
  let customerId = ''

  test.beforeAll(async () => {
    await seedTestUser()
    // 全新库里没有规则版本与客户：各现造一份，用例不依赖跑在它前面的别的用例
    const payload = await getPayload({ config })
    await ensureDefaultRuleVersion(payload)
    // 客户编码留空，由集合的钩子按名称生成
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E rule-center ${Date.now().toString(36)}` } as never,
      overrideAccess: true,
    })
    customerId = String(customer.id)
  })

  test.afterAll(async () => {
    // 只删本用例建的那一个客户：先删挂在它上面的记录与它的审计行，都按记下来的 ID
    if (customerId) {
      const payload = await getPayload({ config })
      await payload.delete({ collection: 'truth-records', where: { customer: { equals: customerId } }, overrideAccess: true }).catch(() => undefined)
      await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: customerId } }, overrideAccess: true }).catch(() => undefined)
      await payload.delete({ collection: 'customers', id: customerId, overrideAccess: true }).catch(() => undefined)
    }
    await cleanupTestUser()
  })

  test.beforeEach(async ({ page }) => {
    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })
  })

  test('侧边栏：规则配置分组的入口指向后台里的页面', async ({ page }) => {
    await page.goto(`${serverURL}/dashboard`)
    const nav = page.locator('nav.side-nav')
    await expect(nav.getByRole('link', { name: '客户真值表', exact: true })).toHaveAttribute('href', '/admin/collections/truth-records')
    await expect(nav.getByRole('link', { name: '正则算子库', exact: true })).toHaveAttribute('href', '/admin/collections/regex-patterns')
    await expect(nav.getByRole('link', { name: '规则版本', exact: true })).toHaveAttribute('href', '/admin/collections/rule-versions')
    // 个人规则是工作台页面，不在后台里；「管理后台」是后台首页
    await expect(nav.getByRole('link', { name: '我的正则规则', exact: true })).toHaveAttribute('href', '/my-rules')
    await expect(nav.getByRole('link', { name: '管理后台', exact: true })).toHaveAttribute('href', '/admin')
  })

  test('客户真值表在后台里：客户标签条可见，点客户后列表只剩这个客户', async ({ page }) => {
    // 旧地址永久重定向到后台里的真值表
    await page.goto(`${serverURL}/truth-tables`)
    await expect(page).toHaveURL(/\/admin\/collections\/truth-records/)
    await expect(page.locator('h1', { hasText: 'Truth Tables' })).toBeVisible()

    await expect(page.locator('.ab-chips__chip').first()).toHaveText('All customers')
    await expect(page.locator('.ab-chips__chip--active')).toHaveCount(1)
    // 筛选条件写进地址，与 Payload 列表自己的过滤条件是同一个参数，刷新、分享都还在
    await page.locator(`.ab-chips__chip[href*="${customerId}"]`).click()
    await expect(page).toHaveURL(/where%5Bcustomer%5D%5Bequals%5D=/)
    await expect(page.locator('.ab-chips__chip--active')).toHaveText(/E2E rule-center/)
  })

  test('正则算子库在后台里：按版本筛选的工具条可见', async ({ page }) => {
    await page.goto(`${serverURL}/regex-patterns`)
    await expect(page).toHaveURL(/\/admin\/collections\/regex-patterns/)
    await expect(page.locator('h1', { hasText: 'Regex Operators' })).toBeVisible()
    await expect(page.locator('.ab-toolbar select')).toBeVisible()
  })

  test('规则版本在后台里：列表每行带状态与处境说明', async ({ page }) => {
    await page.goto(`${serverURL}/rule-versions`)
    await expect(page).toHaveURL(/\/admin\/collections\/rule-versions/)
    await expect(page.locator('h1', { hasText: 'Rule Versions' })).toBeVisible()
    await expect(page.locator('.ab-status').first()).toBeVisible()
    // 状态徽标下面一行小字说明这个版本的处境（运行中 / 候选 / 已归档）
    await expect(page.locator('.ab-status .ab-status__note').first()).toBeVisible()
  })

  test('帮助中心：板块切换 + 三级目录 + 服务状态圆点', async ({ page }) => {
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.header-actions').getByRole('link', { name: '帮助文档' })).toBeVisible()

    await page.goto(`${serverURL}/help`)
    await expect(page.getByRole('heading', { name: '帮助文档' })).toBeVisible()
    // 板块一：用户与工程师指南（含快速上手与 FAQ 二级节）
    await expect(page.getByRole('tab', { name: '用户与工程师指南' })).toBeVisible()
    await expect(page.locator('#ug-quickstart')).toBeVisible()
    await expect(page.locator('#ug-faq')).toBeVisible()
    // 切到板块二：二次开发指南（含开源与许可）
    await page.getByRole('tab', { name: '二次开发指南' }).click()
    await expect(page.locator('#dg-arch')).toBeVisible()
    await expect(page.locator('#dg-license')).toBeVisible()
    await expect(page.getByText(/Apache License 2.0/).first()).toBeVisible()
    // 侧边栏健康状态圆点存在
    await expect(page.locator('.server-dot')).toBeVisible()
  })

  test('语言切换：英语全局适配与恢复（v0.7 国际化）', async ({ page }) => {
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.lang-switch .lang-switch-trigger')).toBeVisible()

    // 切英语（自绘下拉，第 195 节起不再是原生 select）：侧边栏/标题/顶栏/html lang 全部适配
    await chooseLanguage(page, 'en')
    await expect(page.locator('.nav-group-label').first()).toHaveText('Workbench')
    await expect(page.getByRole('heading', { name: 'Workbench Overview' })).toBeVisible()
    await expect(page.locator('.header-actions').getByRole('link', { name: 'Help' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    // 后台入口的文案也跟着变，地址不变
    await expect(page.locator('nav.side-nav').getByRole('link', { name: 'Admin panel', exact: true })).toHaveAttribute('href', '/admin')

    // 帮助页：英文环境下开发指南板块为英文版
    await page.goto(`${serverURL}/help`)
    await expect(page.getByRole('tab', { name: 'Developer Guide' })).toBeVisible()

    // 恢复中文
    await page.goto(`${serverURL}/dashboard`)
    await chooseLanguage(page, 'zh')
    await expect(page.getByRole('heading', { name: '工作台总览' })).toBeVisible()
  })
})
