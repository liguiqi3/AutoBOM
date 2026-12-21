import Link from 'next/link'

import { Brand } from '@/components/AppShell'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { SiteHeaderFit } from '@/components/SiteHeaderFit'
import { NotificationBell } from '@/components/NotificationBell'
import { ThemeToggle } from '@/components/ThemeToggle'
import { UserChip } from '@/components/UserChip'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { avatarUrlOf } from '@/lib/auth/session'
import { getPayloadClient } from '@/lib/payload'
import { selfRegistrationOpen } from '@/lib/settings'
import { SITE_LOCALES } from '@/i18n/config'
import { docsHref, REPO_URL, sitePages } from '@/lib/site'
import { getT } from '@/i18n/server'
import { countUnreadNotifications } from '@/modules/notify'

// 官网顶栏：首页与子页面共用，子页面取自 lib/site.ts 的登记表（部署方公开了试用账号时多一项「在线演示」），当前页面（active）的那一项高亮。
// 已登录时右上角是通知铃铛 + 头像 + 账号（与工作台页头同一组组件），头像点进去就是工作台；不再展示登录 / 注册。
// 右上角的控件（语言、主题、通知、账号）与工作台页头是同一组组件、同一套外观（工作台的设计变量），不再用官网正文的胶囊。
// 指向文档站的链接用普通 a 标签：文档是静态站点，不走应用路由
export const SiteHeader = async ({ active }: { active?: string }) => {
  const { locale, t } = await getT()
  const user = await getCurrentUser()
  const loggedIn = Boolean(user)
  // 已登录时页头铃铛的未读数：与工作台布局同一次带索引的计数，查不到时按 0 显示（铃铛随后自己轮询）
  const notificationUnread = user
    ? await countUnreadNotifications(await getPayloadClient(), { id: String(user.id) }).catch(() => 0)
    : 0
  // 自助注册在系统设置里关闭、或者邮件服务没配置（注册了也验证不了邮箱）时，顶栏不再给注册入口
  const selfRegistration = await selfRegistrationOpen()
  // 账号区：桌面的右上角与窄屏菜单里是同一组入口（窄屏下外面的按钮被样式表收起，靠菜单里的这一份）
  const account = loggedIn ? (
    <Link className="button primary" href="/dashboard">
      {t('site.nav.workbench')}
    </Link>
  ) : (
    <>
      <Link className={selfRegistration ? 'button' : 'button primary'} href="/login">
        {t('site.nav.login')}
      </Link>
      {selfRegistration && (
        <Link className="button primary" href="/register">
          {t('site.nav.register')}
        </Link>
      )}
    </>
  )
  const links = (
    <>
      {sitePages().map((page) => (
        <Link aria-current={active === page.href ? 'page' : undefined} href={page.href} key={page.href}>
          {t(page.labelKey)}
        </Link>
      ))}
      <a href={docsHref('', locale)}>{t('site.nav.docs')}</a>
      <a href={REPO_URL} rel="noopener noreferrer" target="_blank">
        GitHub
      </a>
    </>
  )

  return (
    <header className="site-header">
      <SiteHeaderFit />
      <div className="wrap site-header-inner">
        <Brand />
        <nav aria-label={t('site.nav.label')} className="site-nav">
          {links}
        </nav>
        <div className="site-actions">
          {/* 切换器在官网列哪些语言见 SITE_LOCALES */}
          <LanguageSwitcher locales={SITE_LOCALES} />
          <ThemeToggle />
          {/* 已登录时官网页头也有通知铃铛（与工作台同一个组件、同一个未读数口径）；未登录不显示 */}
          {loggedIn && <NotificationBell initialUnread={notificationUnread} />}
          {loggedIn && user ? (
            <UserChip
              avatarUrl={avatarUrlOf(user)}
              displayName={user.displayName}
              email={user.email || String(user.id)}
              href="/dashboard"
              title={t('site.nav.workbench')}
            />
          ) : (
            account
          )}
          {/* 窄屏导航：details / summary 实现，不依赖客户端脚本。顶栏放不下的主题切换与账号入口都收在这里 */}
          <details className="site-menu">
            <summary aria-label={t('site.nav.menu')}>☰</summary>
            <nav>
              {links}
              <div className="site-menu-tools">
                <ThemeToggle />
                {!loggedIn && account}
                {loggedIn && (
                  <Link href="/dashboard">{t('site.nav.workbench')}</Link>
                )}
              </div>
            </nav>
          </details>
        </div>
      </div>
    </header>
  )
}
