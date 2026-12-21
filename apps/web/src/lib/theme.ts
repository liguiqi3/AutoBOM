// 前台主题偏好（浅色 / 深色 / 跟随系统，清单第 195 节定口径、需求 R6，第 202 节把入口改成一个图标按钮）的集中读写：
// ThemeScript 的内联首屏脚本、ThemeToggle 与跨标签页同步都走这里定义的同一套口径。
// 纯工具模块：不引任何业务模块（内联脚本复制的是这里的口径，不是代码）。
//
// 取值口径：
//   存储键仍是 autobom-theme，取值 'light' | 'dark' | 'auto'；
//   没有存储值视为 'auto'（跟随系统——与旧版「没选过就按 prefers-color-scheme」的行为一致）；
//   旧版写入的 'light' / 'dark' 原样有效；认不出的值（手工改坏、旧数据遗留）一律按 'auto'。
//   <html> 的 data-theme 上写的永远是解析后的 'light' / 'dark'（样式与 color-scheme 只认这两个值）；
//   另写 data-theme-preference 保存原始取值，供样式或排查区分「深色是选的还是跟随系统来的」。
//
// Payload 后台不做强同步：后台主题由 @payloadcms/ui 的 ThemeProvider 自己管。读过它的源码
// （node_modules/@payloadcms/ui/dist/providers/Theme/index.js）核实的口径：
//   Cookie 键是 `${cookiePrefix || 'payload'}-theme`（本项目 payload.config.ts 未设 cookiePrefix，
//   即 payload-theme），只认 'light' / 'dark' 两个值，写的是 `expires=<+365 天>; path=/`；
//   「跟随系统」在它那里没有取值——setTheme('auto') 把 Cookie 过期删除、回退系统偏好。
//   所以前台选 light / dark 时把 Cookie 写成同一个值，选 auto 时删掉它；属性沿用工作台写
//   payload-lng 的写法（Path=/、Max-Age、SameSite=Lax）。后台里自己切换主题不受前台影响，
//   只在下次进后台时按这个 Cookie 起始——属于各管各的弱同步。

export type ThemePreference = 'light' | 'dark' | 'auto'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'autobom-theme'
// 切换时派发的自定义事件名（历史名字，组件与测试都认它）
export const THEME_CHANGE_EVENT = 'autobom-theme-change'

// 三个取值的列出顺序（浅色 / 自动 / 深色）：v2.30.0 及之前的菜单按它排，现在留给排查与文档
export const THEME_PREFERENCE_OPTIONS: readonly ThemePreference[] = ['light', 'auto', 'dark']

// 认不出的值按 auto：没有存储值（getItem 返回 null）也落在这里
export const normalizeThemePreference = (value: unknown): ThemePreference =>
  value === 'light' || value === 'dark' || value === 'auto' ? value : 'auto'

export const readThemePreference = (): ThemePreference => {
  if (typeof window === 'undefined') return 'auto'
  try {
    return normalizeThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    // 存储不可用（隐私模式、被禁用等）：按没选过处理
    return 'auto'
  }
}

export const systemPrefersDark = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

// 系统深浅的订阅（给 useSyncExternalStore 用，ThemeToggle 的图标与按下态跟着它重画）。环境里没有 matchMedia、
// 或是不支持 addEventListener 的旧实现时只读不订阅
export const subscribeSystemDark = (listener: () => void): (() => void) => {
  const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
  media?.addEventListener?.('change', listener)
  return () => media?.removeEventListener?.('change', listener)
}

// 三选一的解析：auto 以系统的深浅为准，light / dark 原样返回
export const resolveTheme = (preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme => {
  if (preference === 'light') return 'light'
  if (preference === 'dark') return 'dark'
  return systemPrefersDark ? 'dark' : 'light'
}

// 把解析后的主题写到 <html> 上（data-theme）；知道原始取值时一并写 data-theme-preference
export const applyTheme = (theme: ResolvedTheme, preference?: ThemePreference) => {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  if (preference) document.documentElement.dataset.themePreference = preference
}

// 前台切换时顺手同步 Payload 后台的 Cookie（读模块头注释里的核实结论）：
// light / dark 写成同一个值；auto 按 Payload 自己的做法把 Cookie 删掉（回退系统偏好）
const syncPayloadThemeCookie = (preference: ThemePreference) => {
  if (typeof document === 'undefined') return
  if (preference === 'auto') {
    document.cookie = 'payload-theme=; Path=/; Max-Age=0; SameSite=Lax'
    return
  }
  document.cookie = `payload-theme=${preference}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`
}

// 按当前存储与系统偏好把 <html> 刷新一遍；返回实际生效的偏好（订阅方在 storage、
// 系统深浅变化之后都走这里，保证跨标签页与 auto 的实时切换改的是 data-theme 而不只是组件文案）
export const syncTheme = (): ThemePreference => {
  const preference = readThemePreference()
  applyTheme(resolveTheme(preference, systemPrefersDark()), preference)
  return preference
}

export const setThemePreference = (preference: ThemePreference) => {
  const normalized = normalizeThemePreference(preference)
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, normalized)
  } catch {
    // 存储不可用：只切当前页
  }
  syncPayloadThemeCookie(normalized)
  applyTheme(resolveTheme(normalized, systemPrefersDark()), normalized)
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT))
}

export const subscribeTheme = (listener: () => void): (() => void) => {
  window.addEventListener(THEME_CHANGE_EVENT, listener)

  // 跨标签页：别的标签页改了存储，本页的 data-theme 也要跟着变（此前只刷新组件文案）
  const onStorage = (event: StorageEvent) => {
    if (event.key && event.key !== THEME_STORAGE_KEY) return
    syncTheme()
    listener()
  }
  window.addEventListener('storage', onStorage)

  // 「自动」跟随系统：系统深浅变化实时切换；不是 auto 时系统变化与主题无关，不打扰
  const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
  const onSystemChange = () => {
    if (readThemePreference() !== 'auto') return
    syncTheme()
    listener()
  }
  media?.addEventListener?.('change', onSystemChange)

  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, listener)
    window.removeEventListener('storage', onStorage)
    media?.removeEventListener?.('change', onSystemChange)
  }
}
