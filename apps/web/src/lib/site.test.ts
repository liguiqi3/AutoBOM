import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { LOCALES } from '@/i18n/config'
import { coCreateCards } from '@/lib/content/coCreate'
import { supportChannels } from '@/lib/content/deploy'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { DOCS_HREF, docsHref, docsHrefFor } from '@/lib/site'

// 文档站（apps/docs）的页面源文件：中文在 apps/docs/docs，英文在 apps/docs/i18n/en/docusaurus-plugin-content-docs/current。
// 应用里指向文档站的地址不带 .html（next.config.ts 把 /docs/<路径> 改写成 <路径>.html），所以按源文件核对
const docsRoot = path.resolve(process.cwd(), '../docs')
const docsSourceRoots: Record<'zh' | 'en', string> = {
  zh: path.join(docsRoot, 'docs'),
  en: path.join(docsRoot, 'i18n/en/docusaurus-plugin-content-docs/current'),
}

// 地址对应的页面源文件在不在：首页（intro.md）或同名的 .md / .mdx
const pageExists = (href: string, locale: 'zh' | 'en'): boolean => {
  const english = href.startsWith('/docs/en/')
  const page = href.replace(/^\/docs\/(en\/)?/, '')
  if (english !== (locale === 'en')) return true
  if (page === '') return existsSync(path.join(docsSourceRoots[locale], 'intro.md'))
  return ['md', 'mdx'].some((extension) => existsSync(path.join(docsSourceRoots[locale], `${page}.${extension}`)))
}

describe('指向文档站的地址', () => {
  it('中文界面进中文站，其余语言进英文站的同一页', () => {
    expect(DOCS_HREF).toBe('/docs/')
    expect(docsHref()).toBe('/docs/')
    expect(docsHref('quickstart')).toBe('/docs/quickstart')
    expect(docsHref('quickstart', 'en')).toBe('/docs/en/quickstart')
    for (const locale of LOCALES.filter((item) => item !== 'zh')) {
      expect(docsHref('api/open-api', locale)).toBe('/docs/en/api/open-api')
      // 内容登记表里的地址：文档站的换成英文站，站内的与站外的原样返回
      expect(docsHrefFor('/docs/api/open-api', locale)).toBe('/docs/en/api/open-api')
      expect(docsHrefFor('/docs/', locale)).toBe('/docs/en/')
    }
    expect(docsHrefFor('/docs/user-guide/overview', 'zh')).toBe('/docs/user-guide/overview')
    expect(docsHrefFor('/deploy#roadmap', 'ko')).toBe('/deploy#roadmap')
    expect(docsHrefFor('https://example.com/docs/x', 'fr')).toBe('https://example.com/docs/x')
  })

  // 文档站的分类目录没有首页（写成 /docs/user-guide/ 会 404）：每个入口都指向一个真实存在的页面。
  // 这里对着文档的源文件逐个核对，中文与英文各核对一遍；文档站新增、删除或改名页面而忘了改这里时会报出来
  it.each([
    ['中文', 'zh'],
    ['英文', 'en'],
  ] as const)('%s文档里有每个入口对应的页面', (_name, locale) => {
    const hrefs = [
      ...Object.values(DOCS_LINKS),
      ...coCreateCards.filter((card) => card.target === 'docs').map((card) => card.href),
      ...supportChannels.map((channel) => channel.href),
    ].filter((href) => href === DOCS_HREF || href.startsWith(DOCS_HREF))
    expect(hrefs.length).toBeGreaterThan(8)
    for (const href of hrefs) {
      if (href !== DOCS_HREF) expect(href.endsWith('/'), `${href} 以斜杠结尾（目录没有首页）`).toBe(false)
      expect(pageExists(docsHrefFor(href, locale), locale), `${locale} 文档里没有 ${href} 对应的页面`).toBe(true)
    }
  })

  it('页脚、共建卡片与支持渠道里指向文档站的入口走同一份登记表', () => {
    expect(coCreateCards.find((card) => card.id === 'integrate')?.href).toBe('/docs/api/open-api')
    expect(supportChannels.find((channel) => channel.id === 'docs')?.href).toBe(DOCS_LINKS.home)
    expect(supportChannels.find((channel) => channel.id === 'contribute')?.href).toBe(DOCS_LINKS.contribute)
  })
})
