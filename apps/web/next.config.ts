import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import { MOVED_ADMIN_PATHS } from './src/lib/adminRoutes'
import { MOVED_SITE_PATHS } from './src/lib/site'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  // 禁用开发态右下角 N 角标：以侧边栏版本号旁的健康状态圆点替代（见 ServerStatus 组件）
  devIndicators: false,
  transpilePackages: ['@autobom/core', '@autobom/importers'],
  images: {
    localPatterns: [
      {
        pathname: '/images/**',
      },
      {
        pathname: '/api/media/file/**',
      },
    ],
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  // 手写的后台页面已经全部迁进 Payload 后台（平台蓝图阶段 2）：旧地址永久重定向（308）到后台里对应的集合页，
  // 书签、文档与外链照旧能到。对应关系只有一份（src/lib/adminRoutes.ts），工作台里跳进后台的链接也从那里取。
  // 任务详情页挪到了 /import-jobs/{id}（工作台页面，普通用户跟进自己的任务）：/admin/ 下只剩 Payload 后台，
  // 它的统一入口（没登录转去工作台登录页）在 src/proxy.ts 里，不必再排除工作台页面。
  // 重定向先于路由匹配，所以这些地址不会落进 Payload 的 /admin/[[...segments]] 通配页面。
  // 原地址上的查询参数会原样带过去；列表页原先的 status、page、customer 这些后台不认识，会被忽略。
  // 官网同理：特色说明并进「产品」页之后，旧的 /features 地址永久重定向到 /product（src/lib/site.ts），
  // 页面上的锚点（#workflow 等）由浏览器在重定向之后原样保留
  // 生产级 HTTP 安全响应头：防 MIME 嗅探、点击劫持、来源泄漏与多余浏览器权限
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // 可嵌入的焊接查看器页（清单第 194 节）：这一页要被别的系统跨源 iframe（路由处理函数里也带同样的头，
      // 这里写成路径级规则是让头有一个出处、不依赖响应合并的先后）。noindex 与不发 referrer；
      // frame-ancestors * 对支持 CSP 的浏览器压过上面的 X-Frame-Options: SAMEORIGIN（CSP 2 起两者同时在按它判），
      // 真要收窄来源时把 * 换成具体来源清单。X-Frame-Options 本身撤不掉（headers 只能覆盖不能删除）
      {
        source: '/embed/solder/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex' },
          { key: 'Content-Security-Policy', value: 'frame-ancestors *' },
        ],
      },
    ]
  },
  async redirects() {
    return [...MOVED_ADMIN_PATHS, ...MOVED_SITE_PATHS].map(([source, destination]) => ({ source, destination, permanent: true }))
  },
  // 文档站（apps/docs，Docusaurus）构建到 public/docs 后挂在本应用的 /docs 下。
  // 站点按不带尾斜杠输出，每个页面的文件是 <路径>.html；Next 不会自动补这个后缀，这里做改写。
  // 真实文件（图片、脚本）仍按文件走；放在 afterFiles 里，先查文件再做改写
  async rewrites() {
    return {
      afterFiles: [
        { destination: '/docs/index.html', source: '/docs' },
        { destination: '/docs/index.html', source: '/docs/' },
        { destination: '/docs/en/index.html', source: '/docs/en' },
        { destination: '/docs/en/index.html', source: '/docs/en/' },
        { destination: '/docs/:path*.html', source: '/docs/:path*' },
      ],
    }
  },
  turbopack: {
    root: path.resolve(dirname, '../..'),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
