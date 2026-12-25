// 公共页面（官网、登录页）共用的外部链接与站点结构。
// 仓库地址可用 REPO_URL 覆盖（迁移到组织账号或镜像时不用改代码）。它只在服务端使用，所以变量名不带 NEXT_PUBLIC_ 前缀：
// 带前缀的变量会在构建期被内联进产物，镜像运行时再设置就不生效了。文档站构建后挂在应用的 /docs/ 下
// 用相对路径引：next.config.ts 也引这一个文件（旧地址重定向），那条加载路径上不认 @/ 别名
import type { Locale } from '@/i18n/config'

import { publicDemoAccount } from './demo/account'

export const REPO_URL = process.env.REPO_URL || 'https://github.com/liguiqi3/AutoBOM'

export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`

export const DOCS_HREF = '/docs/'
const DOCS_EN_HREF = '/docs/en/'

// 文档站的地址按界面语言选文字：文档站只有中文（/docs/）与英文（/docs/en/）两种，中文界面进中文站，其余语言进英文站。
// path 是站内路径（不带 /docs/，不带 .html）
export const docsHref = (path = '', locale: Locale = 'zh') => `${locale === 'zh' ? DOCS_HREF : DOCS_EN_HREF}${path}`

// 内容登记表里的地址是按中文站写的：非中文界面换成英文站的同一页；不是文档站的地址原样返回
export const docsHrefFor = (href: string, locale: Locale): string =>
  locale === 'zh' || !href.startsWith(DOCS_HREF) ? href : `${DOCS_EN_HREF}${href.slice(DOCS_HREF.length)}`

// 官网的子页面：顶栏、页脚与页面标题都从这里取，新增一个页面只改这一处。
// 文案键在词典的 site.nav.* 下（六种语言都有）
export const SITE_PAGES = [
  { href: '/product', labelKey: 'site.nav.product' },
  { href: '/solutions', labelKey: 'site.nav.solutions' },
  { href: '/deploy', labelKey: 'site.nav.deploy' },
  { href: '/devplan', labelKey: 'site.nav.devplan' },
] as const

// 在线演示页：部署方公开了试用账号（AUTOBOM_DEMO_PUBLIC=true，见 lib/demo/account.ts）才出现在顶栏与页脚
export const DEMO_PAGE = { href: '/demo', labelKey: 'site.nav.demo' } as const

export const sitePages = () => [...SITE_PAGES, ...(publicDemoAccount() ? [DEMO_PAGE] : [])]

export type SitePath = (typeof SITE_PAGES)[number]['href'] | typeof DEMO_PAGE.href

// 能力详情页的地址（旧地址 /features/<slug> 永久重定向到这里，见 MOVED_SITE_PATHS）
export const productHref = (slug: string) => `/product/${slug}`

// 官网的旧地址 → 新地址（308）。特色说明并进「产品」页之后，书签、文档与外链照旧能到；
// 页面上的锚点（#workflow 等）由浏览器在重定向之后原样保留
export const MOVED_SITE_PATHS: ReadonlyArray<readonly [source: string, destination: string]> = [
  ['/features', '/product'],
  ['/features/:slug', '/product/:slug'],
]
