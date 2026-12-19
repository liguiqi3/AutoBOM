import { expect, request, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { LOCALE_META, type Locale } from '../../src/i18n/config'
import { dictionaries } from '../../src/i18n/dictionaries'
import { API_MESSAGES_FOUR } from '../../src/i18n/apiMessagesFour'
import { LABEL_TRANSLATIONS } from '../../src/lib/payload/labelTranslations'
import { userGuideDe } from '../../src/app/(workbench)/help/userGuideDe'
import { userGuideFr } from '../../src/app/(workbench)/help/userGuideFr'
import { userGuideJa } from '../../src/app/(workbench)/help/userGuideJa'
import { userGuideKo } from '../../src/app/(workbench)/help/userGuideKo'
import { login } from '../helpers/login'
import { chooseLanguage } from '../helpers/languageSwitcher'
import { sameOriginHeaders } from '../helpers/sameOriginHeaders'
import { cleanupTestUser, seedTestUser } from '../helpers/seedUser'

// 六种语言真正接全（第四轮）：日、法、德、韩下工作台、帮助中心、后台与接口报错都是那一种语言；前台与后台的语言选择联动；
// 定时报表记下创建时界面的语言。英文与中文由 i18n-rules.e2e.spec.ts 守。
// 期望的文字直接从词典与后台叫法表里取，不在用例里另抄一份：词典改了用例跟着变，这里守的是「页面上显示的确实是那一种语言」
const serverURL = 'http://localhost:3000'
const credentials = { email: 'dev@autobom.local', password: 'TestPassword123!' }
const cjk = /[\u3400-\u9fff]/
const kana = /[\u3040-\u30ff]/
const hangul = /[\uac00-\ud7af]/
const unfilled = /\{\w+\}/
const FOUR = ['ja', 'fr', 'de', 'ko'] as const
const GUIDES = { ja: userGuideJa, fr: userGuideFr, de: userGuideDe, ko: userGuideKo } as const

// 一段界面文字「不该是别的语言」：纯拉丁文字（API、BOM）在哪种语言里都正常；法文、德文里不该有汉字；
// 韩文里出现汉字，只有在同时有谚文时才可能是正常的；日文里本来就有汉字，不查
const noOtherLanguage = (locale: Locale, text: string): boolean => {
  if (!cjk.test(text)) return true
  if (locale === 'ja') return true
  if (locale === 'ko') return hangul.test(text)
  return false
}
// 标题要「像那种语言」：日文里有假名，韩文有谚文，法文、德文没有汉字
const looksLike = (locale: Locale, text: string): boolean => (locale === 'ja' ? kana.test(text) : locale === 'ko' ? hangul.test(text) : !cjk.test(text))
// 逐项查只对法、德、韩做；日文靠逐字的标题断言
const checksEveryText = (locale: Locale): boolean => locale !== 'ja'

// 采集页面「界面文案」里可见的几类元素（标题、表头、按钮、页签、导航链接）；单元格里的客户名、文件名是数据，不采集
const chrome = (page: Page, selector: string, root = 'main') =>
  page.locator(`${root} ${selector}`).evaluateAll((nodes) =>
    nodes.filter((node) => node.getBoundingClientRect().width > 0).map((node) => (node.textContent || '').trim()).filter(Boolean),
  )

// 没有没填的 {占位符}（词典的键在某种语言里漏了，取词时会把键名或花括号露出来）
const expectNoPlaceholder = (texts: string[], label: string) => expect(texts.filter((text) => unfilled.test(text)), `${label}_PLACEHOLDER`).toEqual([])

const setLanguage = async (page: Page, locale: Locale) => {
  await page.context().addCookies([
    { name: 'autobom-locale', value: locale, url: serverURL },
    { name: 'payload-lng', value: locale, url: serverURL },
  ])
}

test.describe('六种语言：日、法、德、韩', () => {
  test.beforeAll(async () => {
    await seedTestUser()
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  for (const locale of FOUR) {
    test(`${locale}：工作台总览、帮助中心与官网是这种语言`, async ({ page }) => {
      await login({ page, serverURL, user: credentials })
      await setLanguage(page, locale)
      const dictionary = dictionaries[locale]

      // 工作台总览：页面语言、标题、导航、表头与按钮
      await page.goto(`${serverURL}/dashboard`)
      await expect(page.locator('html'), `${locale}_HTML_LANG`).toHaveAttribute('lang', LOCALE_META[locale].htmlLang)
      const title = page.locator('main h1').first()
      await expect(title, `${locale}_DASH_TITLE`).toBeVisible()
      await expect(title, `${locale}_DASH_TITLE`).toHaveText(dictionary['page.dashboard.title'])
      expect(looksLike(locale, await title.innerText()), `${locale}_DASH_SCRIPT`).toBe(true)
      const dashboardChrome = [...(await chrome(page, 'h1, h2, h3, th, .button, .tabs a, .tabs button')), ...(await chrome(page, 'a', 'aside'))]
      expect(dashboardChrome.length, `${locale}_DASH_TEXTS`).toBeGreaterThan(5)
      expectNoPlaceholder(dashboardChrome, `${locale}_DASH`)
      if (checksEveryText(locale)) expect(dashboardChrome.filter((text) => !noOtherLanguage(locale, text)), `${locale}_DASH_CHROME`).toEqual([])

      // 帮助中心：用户指南是这种语言（页签、第一章、第一章第一节的标题），开发者指南只有中英，显示英文版并说明一句；
      // 文档站只有中英，入口指向英文站
      await page.goto(`${serverURL}/help`)
      const guide = GUIDES[locale]
      const userTab = page.getByRole('tab', { name: guide.title })
      await expect(userTab, `${locale}_HELP_TAB`).toBeVisible()
      await userTab.click()
      await expect(page.locator('.help-chapter h2').first(), `${locale}_HELP_CHAPTER`).toHaveText(guide.chapters[0].title)
      await expect(page.locator('.help-section h3').first(), `${locale}_HELP_SECTION`).toHaveText(guide.chapters[0].sections[0].title)
      await expectNoPlaceholder(await chrome(page, '.help-chapter h2, .help-section h3, .help-toc a, .help-part-tabs button, .help-chapter p'), `${locale}_HELP`)
      await expect(page.getByTestId('help-dev-guide-lang'), `${locale}_HELP_DEV_NOTE`).toHaveCount(0)
      const docsLink = page.locator('.help-docs-banner a').first()
      await expect(docsLink, `${locale}_HELP_DOCS_HREF`).toHaveAttribute('href', '/docs/en/')
      await expect(docsLink, `${locale}_HELP_DOCS_HREFLANG`).toHaveAttribute('hreflang', 'en')
      await page.getByRole('tab', { name: 'Developer Guide' }).click()
      await expect(page.getByTestId('help-dev-guide-lang'), `${locale}_HELP_DEV_NOTE`).toHaveText(dictionary['help.devGuideLang'])

      // 官网（未登录的访客也看得到）：页面语言、首屏标题、页脚栏目的名字。
      // 服务端渲染会把撇号转义成 &#x27;，比对前先还原
      const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      const visitor = await request.newContext({ baseURL: serverURL })
      try {
        const response = await visitor.get('/', { headers: { cookie: `autobom-locale=${locale}` } })
        expect(response.ok(), `${locale}_SITE_STATUS`).toBe(true)
        const html = decode(await response.text())
        expect(html, `${locale}_SITE_LANG`).toContain(`<html lang="${LOCALE_META[locale].htmlLang}"`)
        expect(html, `${locale}_SITE_TITLE`).toContain(dictionary['site.hero.title.b'])
        expect(html, `${locale}_SITE_FOOTER`).toContain(dictionary['site.footer.community'])
        expect(looksLike(locale, dictionary['site.hero.title.b']), `${locale}_SITE_SCRIPT`).toBe(true)
      } finally {
        await visitor.dispose()
      }
    })

    test(`${locale}：后台的角色列表、字段叫法与新建报表的语言选项是这种语言`, async ({ page }) => {
      await login({ page, serverURL, user: credentials })
      await setLanguage(page, locale)

      // 角色列表：标题与侧边栏导航是后台叫法表里的写法；标题与表头里没有露出别的语言
      await page.goto(`${serverURL}/admin/collections/roles`)
      const heading = page.locator('h1').first()
      await expect(heading, `${locale}_ADMIN_ROLES_TITLE`).toBeVisible({ timeout: 30_000 })
      await expect(heading, `${locale}_ADMIN_ROLES_TITLE`).toHaveText(LABEL_TRANSLATIONS.Roles[locale])
      await expect(page.locator('nav a', { hasText: LABEL_TRANSLATIONS.Users[locale] }).first(), `${locale}_ADMIN_NAV`).toBeVisible()
      const listChrome = [...(await chrome(page, 'h1, th', 'body')), ...(await chrome(page, 'a', 'nav'))]
      expect(listChrome.length, `${locale}_ADMIN_TEXTS`).toBeGreaterThan(3)
      expectNoPlaceholder(listChrome, `${locale}_ADMIN`)
      if (checksEveryText(locale)) expect(listChrome.filter((text) => !noOtherLanguage(locale, text) && text !== 'dev@autobom.local'), `${locale}_ADMIN_CHROME`).toEqual([])

      // 定时报表的新建页：「报表语言」这一个字段的叫法与说明是这种语言
      await page.goto(`${serverURL}/admin/collections/scheduled-reports/create`)
      await expect(page.locator('h1').first(), `${locale}_ADMIN_CREATE`).toBeVisible({ timeout: 30_000 })
      const reportLanguage = LABEL_TRANSLATIONS['Report language'][locale]
      await expect(page.locator('label', { hasText: reportLanguage }).first(), `${locale}_ADMIN_REPORT_LANGUAGE`).toBeVisible()
      await expect(page.getByText(LABEL_TRANSLATIONS['Report name'][locale]).first(), `${locale}_ADMIN_REPORT_NAME`).toBeVisible()
      await expect(
        page.getByText(
          LABEL_TRANSLATIONS[
            'The email and the instant-message summary are written in this language. It is taken from the interface language when the report is created and can be changed later'
          ][locale],
        ),
        `${locale}_ADMIN_REPORT_LANGUAGE_DESC`,
      ).toBeVisible()
    })
  }

  // 前台与后台共用同一个语言选择：工作台的语言切换器两个 cookie 写成同一个值，后台跟着变；
  // 在后台里切换时 Payload 只写 payload-lng，工作台也以它为准
  test('前台与后台的语言联动', async ({ page }) => {
    await login({ page, serverURL, user: credentials })
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('html'), 'LINK_DEFAULT').toHaveAttribute('lang', LOCALE_META.zh.htmlLang)

    // 自绘的语言切换器（第 195 节起不再是原生 select）：选中后两个 cookie 与刷新由组件自己做
    await chooseLanguage(page, 'fr')
    await expect(page.locator('html'), 'LINK_WORKBENCH').toHaveAttribute('lang', 'fr')
    await expect(page.locator('main h1').first(), 'LINK_WORKBENCH_TITLE').toHaveText(dictionaries.fr['page.dashboard.title'])
    const cookies = await page.context().cookies(serverURL)
    expect(cookies.find((cookie) => cookie.name === 'autobom-locale')?.value, 'LINK_COOKIE_WORKBENCH').toBe('fr')
    expect(cookies.find((cookie) => cookie.name === 'payload-lng')?.value, 'LINK_COOKIE_ADMIN').toBe('fr')

    await page.goto(`${serverURL}/admin/collections/roles`)
    await expect(page.locator('h1').first(), 'LINK_ADMIN_FOLLOWS').toBeVisible({ timeout: 30_000 })
    await expect(page.locator('h1').first(), 'LINK_ADMIN_FOLLOWS').toHaveText(LABEL_TRANSLATIONS.Roles.fr)

    // 只改后台的 cookie（在后台里切换语言时 Payload 只写这一个）：工作台跟着变
    await page.context().addCookies([{ name: 'payload-lng', value: 'de', url: serverURL }])
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('html'), 'LINK_ADMIN_TO_WORKBENCH').toHaveAttribute('lang', 'de')
    await expect(page.locator('main h1').first(), 'LINK_ADMIN_TO_WORKBENCH_TITLE').toHaveText(dictionaries.de['page.dashboard.title'])
  })

  // 接口报错按请求的语言回；定时报表记下创建时界面的语言（邮件与即时通讯摘要用它写，见 deliveryAndReports.int.spec.ts）
  test('接口：报错跟随请求的语言，新建的定时报表记下界面的语言', async () => {
    const payload = await getPayload({ config })
    const scheduleIds: string[] = []
    try {
      const anonymous = await request.newContext({ baseURL: serverURL })
      try {
        const response = await anonymous.post('/api/reports/scheduled', {
          headers: { origin: serverURL, cookie: 'autobom-locale=fr; payload-lng=fr' },
          data: { name: 'x' },
        })
        expect(response.status(), 'API_ANON_STATUS').toBe(401)
        const body = (await response.json()) as { message: string }
        expect(body.message, 'API_ANON_MESSAGE').toBe(API_MESSAGES_FOUR['请先登录后创建定时报表。'].fr)
      } finally {
        await anonymous.dispose()
      }

      const signedIn = await request.newContext({ baseURL: serverURL })
      try {
        const signIn = await signedIn.post('/api/auth/login', { headers: sameOriginHeaders(serverURL), data: { identifier: credentials.email, password: credentials.password } })
        expect(signIn.ok(), 'API_LOGIN').toBe(true)
        // 手写 cookie 头会盖掉请求上下文自己带的会话 cookie：把登录拿到的 cookie 一起写上
        const session = (await signedIn.storageState()).cookies.map((cookie) => `${cookie.name}=${cookie.value}`)
        const response = await signedIn.post('/api/reports/scheduled', {
          headers: { ...sameOriginHeaders(serverURL), cookie: [...session, 'autobom-locale=de', 'payload-lng=de'].join('; ') },
          data: { name: `e2e-lang-${Date.now().toString(36)}`, recipients: [] },
        })
        expect(response.status(), 'API_CREATE_STATUS').toBe(201)
        const created = ((await response.json()) as { schedule: { id: string; locale?: string | null } }).schedule
        scheduleIds.push(String(created.id))
        expect(created.locale, 'API_CREATE_LOCALE').toBe('de')
      } finally {
        await signedIn.dispose()
      }
    } finally {
      // 只删这条用例自己建的记录，按 ID
      for (const id of scheduleIds) await payload.delete({ collection: 'scheduled-reports', id, overrideAccess: true }).catch(() => undefined)
    }
  })
})
