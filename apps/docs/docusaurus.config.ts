import type * as Preset from '@docusaurus/preset-classic'
import type { Config } from '@docusaurus/types'
import { themes as prismThemes } from 'prism-react-renderer'

// 站点有两种部署方式，靠环境变量切换：
//   pnpm build（默认）：输出到 apps/web/public/docs，挂在应用自己的 /docs/ 下，与主站同源
//   pnpm build:site：   设置 DOCS_BASE_URL / DOCS_URL，输出到 build/，可独立部署到 GitHub Pages 等。
//                      DOCS_ORG / DOCS_PROJECT / DOCS_REPO_URL 说明仓库归属，fork 部署时改成自己的
// 文档里指向应用页面（如 /dashboard）的链接统一经 AppLink 组件处理：同源时是相对路径，
// 独立部署时用 DOCS_APP_URL 指向应用地址
const baseUrl = `${(process.env.DOCS_BASE_URL || '/docs/').replace(/\/?$/, '')}/`
const siteUrl = (process.env.DOCS_URL || 'https://autobom.example.com').replace(/\/?$/, '')
// 仓库归属与「编辑此页」的地址随托管平台变化（主仓库、fork、内网 GitLab），由环境变量给出
const organizationName = process.env.DOCS_ORG || 'liguiqi3'
const projectName = process.env.DOCS_PROJECT || 'AutoBOM'
const repoUrl = process.env.DOCS_REPO_URL || `https://github.com/${organizationName}/${projectName}`

const config: Config = {
  title: 'AutoBOM 文档',
  tagline: '可审计、可协作的 BOM 标准化与候选料匹配系统',
  favicon: 'img/favicon.svg',

  // GitHub Pages 的部署入口与 CI 地址：/edit/main/apps/docs 为「编辑此页」的目标
  url: siteUrl,
  baseUrl,

  // GitHub Pages 站点不在仓库根目录
  organizationName,
  projectName,

  // 链接、Markdown 链接、锚点只要有失效的就让构建失败：中文与英文两套页面都在这个约束之内
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',

  // 同源挂载时由 Next 把 /docs/<路径> 改写到 <路径>.html：链接不带尾斜杠才匹配得上
  trailingSlash: false,

  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    localeConfigs: {
      zh: { htmlLang: 'zh-CN', label: '简体中文' },
      en: { htmlLang: 'en-US', label: 'English' },
    },
  },

  customFields: {
    APP_URL: (process.env.DOCS_APP_URL || '').replace(/\/?$/, ''),
    REPO_URL: repoUrl,
  },

  presets: [
    [
      'classic',
      {
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
          editUrl: `${repoUrl}/edit/main/apps/docs/`,
          showLastUpdateAuthor: false,
          showLastUpdateTime: false,
          sidebarCollapsible: true,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    navbar: {
      title: 'AutoBOM 文档',
      logo: { alt: 'AutoBOM', src: 'img/logo.svg' },
      items: [
        { to: '/quickstart', label: '快速开始', position: 'left' },
        { to: '/user-guide/overview', label: '用户手册', position: 'left' },
        { to: '/dev/architecture', label: '开发者文档', position: 'left' },
        { to: '/api/overview', label: 'API 参考', position: 'left' },
        { to: '/contribute/github-flow', label: '参与贡献', position: 'left' },
        { to: '/deploy/docker-compose', label: '部署', position: 'left' },
        { href: repoUrl, label: 'GitHub', position: 'right' },
        { type: 'localeDropdown', position: 'right' },
        { type: 'search', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: '文档',
          items: [
            { label: '快速开始', to: '/quickstart' },
            { label: '用户手册', to: '/user-guide/overview' },
            { label: 'API 参考', to: '/api/overview' },
            { label: '部署', to: '/deploy/docker-compose' },
          ],
        },
        {
          title: '参与',
          items: [
            { label: '贡献指南', to: '/contribute/github-flow' },
            { label: '提交与发布', to: '/contribute/commits-releases' },
            { label: '安全问题', to: '/contribute/security' },
            { label: '问题反馈', href: `${repoUrl}/issues` },
          ],
        },
        {
          title: '更多',
          items: [
            { label: 'GitHub', href: repoUrl },
            { label: 'Apache-2.0 许可证', href: `${repoUrl}/blob/main/LICENSE` },
            { label: '更新日志', href: `${repoUrl}/blob/main/docs/releases/CHANGELOG.md` },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} AutoBOM 贡献者 · 基于 Apache-2.0 许可证发布`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'yaml', 'json', 'sql', 'ini', 'diff'],
    },
    mermaid: { theme: { light: 'neutral', dark: 'dark' } },
    tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 4 },
    docs: { sidebar: { hideable: true } },
    colorMode: { defaultMode: 'light', respectPrefersColorScheme: true },
  },

  markdown: {
    mermaid: true,
    hooks: { onBrokenMarkdownLinks: 'throw' },
  },
  themes: ['@docusaurus/theme-mermaid'],

  plugins: [
    [
      '@easyops-cn/docusaurus-search-local',
      {
        language: ['en', 'zh'],
        hashed: true,
        indexDocs: true,
        indexBlog: false,
        indexPages: false,
        highlightSearchTermsOnTargetPage: true,
        searchResultLimits: 12,
      },
    ],
  ],
}

export default config
