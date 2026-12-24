import React from 'react'

import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { AuthFormGuard } from '@/components/auth/AuthFormGuard'
import { ThemeScript } from '@/components/ThemeScript'
import { ThemeToggle } from '@/components/ThemeToggle'
import { I18nProvider } from '@/i18n/I18nProvider'
import { LOCALE_META } from '@/i18n/config'
import { getLocale } from '@/i18n/server'
import '../styles.css'
import '../site.css'

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale()

  return (
    <html lang={LOCALE_META[locale].htmlLang} suppressHydrationWarning>
      <body>
        <ThemeScript />
        <AuthFormGuard />
        <I18nProvider locale={locale}>
          {/* 登录前也能切换界面语言与主题（右上角悬浮，不占文档流高度） */}
          <div className="auth-tools">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
          {children}
        </I18nProvider>
      </body>
    </html>
  )
}
