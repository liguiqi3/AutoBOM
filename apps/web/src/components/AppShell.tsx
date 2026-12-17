import Link from 'next/link'
import React from 'react'

import { version } from '../../package.json'
import { HeaderActions, type SessionUser } from './HeaderActions'
import { NavProgress } from './NavProgress'
import { ServerStatus } from './ServerStatus'
import { BrandMark } from './BrandMark'
import { Breadcrumb, SidebarNav } from './SidebarNav'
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
    <div className="work-shell">
      <aside className="sidebar">
        <Brand name={siteName} subtitle={tagline} />
        <SidebarNav user={user} />
        <div className="sidebar-footer" style={{ alignItems: 'center', display: 'flex', gap: 8, justifyContent: 'space-between' }}>
          {/* 版本号直接取自 package.json：由 semantic-release 统一维护，不再手工改界面 */}
          <span className="muted" style={{ alignItems: 'center', color: 'var(--sidebar-muted)', display: 'inline-flex', fontSize: 11, gap: 6 }} title={`v${version}`}>
            v{version}
            <ServerStatus />
          </span>
          <ThemeToggle />
        </div>
      </aside>
      <main className="work-main">
        <header className="work-header">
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
