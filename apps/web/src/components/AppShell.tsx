import Link from 'next/link'
import React from 'react'

import { version } from '../../package.json'
import { HeaderActions, type SessionUser } from './HeaderActions'
import { LogoutButton } from './LogoutButton'
import { NavProgress } from './NavProgress'
import { ServerStatus } from './ServerStatus'
import { BrandMark } from './BrandMark'
import { Breadcrumb, SidebarNav } from './SidebarNav'
import { SidebarFrame, SidebarMenuButton, SidebarProvider, SidebarStateScript } from './ShellChrome'
import { ThemeToggle } from './ThemeToggle'

// 品牌区：标记（BrandMark 画的那一幅）+ 名称，可带一句定位（侧栏用；官网顶栏空间紧不带）。名称取系统设置的站点名称，工作台侧栏传入
export const Brand = ({ name = 'AutoBOM', subtitle }: { name?: string; subtitle?: string }) => (
  <Link className="brand" href="/">
    <BrandMark className="brand-mark" title={name} />
    <span className="brand-text">
      <span className="brand-name">{name}</span>
      {subtitle && <span className="brand-sub">{subtitle}</span>}
    </span>
  </Link>
)

export const WorkShell = ({
  children,
  tagline,
  user,
  notificationUnread,
  siteName,
  maintenanceNotice,
}: {
  children: React.ReactNode
  tagline?: string
  user?: SessionUser
  // 站点名称与维护公告来自系统设置（工作台布局在服务端查好）
  siteName?: string
  maintenanceNotice?: string
  // 页头铃铛的未读通知数（工作台布局在服务端查好）
  notificationUnread?: number
}) => (
  <>
    <NavProgress />
    <SidebarStateScript />
    {/* 侧栏的状态（宽屏收没收起、窄屏的抽屉开没开）由这一层管：侧栏与页头的菜单按钮都从它取 */}
    <SidebarProvider>
      <div className="work-shell">
        <SidebarFrame
          brand={<Brand name={siteName} subtitle={tagline} />}
          footer={
            <div className="sidebar-footer">
              {/* 版本号直接取自 package.json：由 semantic-release 统一维护，不再手工改界面 */}
              <span className="muted sidebar-version" title={`v${version}`}>
                <span className="sidebar-version-text">v{version}</span>
                <ServerStatus />
              </span>
              {/* 窄屏的页头不放登出（样式表决定显示哪一个） */}
              <LogoutButton className="button sidebar-logout" />
              {/* 主题按钮独占底栏的一行（样式表里给它整行的宽度），所以排在登出之后：版本号与登出在第一行，它在第二行 */}
              <ThemeToggle />
            </div>
          }
          nav={<SidebarNav user={user} />}
        />
        <main className="work-main">
          <header className="work-header">
            <SidebarMenuButton />
            <Breadcrumb siteName={siteName} />
            <HeaderActions notificationUnread={notificationUnread} user={user} />
          </header>
        {/* 系统设置里的维护公告：页头下方一条通栏提示，留空不显示 */}
        {maintenanceNotice && (
          <div className="maintenance-notice" data-testid="maintenance-notice" role="status">
            {maintenanceNotice}
          </div>
        )}
        <div className="content">{children}</div>
      </main>
      </div>
    </SidebarProvider>
  </>
)

export const PageTitle = ({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: React.ReactNode
}) => (
  <div className="page-title">
    <div>
      <h1>{title}</h1>
      {description && <p>{description}</p>}
    </div>
    {action}
  </div>
)
