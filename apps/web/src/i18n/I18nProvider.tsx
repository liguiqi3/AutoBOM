'use client'

import { createContext, useContext } from 'react'

import type { Locale } from './config'
import { translate } from './dictionaries'

// 客户端 i18n：locale 由服务端布局从 cookie 读取后经 Provider 注入
const I18nContext = createContext<Locale>('zh')

export const I18nProvider = ({
  locale,
  children,
}: {
  locale: Locale
  children: React.ReactNode
}) => <I18nContext.Provider value={locale}>{children}</I18nContext.Provider>

export const useLocale = (): Locale => useContext(I18nContext)

export const useT = (): ((key: string) => string) => {
  const locale = useContext(I18nContext)
  return (key: string) => translate(locale, key)
}
