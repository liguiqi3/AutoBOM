import { readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { dictionaries } from '@/i18n/dictionaries'

import {
  applyTheme,
  normalizeThemePreference,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  subscribeSystemDark,
  subscribeTheme,
  syncTheme,
  systemPrefersDark,
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
} from './theme'

// 主题的取值（浅色 / 深色 / 跟随系统；存储与 Cookie 的口径定在清单第 195 节、需求 R6，v2.30.1 起入口是一个图标按钮）：
//   - 共享模块 lib/theme.ts 的纯函数单测（解析真值表、旧值兼容、跨标签页与 auto 的实时切换）；
//   - 读源码的守护：六个语言段的键、ThemeScript 内联脚本里的 auto 与系统深浅监听、
//     ThemeToggle 的二态按钮写法（aria-pressed、Shift + 点击回到跟随系统）、Payload 后台 Cookie 的口径。
// 查不到的写法（只能靠浏览器看）：图标与角上小圆点的实际显示、点一下之后的存储与 Cookie、跨标签页的按钮重画——由
// tests/e2e/theme.e2e.spec.ts 覆盖（写了但要在起好应用的环境里跑）。

const SRC = path.resolve(import.meta.dirname, '..')

const readSource = (relative: string) => readFileSync(path.join(SRC, relative), 'utf8')

describe('主题取值的解析（纯函数）', () => {
  it('resolveTheme 的真值表：light / dark 原样返回，auto 按系统深浅', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('light', false)).toBe('light')
    expect(resolveTheme('dark', true)).toBe('dark')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('auto', true)).toBe('dark')
    expect(resolveTheme('auto', false)).toBe('light')
  })

  it('normalizeThemePreference：认不出的值（含 null / 非字符串）一律按 auto', () => {
    expect(normalizeThemePreference('light')).toBe('light')
    expect(normalizeThemePreference('dark')).toBe('dark')
    expect(normalizeThemePreference('auto')).toBe('auto')
    expect(normalizeThemePreference('blue')).toBe('auto')
    expect(normalizeThemePreference('')).toBe('auto')
    expect(normalizeThemePreference(null)).toBe('auto')
    expect(normalizeThemePreference(undefined)).toBe('auto')
    expect(normalizeThemePreference(42)).toBe('auto')
  })

  it('readThemePreference：旧版写入的 light / dark 照旧读出；没有存储值与认不出的值都是 auto（存储键不变）', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light')
    expect(readThemePreference()).toBe('light')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    expect(readThemePreference()).toBe('dark')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'auto')
    expect(readThemePreference()).toBe('auto')
    window.localStorage.setItem(THEME_STORAGE_KEY, '这是手工改坏的值')
    expect(readThemePreference()).toBe('auto')
    window.localStorage.removeItem(THEME_STORAGE_KEY)
    expect(readThemePreference()).toBe('auto')
  })
})

