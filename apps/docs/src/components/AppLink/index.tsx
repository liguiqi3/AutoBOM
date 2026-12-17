import useDocusaurusContext from '@docusaurus/useDocusaurusContext'
import type { ReactNode } from 'react'

// 文档里指向应用页面（/dashboard、/bom-import 等）的链接。
// 文档与主站同源（挂在 /docs/ 下）时是相对路径；文档独立部署时，前缀取构建时的 DOCS_APP_URL。
// 用普通 a 标签而不是 Link：目标在文档站之外，不走它的路由，也不该被死链检查当成内部链接
export function AppLink({ to, children }: { to: string; children: ReactNode }) {
  const { siteConfig } = useDocusaurusContext()
  const appUrl = String(siteConfig.customFields?.APP_URL || '')
  return <a href={`${appUrl}${to}`}>{children}</a>
}

// 文档里按具名导入使用（import { AppLink }）；主题的 MDXComponents 按默认导入使用
export default AppLink
