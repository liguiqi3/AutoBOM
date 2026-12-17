'use client'

import React from 'react'

import { I18nProvider } from '@/i18n/I18nProvider'

import { useAdminLocale } from './useAdminLocale'

// 把后台语言交给应用自己的 I18nProvider：工作台里靠 useT / useLocale 取词的客户端组件
// （正则预览等）放进 Payload 后台后原样可用，不必为后台再写一份
export const AppLocaleProvider = ({ children }: { children: React.ReactNode }) => {
  const { locale } = useAdminLocale()
  return <I18nProvider locale={locale}>{children}</I18nProvider>
}
