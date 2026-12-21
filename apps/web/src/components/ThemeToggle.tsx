'use client'

import { useSyncExternalStore } from 'react'

import { AppIcon } from '@/components/AppIcon'
import { useT } from '@/i18n/I18nProvider'
import { readThemePreference, resolveTheme, setThemePreference, subscribeSystemDark, subscribeTheme, systemPrefersDark, type ThemePreference } from '@/lib/theme'

// 主题的图标切换：一个按钮，点一下在深色与浅色之间翻转。浅色下显示太阳、深色下显示月亮（与文档站页头的图标同一个口径）。
// 没有手动选过（以及存储里是旧的 auto）时照旧跟随系统，图标角上一个小圆点表示「跟随系统中」；按住 Shift 点击
// （键盘上 Shift + 回车 / 空格）回到跟随系统。读写都走 lib/theme.ts：存储键 autobom-theme、data-theme、
// 跨标签页同步、跟随系统的实时切换、给后台的 payload-theme Cookie 都不变。
// 导出名与用法不变（<ThemeToggle />）：官网页头、登录页与工作台侧栏底栏都引用它。
// v2.30.0 及之前是一个带文字的按钮加「浅色 / 自动 / 深色」三项菜单（清单第 195 节，需求 R6），按维护人 2026-12-21
// 的要求改成图标切换（第 202 节）。

export const ThemeToggle = () => {
  const t = useT()
  // 服务端快照恒为 auto / false（服务端不读存储，也不知道系统的深浅）：水合这一次的渲染与服务端一致，不会产生水合不一致；
  // 水合完成后客户端快照接管，再按真实的系统深浅重画图标与按下态。图标直接读 systemPrefersDark() 的话，系统深色的访客
  // 每一页都会水合失败（服务端按浅色渲染），整棵树在客户端重新渲染，登录页上首屏的主题脚本因此不生效
  const preference = useSyncExternalStore(subscribeTheme, readThemePreference, () => 'auto' as ThemePreference)
  const systemDark = useSyncExternalStore(subscribeSystemDark, systemPrefersDark, () => false)
  const dark = resolveTheme(preference, systemDark) === 'dark'
  const followingSystem = preference === 'auto'

  // 按钮上的说明（悬停时显示）：当前是深是浅、点下去切到哪；跟随系统时写明，手动选过时再提一句怎么回到跟随系统
  const current = t(dark ? 'theme.dark' : 'theme.light')
  const action = t(dark ? 'theme.toLight' : 'theme.toDark')
  const title = followingSystem
    ? t('theme.titleFollowing').replace('{mode}', current).replace('{action}', action)
    : t('theme.titleManual').replace('{mode}', current).replace('{action}', action).replace('{hint}', t('theme.autoHint'))

  const toggle = (reset: boolean) => {
    if (reset) setThemePreference('auto')
    else setThemePreference(dark ? 'light' : 'dark')
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    // 键盘上按住 Shift 回车 / 空格：回到跟随系统。自己接住，不让按钮再按普通点击翻转一次
    if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      toggle(true)
    }
  }

  return (
    <div className="theme-toggle-wrap">
      <button
        aria-label={t('theme.toggleLabel')}
        aria-pressed={dark}
        className="theme-toggle"
        data-theme-preference={preference}
        onClick={(event) => toggle(event.shiftKey)}
        onKeyDown={onKeyDown}
        title={title}
        type="button"
      >
        <AppIcon data-icon={dark ? 'moon' : 'sun'} height={16} name={dark ? 'moon' : 'sun'} width={16} />
        {followingSystem && <span aria-hidden="true" className="theme-toggle-auto" />}
      </button>
    </div>
  )
}
