'use client'

import Link from 'next/link'

import { useLocale, useT } from '@/i18n/I18nProvider'
import { ADMIN_ROUTES } from '@/lib/adminRoutes'
import { can } from '@/lib/access/policy'
import type { SessionUser } from '@/lib/auth/session'
import { docsHref } from '@/lib/site'
import { LanguageSwitcher } from './LanguageSwitcher'
import { NotificationBell } from './NotificationBell'
import { UserMenu } from './UserMenu'

// 登录人信息见 lib/auth/session.ts：带权限点，侧栏与这里的入口据此决定显示哪些
export type { SessionUser }

// 顶栏动作区：语言切换 + 文档站/帮助/CMS 链接 + 通知铃铛 + 当前登录人与登出（按当前语言取词）。
// 铃铛的未读数由工作台布局在服务端先查好传进来（第一次打开页面不用等轮询），之后铃铛自己每分钟刷新
export const HeaderActions = ({ user, notificationUnread = 0 }: { user?: SessionUser; notificationUnread?: number }) => {
  const locale = useLocale()
  const t = useT()
  return (
    <div className="header-actions">
      <LanguageSwitcher />
      {/* 文档站是静态站点（挂在 /docs 下），不走应用路由，用普通 a 标签整页跳转；中文界面进中文站，其余语言进英文站 */}
      <a className="header-link-docs" href={docsHref('', locale)}>
        {t('header.docs')}
      </a>
      <Link className="header-link-help" href="/help">
        {t('header.help')}
      </Link>
      {/* 后台入口只对有「进入后台」权限的账号显示 */}
      {can(user, 'admin.access') && (
        <Link className="header-link-cms" href={ADMIN_ROUTES.panel}>
          {t('header.cms')}
        </Link>
      )}
      {user && <NotificationBell initialUnread={notificationUnread} />}
      {/* 头像、显示名、用户 ID 都在 SessionUser 上（服务端算好再传，见 lib/auth/session.ts） */}
      {user && <UserMenu user={user} />}
    </div>
  )
}
