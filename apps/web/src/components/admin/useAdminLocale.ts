'use client'

import { useMemo } from 'react'
import { useTranslation } from '@payloadcms/ui'

import type { Locale } from '@/i18n/config'
import { localeOf, translatorFor, type Translator } from '@/i18n/language'

// Payload 后台里没有应用自己的 I18nProvider。后台语言取自 Payload 的翻译上下文
// （Cookie payload-lng → 浏览器语言 → 中文），文案仍从应用词典里取，后台与工作台的叫法保持一致。
// 后台自己也是六种语言（与工作台相同）；不是六种之一的语言代码按中文。
// language 与 locale 是同一个值：locale 给取词与格式化用，language 留给按它判断的旧写法。
// t 与服务端的取词函数同一个签名：第二个参数填词典里的 {name} 占位
export const useAdminLocale = (): { locale: Locale; language: Locale; t: Translator } => {
  const { i18n } = useTranslation()
  const language = localeOf(i18n?.language)
  const locale: Locale = language
  const t = useMemo<Translator>(() => translatorFor(language), [language])
  return { locale, language, t }
}
