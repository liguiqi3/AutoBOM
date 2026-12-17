'use client'

import { useSyncExternalStore } from 'react'

import { useT } from '@/i18n/I18nProvider'

type Theme = 'light' | 'dark'

const readTheme = (): Theme => {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') return 'dark'
  return 'light'
}

const subscribeTheme = (callback: () => void) => {
  window.addEventListener('storage', callback)
  window.addEventListener('autobom-theme-change', callback)
  window.queueMicrotask(callback)
  return () => {
    window.removeEventListener('storage', callback)
    window.removeEventListener('autobom-theme-change', callback)
  }
}

export const ThemeToggle = () => {
  const t = useT()
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => 'light')
  const nextTheme: Theme = theme === 'dark' ? 'light' : 'dark'

  return (
    <button
      aria-label={t(nextTheme === 'dark' ? 'theme.toDark' : 'theme.toLight')}
      aria-pressed={theme === 'dark'}
      className="theme-toggle"
      onClick={() => {
        document.documentElement.dataset.theme = nextTheme
        window.localStorage.setItem('autobom-theme', nextTheme)
        window.dispatchEvent(new Event('autobom-theme-change'))
      }}
      suppressHydrationWarning
      type="button"
    >
      <span aria-hidden="true" className="theme-toggle-icon" />
      <span className="theme-toggle-label">{t(theme === 'dark' ? 'theme.dark' : 'theme.light')}</span>
    </button>
  )
}
