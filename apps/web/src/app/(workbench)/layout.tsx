import React from 'react'

import { ThemeScript } from '@/components/ThemeScript'
import { WorkShell } from '@/components/AppShell'
import { I18nProvider } from '@/i18n/I18nProvider'
import { LOCALE_META } from '@/i18n/config'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { sessionUserOf } from '@/lib/auth/session'
import { loadSystemSettings } from '@/lib/settings'
import { countUnreadNotifications } from '@/modules/notify'
import { getPayloadClient } from '@/lib/payload'
import '../styles.css'

export default async function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  // 登录守卫：未登录或账号被禁用/锁定时跳转登录页
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  // 页头铃铛的未读数：一次带索引的计数，查不到时按 0 显示（铃铛随后自己轮询）；
  // 站点名称与维护公告来自系统设置（读不到时用默认值、不显示公告）
  const [notificationUnread, settings] = await Promise.all([
    countUnreadNotifications(await getPayloadClient(), { id: String(user.id) }).catch(() => 0),
    loadSystemSettings(),
  ])

  return (
    <html lang={LOCALE_META[locale].htmlLang} suppressHydrationWarning>
      <body>
        <ThemeScript />
        <I18nProvider locale={locale}>
          {/* 登录人传给页头与侧栏：只传可序列化的展示字段与权限点 */}
          <WorkShell maintenanceNotice={settings.maintenanceNotice} notificationUnread={notificationUnread} siteName={settings.siteName} tagline={t('brand.tagline')} user={sessionUserOf(user, locale, t)}>
            {children}
          </WorkShell>
        </I18nProvider>
      </body>
    </html>
  )
}
