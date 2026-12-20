import { expect, test, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { seedTestUser, testUser } from '../helpers/seedUser'

const base = 'http://localhost:3000'

// 表单按内容定宽的守护（清单第 188、189 节）：工作台带表单的页面上，看得见的输入框、下拉、多行文本都不超过 480px，
// 桌面（1440）与平板横放（1024）各量一遍。登录、注册这类窄面板里的表单是另一套（占满面板），后台是 Payload 自己的表单，都不在其列。
// 第 189 节全站排查时铺开过的几处：合并 BOM 的三个字段（1150px）、四个编辑器的「用途说明」与「文件名模板」（992px）、
// 匹配方案的「优选制造商」（992px）、我的正则规则的搜索框（692px）、1024 宽下批量报价的客户下拉（920px）
const PAGES: Array<[name: string, path: string]> = [
  ['bom-import', '/bom-import'],
  ['bom-merge', '/bom/merge'],
  ['conversion-profile-new', '/conversion-profiles/new'],
  ['import-profile-new', '/import-profiles/new'],
  ['matching-profile-new', '/matching-profiles/new'],
  ['export-template-new', '/export-templates/new'],
  ['my-rules', '/my-rules'],
  ['quotations', '/quotations'],
  ['projects', '/projects'],
  ['account-security', '/account/security'],
  ['solder', '/solder'],
]
// 勾选、单选、文件、按钮这类不是打字的控件，宽度由内容定，不量
const SKIP_TYPES: string[] = ['checkbox', 'radio', 'hidden', 'file', 'submit', 'button', 'range', 'color']
const LIMIT = 480

test.describe('Form controls are sized to their content', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
  })

  for (const width of [1440, 1024]) {
    for (const [name, path] of PAGES) {
      test(`${name} at ${width}px: no text control is wider than ${LIMIT}px`, async () => {
        await page.setViewportSize({ width, height: 900 })
        const response = await page.goto(`${base}${path}`)
        expect(response?.status(), `${path} 应该打得开`).toBe(200)
        await page.locator('main').first().waitFor()
        await page.waitForTimeout(400)
        const wide = await page.evaluate(
          ({ skip, limit }: { skip: string[]; limit: number }): string[] => {
            const out: string[] = []
            for (const element of Array.from(document.querySelectorAll('main input, main select, main textarea'))) {
              const type = ((element as HTMLInputElement).type || element.tagName.toLowerCase()).toLowerCase()
              if (skip.includes(type)) continue
              const rect = element.getBoundingClientRect()
              if (rect.width === 0 || rect.height === 0 || rect.width <= limit) continue
              const labels = (element as HTMLInputElement).labels
              const label = (labels && labels[0] ? labels[0].innerText : '') || element.getAttribute('aria-label') || element.getAttribute('placeholder') || (element as HTMLInputElement).name || ''
              out.push(`${element.tagName.toLowerCase()}[${type}] ${Math.round(rect.width)}px "${label.trim().replace(/\s+/g, ' ').slice(0, 40)}"`)
            }
            return out
          },
          { skip: SKIP_TYPES, limit: LIMIT },
        )
        expect(wide).toEqual([])
      })
    }
  }
})