describe('主题的应用与订阅（jsdom）', () => {
  afterEach(() => {
    window.localStorage.removeItem(THEME_STORAGE_KEY)
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.themePreference
    vi.restoreAllMocks()
  })

  it('applyTheme 写 data-theme；给了原始取值时另写 data-theme-preference', () => {
    applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themePreference).toBeUndefined()
    applyTheme('light', 'auto')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.themePreference).toBe('auto')
  })

  it('syncTheme 按存储与系统偏好刷新 data-theme，并返回实际生效的偏好', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    expect(syncTheme()).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themePreference).toBe('dark')
    // jsdom 没有 matchMedia：systemPrefersDark 走守卫返回 false，auto 解析成 light
    window.localStorage.setItem(THEME_STORAGE_KEY, 'auto')
    expect(syncTheme()).toBe('auto')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.themePreference).toBe('auto')
  })

  it('systemPrefersDark：没有 matchMedia（旧环境）时返回 false 而不是抛错', () => {
    const original = window.matchMedia
    // 在实例上盖一个 undefined 再删掉，模拟「没有 matchMedia」的环境
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true })
    expect(systemPrefersDark()).toBe(false)
    Object.defineProperty(window, 'matchMedia', { value: original, configurable: true })
    expect(systemPrefersDark()).toBe(false)
  })

  // ThemeToggle 的图标与按下态经 useSyncExternalStore 读系统的深浅：服务端快照恒为 false，水合之后靠这个订阅跟着系统重画
  it('subscribeSystemDark：系统深浅变化时通知，退订后不再通知；没有 matchMedia 时只读不订阅、也不抛错', () => {
    let onChange: (() => void) | undefined
    const addEventListener = vi.fn((_type: string, handler: () => void) => {
      onChange = handler
    })
    const removeEventListener = vi.fn(() => {
      onChange = undefined
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener, removeEventListener }),
    })
    const listener = vi.fn()
    const unsubscribe = subscribeSystemDark(listener)
    expect(addEventListener).toHaveBeenCalledWith('change', listener)
    onChange?.()
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    expect(removeEventListener).toHaveBeenCalledWith('change', listener)
    onChange?.()
    expect(listener).toHaveBeenCalledTimes(1)

    // jsdom 本来没有 matchMedia：放回去，这时订阅与退订都不抛错
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true })
    expect(() => subscribeSystemDark(listener)()).not.toThrow()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('setThemePreference：写存储、解析 data-theme、派发 autobom-theme-change，并把 payload-theme 的 Cookie 同步给后台', () => {
    const changes: string[] = []
    window.addEventListener(THEME_CHANGE_EVENT, () => changes.push(THEME_CHANGE_EVENT))
    const cookies: string[] = []
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => cookies.join('; '),
      set: (value: string) => cookies.push(String(value)),
    })

    setThemePreference('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themePreference).toBe('dark')
    expect(changes).toHaveLength(1)
    expect(cookies.at(-1)).toContain('payload-theme=dark')
    expect(cookies.at(-1)).toContain('Path=/')
    expect(cookies.at(-1)).toContain('SameSite=Lax')
    expect(cookies.at(-1)).not.toContain('Max-Age=0')

    setThemePreference('auto')
    // jsdom 的系统深浅恒为浅：auto 解析成 light；Cookie 按 Payload 的做法删掉（Max-Age=0）
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('auto')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.themePreference).toBe('auto')
    expect(cookies.at(-1)).toContain('payload-theme=;')
    expect(cookies.at(-1)).toContain('Max-Age=0')
    expect(changes).toHaveLength(2)
  })

  it('subscribeTheme：系统深浅变化只在 auto 时实时切换；storage 事件把 data-theme 也同步过去；别的键不搭理', () => {
    // jsdom 没有 matchMedia：在 window 上盖一个返回伪造 MediaQueryList 的实现，手动触发 change
    // （处理函数装在对象属性里：闭包里的赋值不参与外层的类型收窄）
    const handlers: { change?: () => void } = {}
    const removeListener = vi.fn()
    const media = {
      matches: false,
      addEventListener: (type: string, handler: () => void) => {
        if (type === 'change') handlers.change = handler
      },
      removeEventListener: removeListener,
    }
    const original = window.matchMedia
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => media })

    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    applyTheme('dark', 'dark')
    const listener = vi.fn()
    const unsubscribe = subscribeTheme(listener)

    // 不是 auto：系统深浅变化不动 data-theme，也不打扰订阅方
    handlers.change?.()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(listener).not.toHaveBeenCalled()

    // 切到 auto 后系统转深：data-theme 实时变 dark，存储值仍是 auto
    window.localStorage.setItem(THEME_STORAGE_KEY, 'auto')
    media.matches = true
    handlers.change?.()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themePreference).toBe('auto')
    expect(listener).toHaveBeenCalledTimes(1)

    // 跨标签页：另一标签页写入 light，storage 事件把本页的 data-theme 也同步过去
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light')
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(listener).toHaveBeenCalledTimes(2)

    // 别的键的 storage 事件与本主题无关
    window.dispatchEvent(new StorageEvent('storage', { key: 'payload-theme' }))
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    // 退订要把系统深浅的监听也摘掉
    expect(removeListener).toHaveBeenCalledWith('change', expect.any(Function))
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: original })
  })
})

