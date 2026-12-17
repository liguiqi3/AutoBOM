import type { Metadata } from 'next'
import React from 'react'

import { ThemeScript } from '@/components/ThemeScript'
import { I18nProvider } from '@/i18n/I18nProvider'
import { LOCALE_META } from '@/i18n/config'
import { getLocale, getT } from '@/i18n/server'
import '../styles.css'
import '../site.css'

// 描述按访客当前的语言取词，所以用 generateMetadata（官网的页面本来就按语言 cookie 动态渲染）；
// html lang 在渲染期按当前语言设置
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return {
    title: {
      default: 'AutoBOM',
      template: '%s · AutoBOM',
    },
    description: t('site.meta.description'),
  }
}

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale()
  return (
    <html lang={LOCALE_META[locale].htmlLang} suppressHydrationWarning>
      <body>
        <ThemeScript />
        <I18nProvider locale={locale}>{children}</I18nProvider>
      </body>
    </html>
  )
}
