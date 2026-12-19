'use client'

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

import { AppIcon } from '@/components/AppIcon'
import { useT } from '@/i18n/I18nProvider'
import {
  readThemePreference,
  setThemePreference,
  subscribeTheme,
  THEME_PREFERENCE_OPTIONS,
  type ThemePreference,
} from '@/lib/theme'

// 主题三选一（浅色 / 自动（跟随系统）/ 深色，清单第 195 节，需求 R6）：一个按钮 + 下出三项的
// 菜单，当前项前面一个勾。读写都走 lib/theme.ts（存储键 autobom-theme 不变，旧的 light / dark
// 照旧有效），跨标签页与 auto 跟随系统的实时切换由 subscribeTheme 负责。
// 导出名与用法不变（<ThemeToggle />）：官网页头、登录页与工作台侧栏底栏都引用它。

const OPTIONS = THEME_PREFERENCE_OPTIONS

const LABEL_KEYS: Record<ThemePreference, string> = {
  light: 'theme.light',
  auto: 'theme.auto',
  dark: 'theme.dark',
}

// 菜单与按钮的距离 / 面板离屏幕边的最小距离
const MENU_GAP = 6
const VIEWPORT_MARGIN = 8

export const ThemeToggle = () => {
  const t = useT()
  // 服务端快照恒为 auto（服务端不读存储）；水合完成后客户端快照接管，不会产生水合不一致
  const preference = useSyncExternalStore(subscribeTheme, readThemePreference, () => 'auto' as ThemePreference)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef(new Map<ThemePreference, HTMLButtonElement>())

  // 面板 portal 到 body 上、fixed 定位，坐标按按钮的位置现算：默认右缘对齐按钮右缘（页头与
  // 登录页里按钮都靠右），左右夹在屏幕里，底部放不下翻到按钮上方。不走通知面板那套
  // 「父级 relative + 面板 absolute」：工作台的主题按钮在侧栏底栏，侧栏是 overflow-y: auto 的
  // 滚动容器、底栏又贴着容器底边，往下弹会被裁掉；侧栏收起后整条只剩一列图标，也装不下面板的宽度
  const positionMenu = () => {
    const button = buttonRef.current
    const menu = menuRef.current
    if (!button || !menu) return
    const rect = button.getBoundingClientRect()
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    let left = Math.min(rect.right - width, window.innerWidth - width - VIEWPORT_MARGIN)
    left = Math.max(VIEWPORT_MARGIN, left)
    let top = rect.bottom + MENU_GAP
    if (top + height > window.innerHeight - VIEWPORT_MARGIN) top = rect.top - height - MENU_GAP
    top = Math.max(VIEWPORT_MARGIN, top)
    menu.style.left = `${Math.round(left)}px`
    menu.style.top = `${Math.round(top)}px`
  }

  useLayoutEffect(() => {
    if (!open) return
    positionMenu()
    // 打开时焦点落进菜单、放在当前项上（键盘用户可以直接上下移动、回车选中）
    itemRefs.current.get(preference)?.focus()
    const reposition = () => positionMenu()
    // scroll 用捕获：面板外的滚动发生在各个容器里，不冒泡到 window
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [open, preference])

  // 点外面、焦点（Tab）走到外面都收起
  useEffect(() => {
    if (!open) return
    const inside = (target: Node) => Boolean(rootRef.current?.contains(target) || menuRef.current?.contains(target))
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target as Node)) setOpen(false)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!inside(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open])

  const close = (refocus = false) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }

  const select = (option: ThemePreference) => {
    setThemePreference(option)
    close(true)
  }

  // 焦点此刻在哪一项上（没有落在菜单里时按当前选中的算）
  const focusedIndex = () => {
    const active = document.activeElement
    const index = OPTIONS.findIndex((option) => itemRefs.current.get(option) === active)
    return index >= 0 ? index : OPTIONS.indexOf(preference)
  }

  const focusOption = (index: number) => {
    itemRefs.current.get(OPTIONS[((index % OPTIONS.length) + OPTIONS.length) % OPTIONS.length])?.focus()
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const index = focusedIndex()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOption(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusOption(OPTIONS.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      // 不把 Esc 传给外层（比如窄屏侧栏抽屉的关闭），只收菜单
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab') {
      // 焦点自然走到下一个元素，菜单跟着收起
      setOpen(false)
    }
    // 回车 / 空格由 button 的原生行为触发 onClick，这里不用管
  }

  return (
    <div
      className="theme-toggle-wrap"
      onKeyDown={(event) => {
        // 焦点还在按钮上时按 Esc（菜单开着）：收起并保持焦点在按钮上，同样不传给外层
        if (open && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close(true)
        }
      }}
      ref={rootRef}
    >
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t('theme.menuLabel')}
        className="theme-toggle"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        ref={buttonRef}
        suppressHydrationWarning
        title={t('theme.menuLabel')}
        type="button"
      >
        <span aria-hidden="true" className="theme-toggle-icon" />
        <span className="theme-toggle-label">{t(LABEL_KEYS[preference])}</span>
      </button>

      {open &&
        createPortal(
          <div aria-label={t('theme.menuLabel')} className="theme-menu" onKeyDown={onMenuKeyDown} ref={menuRef} role="menu">
            {OPTIONS.map((option) => {
              const current = preference === option
              return (
                <button
                  aria-checked={current}
                  className={`theme-menu-item${current ? ' is-current' : ''}`}
                  key={option}
                  onClick={() => select(option)}
                  ref={(element) => {
                    if (element) itemRefs.current.set(option, element)
                    else itemRefs.current.delete(option)
                  }}
                  role="menuitemradio"
                  tabIndex={current ? 0 : -1}
                  type="button"
                >
                  <span aria-hidden="true" className="theme-menu-check">{current ? <AppIcon height={16} name="check" width={16} /> : null}</span>
                  <span>{t(LABEL_KEYS[option])}</span>
                </button>
              )
            })}
          </div>,
          document.body,
        )}
    </div>
  )
}
