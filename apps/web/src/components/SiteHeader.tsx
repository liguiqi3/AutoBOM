import Link from 'next/link'

import { Brand } from '@/components/AppShell'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { ThemeToggle } from '@/components/ThemeToggle'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { selfRegistrationOpen } from '@/lib/settings'
import { SITE_LOCALES } from '@/i18n/config'
import { docsHref, REPO_URL, sitePages } from '@/lib/site'
import { getT } from '@/i18n/server'

// 官网顶栏：首页与子页面共用，子页面取自 lib/site.ts 的登记表（部署方公开了试用账号时多一项「在线演示」），当前页面（active）的那一项高亮。
// 已登录时提供工作台入口，不再展示登录 / 注册。
// 指向文档站的链接用普通 a 标签：文档是静态站点，不走应用路由
export const SiteHeader = async ({ active }: { active?: string }) => {
  const { locale, t } = await getT()
  const loggedIn = Boolean(await getCurrentUser())
  // 自助注册在系统设置里关闭、或者邮件服务没配置（注册了也验证不了邮箱）时，顶栏不再给注册入口
  const selfRegistration = await selfRegistrationOpen()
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
      <div className="wrap site-header-inner">
        <Brand />
        <nav aria-label={t('site.nav.label')} className="site-nav">
          {links}
        </nav>
        <div className="site-actions">
          {/* 切换器在官网列哪些语言见 SITE_LOCALES */}
          <LanguageSwitcher locales={SITE_LOCALES} />
          <ThemeToggle />
          {loggedIn ? (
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
          )}
          {/* 窄屏导航：details / summary 实现，不依赖客户端脚本。顶栏放不下的主题切换也收在这里 */}
          <details className="site-menu">
            <summary aria-label={t('site.nav.menu')}>☰</summary>
            <nav>
              {links}
              <div className="site-menu-tools">
                <ThemeToggle />
              </div>
            </nav>
          </details>
        </div>
      </div>
    </header>
  )
}
