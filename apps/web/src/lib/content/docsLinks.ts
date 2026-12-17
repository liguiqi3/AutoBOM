import { docsHref } from '@/lib/site'

// 页脚、顶栏以外几处指向文档站的固定入口（路径是 /docs/ 之后的，不带 .html）。
// 文档站的分类目录（user-guide、dev、api、deploy、contribute）没有首页：写成目录会 404，所以各指向该分类的第一页。
// 渲染时经 docsHrefFor 按界面语言换成英文站的同一页；每个路径在中、英文档里都要有页面，由 site.test.ts 守住
export const DOCS_LINKS = {
  home: docsHref(),
  quickstart: docsHref('quickstart'),
  userGuide: docsHref('user-guide/overview'),
  devGuide: docsHref('dev/architecture'),
  api: docsHref('api/overview'),
  openApi: docsHref('api/open-api'),
  deploy: docsHref('deploy/docker-compose'),
  deployProduction: docsHref('deploy/production'),
  contribute: docsHref('contribute/github-flow'),
} as const