describe('主题的守护（读源码断言）', () => {
  it('六个语言段都有图标切换用到的 theme.* 键且非空；两条说明里的占位符六种语言一致', () => {
    // 说明里的占位符 → 取哪个键的文字
    const placeholders: Record<string, string[]> = {
      'theme.titleFollowing': ['{mode}', '{action}'],
      'theme.titleManual': ['{mode}', '{action}', '{hint}'],
    }
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      const entries = dictionary as unknown as Record<string, string>
      for (const key of [
        'theme.light',
        'theme.dark',
        'theme.toDark',
        'theme.toLight',
        'theme.toggleLabel',
        'theme.titleFollowing',
        'theme.titleManual',
        'theme.autoHint',
      ]) {
        expect(typeof entries[key], `${locale} 缺 ${key}`).toBe('string')
        expect(entries[key].length, `${locale} 的 ${key} 是空文案`).toBeGreaterThan(0)
      }
      for (const [key, names] of Object.entries(placeholders)) {
        for (const name of names) expect(entries[key], `${locale} 的 ${key} 要留着 ${name}`).toContain(name)
      }
      // 提示要写到那个修饰键：法文里叫 Maj，德文里叫 Umschalt，其余几种写 Shift
      expect(entries['theme.autoHint'], `${locale} 的回到跟随系统的提示要提到 Shift 键`).toMatch(/shift|maj\b|umschalt/i)
      // v2.30.1 起没有菜单了：菜单名与「自动」这一项的文字不再有人用，不留死文案
      expect(entries['theme.menuLabel'], `${locale} 还留着 theme.menuLabel`).toBeUndefined()
      expect(entries['theme.auto'], `${locale} 还留着 theme.auto`).toBeUndefined()
    }
  })

  it('ThemeScript 的内联脚本里有 auto 与对系统深浅变化的监听（首屏不闪白、auto 实时切换）', () => {
    const source = readSource('components/ThemeScript.tsx')
    expect(source, '内联脚本要认 auto 取值').toContain("'auto'")
    expect(source, '内联脚本要按 prefers-color-scheme 解析系统深浅').toContain(`matchMedia('(prefers-color-scheme: dark)')`)
    expect(source, '内联脚本要监听 matchMedia 的 change（auto 实时切换）').toContain("addEventListener('change'")
    expect(source, '存储键不变').toContain('autobom-theme')
    expect(source, '要写 data-theme-preference').toContain('themePreference')
  })

  it('ThemeToggle 是图标切换：一个二态按钮（aria-pressed）、当前档位写在 data-theme-preference 上、按住 Shift 点击回到跟随系统', () => {
    const source = readSource('components/ThemeToggle.tsx')
    for (const needle of [
      'aria-pressed={dark}',
      'aria-label=',
      'data-theme-preference={preference}',
      // 系统深浅也走 useSyncExternalStore（服务端快照 false）：直接读 systemPrefersDark() 会让系统深色的访客水合失败
      'useSyncExternalStore(subscribeSystemDark, systemPrefersDark, () => false)',
      // 普通点击在深浅之间翻转，按住 Shift 点击（键盘是 Shift + 回车 / 空格）回到 auto
      "toggle(event.shiftKey)",
      "setThemePreference('auto')",
      "setThemePreference(dark ? 'light' : 'dark')",
      '@/lib/theme',
      'readThemePreference',
      'setThemePreference',
      'subscribeTheme',
    ]) {
      expect(source, `ThemeToggle 里要有 ${needle}`).toContain(needle)
    }
    // v2.30.0 及之前的三选一菜单不再出现
    expect(source, '不再有 menuitemradio').not.toContain('menuitemradio')
    expect(source, '不再弹出菜单').not.toContain('aria-haspopup')
    // 渲染里不直接读系统的深浅：resolveTheme 的第二个参数只能是订阅来的那个值
    expect(source, 'resolveTheme 的第二个参数不能直接写 systemPrefersDark()').not.toMatch(/resolveTheme\([^)]*systemPrefersDark\(\)/)
  })

  it('lib/theme.ts 的口径：存储键与事件名不变、监听 storage 与 matchMedia、payload-theme Cookie 按 Payload 的格式写', () => {
    const source = readSource('lib/theme.ts')
    expect(source, "存储键仍是 'autobom-theme'").toContain(`'autobom-theme'`)
    expect(source, "事件名仍是 'autobom-theme-change'").toContain(`'autobom-theme-change'`)
    expect(source, '跨标签页要监听 storage 并重写 data-theme（syncTheme）').toContain("addEventListener('storage'")
    expect(source, 'auto 要监听系统深浅的变化').toContain("addEventListener?.('change'")
    expect(source, '前台切换要同步 payload-theme 的 Cookie').toContain('payload-theme=')
    expect(source, 'auto 时按 Payload 的做法删 Cookie（Max-Age=0）').toContain('Max-Age=0')
    expect(source, 'light / dark 时 Cookie 写一年（与 Payload 的 365 天一致）').toContain('60 * 60 * 24 * 365')
  })
})
