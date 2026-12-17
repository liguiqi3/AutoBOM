import type { ReactNode } from 'react'

import { SiteFooter } from '@/components/SiteFooter'
import { SiteHeader } from '@/components/SiteHeader'
import type { SitePath } from '@/lib/site'

// 官网每个页面的外壳：顶栏、正文、页脚。顶栏里当前页面的导航项高亮（active 传页面自己的路径）
export const SiteShell = ({ active, children }: { active?: SitePath | '/'; children: ReactNode }) => (
  <div className="site-shell">
    <SiteHeader active={active} />
    <main className="site-main">{children}</main>
    <SiteFooter />
  </div>
)
