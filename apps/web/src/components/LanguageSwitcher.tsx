'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { LOCALE_COOKIE, LOCALE_META, LOCALES, PAYLOAD_ADMIN_LOCALE_COOKIE, type Locale } from '@/i18n/config'
import { useLocale } from '@/i18n/I18nProvider'

// 右上角语言切换：写 cookie 后整体刷新（服务端组件按新 locale 重渲染）。
// locales 限定列出的语言（官网见 SITE_LOCALES），不传就是全部六种
export const LanguageSwitcher = ({ locales = LOCALES }: { locales?: readonly Locale[] }) => {
  const router = useRouter()
  const active = useLocale()
  const [busy, setBusy] = useState(false)

  // 当前界面语言不在清单里时（比如以后官网收窄了语言、而工作台选了别的语言），下拉显示英文：词典在没有译文的语言下回退英文
  const shown = locales.includes(active) ? active : locales.includes('en') ? 'en' : locales[0]

  const change = (locale: Locale) => {
    if (locale === active || busy) return
    setBusy(true)
    const cookie = `Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`
    document.cookie = `${LOCALE_COOKIE}=${locale}; ${cookie}`
    // Payload 后台看的是另一个 cookie（<前缀>-lng，前缀默认 payload）。后台与工作台是同样的六种语言：两个 cookie 写成同一个值，
    // 前台与后台始终保持一致（在后台里切换语言时 Payload 写后者，工作台取词也以它为准，见 i18n/server.ts）
    document.cookie = `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}; ${cookie}`
    router.refresh()
    setTimeout(() => setBusy(false), 800)
  }

  return (
    <label className="lang-switch" title="Language / 语言">
      <span aria-hidden="true">🌐</span>
      <select
        aria-label="界面语言 / Interface language"
        onChange={(event) => change(event.target.value as Locale)}
        value={shown}
      >
        {locales.map((locale) => (
          <option key={locale} value={locale}>
            {LOCALE_META[locale].label}
          </option>
        ))}
      </select>
    </label>
  )
}
