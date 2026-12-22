'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'

import { AppIcon } from '@/components/AppIcon'
import { LOCALE_COOKIE, LOCALE_META, LOCALES, PAYLOAD_ADMIN_LOCALE_COOKIE, type Locale } from '@/i18n/config'
import { useLocale, useT } from '@/i18n/I18nProvider'

import { listboxKeyAction } from './languageSwitcherKeys'

const COOKIE_TTL_SECONDS = 60 * 60 * 24 * 365
// 菜单离屏幕右边的最小距离
const VIEWPORT_MARGIN = 8

// 右上角语言切换（第 195 节起为自绘列表：触发按钮 + listbox，替代原生 <select>——原生控件套圆角时会露出
// 自带边框的台阶，弹出的选项列表也吃不到主题配色）。键位 → 动作的口径见 languageSwitcherKeys.ts。
// 选中后照旧写两个 cookie（autobom-locale 与后台的 payload-lng，同一个值）并 router.refresh()，
// 服务端组件按新语言重渲染。locales 限定列出的语言（官网见 SITE_LOCALES），不传就是全部六种；
// 每种语言写成它自己的名字（中文、English、日本語……），在哪种界面语言下都认得出来。
export const LanguageSwitcher = ({ locales = LOCALES }: { locales?: readonly Locale[] }) => {
  const router = useRouter()
  const t = useT()
  const active = useLocale()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  // 高亮（aria-activedescendant）的下标；打开时落在当前语言那一项
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  // useId 带冒号，选项的 id 只把它当普通字符用（getElementById / aria 都认）
  const listId = useId()

  // 当前界面语言不在清单里时（比如以后官网收窄了语言、而工作台选了别的语言），显示清单里的英文：词典在没有译文的语言下回退英文
  const shown = locales.includes(active) ? active : locales.includes('en') ? 'en' : locales[0]

  const openMenu = () => {
    setActiveIndex(Math.max(0, locales.indexOf(shown)))
    setOpen(true)
  }

  // 打开后把 DOM 焦点落到列表上（tabIndex=-1），当前那一项经 aria-activedescendant 交给读屏
  useEffect(() => {
    if (open) menuRef.current?.focus()
  }, [open])

  // 菜单的左缘贴着按钮的左缘（v2.30.1 起；此前是右缘对齐，菜单比按钮宽，向左伸出六七十像素，看着像偏到了一边）。
  // 按钮离屏幕右边太近、菜单伸出屏幕时整体左移，右边留出边距；窗口大小变了再量一次。
  // 窄屏（560px 及以下）样式表把菜单改成通栏贴在吸顶页头之下，不归这里管
  useEffect(() => {
    const menu = menuRef.current
    if (!open || !menu) return
    const place = () => {
      menu.style.left = ''
      if (window.innerWidth <= 560) return
      const root = rootRef.current
      if (!root) return
      const overflow = root.getBoundingClientRect().left + menu.offsetWidth + VIEWPORT_MARGIN - window.innerWidth
      if (overflow > 0) menu.style.left = `-${Math.ceil(overflow)}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])

  // 点到菜单外面收起；焦点留在点击的地方（与通知铃铛的面板同一套做法）
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  // 选中后收起、焦点回触发按钮；点当前语言只收起不刷新。busy 挡住刷新期间的重复选择
  const select = (locale: Locale) => {
    setOpen(false)
    triggerRef.current?.focus()
    if (locale === active || busy) return
    setBusy(true)
    const cookie = `Path=/; Max-Age=${COOKIE_TTL_SECONDS}; SameSite=Lax`
    document.cookie = `${LOCALE_COOKIE}=${locale}; ${cookie}`
    // Payload 后台看的是另一个 cookie（<前缀>-lng，前缀默认 payload）。后台与工作台是同样的六种语言：两个 cookie 写成同一个值，
    // 前台与后台始终保持一致（在后台里切换语言时 Payload 写后者，工作台取词也以它为准，见 i18n/server.ts）
    document.cookie = `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}; ${cookie}`
    router.refresh()
    setTimeout(() => setBusy(false), 800)
  }

  // 键位处理挂在根元素上：收起时事件来自触发按钮，展开时来自获得焦点的列表，同一段口径（见 languageSwitcherKeys.ts）
  const onKeyDown = (event: React.KeyboardEvent) => {
    const action = listboxKeyAction({ activeIndex, count: locales.length, key: event.key, open })
    switch (action.type) {
      case 'none':
        return
      case 'open':
        event.preventDefault()
        openMenu()
        return
      case 'move':
        event.preventDefault()
        setActiveIndex(action.to)
        return
      case 'select':
        event.preventDefault()
        select(locales[action.index])
        return
      case 'close':
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
        return
      case 'tabAway':
        // Tab 直接走焦点：只收起菜单，不拦默认行为
        setOpen(false)
        return
    }
  }

  return (
    <div className="lang-switch" ref={rootRef}>
      <button
        aria-controls={listId}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={t('lang.switcherLabel')}
        className="lang-switch-trigger"
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
        ref={triggerRef}
        title={t('lang.switcherLabel')}
        type="button"
      >
        <span aria-hidden="true" className="lang-switch-globe">
          <AppIcon height={14} name="globe" width={14} />
        </span>
        <span className="lang-switch-current">{LOCALE_META[shown].label}</span>
        <span aria-hidden="true" className="lang-switch-caret">
          <AppIcon height={12} name="chevron-down" width={12} />
        </span>
      </button>
      {open && (
        <ul
          aria-activedescendant={`${listId}-${locales[activeIndex]}`}
          aria-label={t('lang.switcherLabel')}
          className="lang-switch-menu"
          id={listId}
          onKeyDown={onKeyDown}
          ref={menuRef}
          role="listbox"
          tabIndex={-1}
        >
          {locales.map((locale, index) => (
            <li
              aria-selected={locale === shown}
              className={`lang-switch-option${index === activeIndex ? ' is-active' : ''}`}
              data-locale={locale}
              id={`${listId}-${locale}`}
              key={locale}
              onClick={() => select(locale)}
              onMouseEnter={() => setActiveIndex(index)}
              role="option"
            >
              {LOCALE_META[locale].label}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
