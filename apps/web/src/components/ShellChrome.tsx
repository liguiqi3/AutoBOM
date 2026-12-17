'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'

import { AppIcon } from '@/components/AppIcon'
import { useT } from '@/i18n/I18nProvider'

// 侧栏的两种形态（清单第 190 节）：
//   宽屏（1201 及以上）：左边的一列，可以收成只留图标的一条。选择记在本机（autobom-sidebar），首屏之前由内联脚本写到 <html data-sidebar> 上，不闪一下
//   窄屏（1200 及以下）：抽屉。页头的菜单按钮打开，换页、按 Esc、点遮罩都关上；关着时不参与键盘焦点
export const SIDEBAR_STATE_KEY = 'autobom-sidebar'
export const SIDEBAR_NARROW_QUERY = '(max-width: 1200px)'
export const SIDEBAR_MENU_BUTTON_ID = 'sidebar-menu-button'
const CHANGE_EVENT = 'autobom-sidebar-change'

type SidebarState = {
  // 窄屏：侧栏是抽屉
  narrow: boolean
  // 抽屉开着（只在窄屏有意义）
  open: boolean
  openMenu: () => void
  closeMenu: () => void
  // 宽屏：收成只留图标
  collapsed: boolean
  toggleCollapsed: () => void
}

const SidebarContext = createContext<SidebarState | null>(null)

export const useSidebar = (): SidebarState => {
  const state = useContext(SidebarContext)
  if (!state) throw new Error('useSidebar 要用在 SidebarProvider 里面')
  return state
}

const subscribeCollapsed = (callback: () => void) => {
  window.addEventListener(CHANGE_EVENT, callback)
  window.addEventListener('storage', callback)
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback)
    window.removeEventListener('storage', callback)
  }
}
const readCollapsed = () => document.documentElement.dataset.sidebar === 'collapsed'
const subscribeNarrow = (callback: () => void) => {
  const query = window.matchMedia(SIDEBAR_NARROW_QUERY)
  query.addEventListener('change', callback)
  return () => query.removeEventListener('change', callback)
}
const readNarrow = () => window.matchMedia(SIDEBAR_NARROW_QUERY).matches
const onServer = () => false

// 首屏之前按本机记下的选择给 <html> 打上标记：样式表按它排布，收起过的人打开页面时不会先展开再收起
export const SidebarStateScript = () => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(() => {
  try {
    var collapsed = window.localStorage.getItem('${SIDEBAR_STATE_KEY}') === 'collapsed';
    document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  } catch {
    document.documentElement.dataset.sidebar = 'expanded';
  }
})();
`,
    }}
  />
)

export const SidebarProvider = ({ children }: { children: ReactNode }) => {
  const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, onServer)
  const narrow = useSyncExternalStore(subscribeNarrow, readNarrow, onServer)
  const [open, setOpen] = useState(false)
  const pathname = usePathname()

  // 换页之后抽屉关上；窗口拖宽到不再是窄屏时，抽屉的状态归位
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    setOpen(false)
  }
  if (!narrow && open) setOpen(false)

  // 抽屉开着时：Esc 关上，页面不跟着滚
  useEffect(() => {
    if (!narrow || !open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [narrow, open])

  const toggleCollapsed = useCallback(() => {
    const next = document.documentElement.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed'
    document.documentElement.dataset.sidebar = next
    try {
      window.localStorage.setItem(SIDEBAR_STATE_KEY, next)
    } catch {
      // 隐私模式之类记不住：这一次打开期间照常生效
    }
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }, [])
  const openMenu = useCallback(() => setOpen(true), [])
  // 关上之后焦点回到页头的菜单按钮（换页关上的那一回不经过这里，焦点交给新页面）
  const closeMenu = useCallback(() => {
    setOpen(false)
    document.getElementById(SIDEBAR_MENU_BUTTON_ID)?.focus()
  }, [])

  const value = useMemo<SidebarState>(
    () => ({ narrow, open, openMenu, closeMenu, collapsed, toggleCollapsed }),
    [narrow, open, openMenu, closeMenu, collapsed, toggleCollapsed],
  )
  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>
}

// 侧栏本身：品牌区（带收起按钮，窄屏换成关闭按钮）、导航、底栏
export const SidebarFrame = ({ brand, nav, footer }: { brand: ReactNode; nav: ReactNode; footer: ReactNode }) => {
  const t = useT()
  const { narrow, open, closeMenu, collapsed, toggleCollapsed } = useSidebar()
  const drawer = narrow && open
  const collapseLabel = collapsed ? t('sidebar.expand') : t('sidebar.collapse')

  // 抽屉打开之后焦点落在关闭按钮上：键盘与读屏从这里开始
  useEffect(() => {
    if (drawer) document.getElementById('sidebar-close-button')?.focus()
  }, [drawer])

  return (
    <>
      <div aria-hidden="true" className={drawer ? 'sidebar-backdrop is-open' : 'sidebar-backdrop'} onClick={closeMenu} />
      <aside
        aria-label={t('sidebar.label')}
        aria-modal={drawer ? true : undefined}
        className={drawer ? 'sidebar is-open' : 'sidebar'}
        id="app-sidebar"
        inert={narrow && !open ? true : undefined}
        // 抽屉里点了任何一个链接（品牌、导航入口）都关上：换页之后抽屉不该还挡在前面
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a')) closeMenu()
        }}
        role={drawer ? 'dialog' : undefined}
      >
        <div className="sidebar-top">
          {brand}
          <button
            aria-label={collapseLabel}
            className="sidebar-collapse"
            data-testid="sidebar-collapse"
            onClick={toggleCollapsed}
            title={collapseLabel}
            type="button"
          >
            <AppIcon name={collapsed ? 'panel-expand' : 'panel-collapse'} />
          </button>
          <button aria-label={t('sidebar.closeMenu')} className="sidebar-close" id="sidebar-close-button" onClick={closeMenu} type="button">
            <AppIcon name="close" />
          </button>
        </div>
        {nav}
        {footer}
      </aside>
    </>
  )
}

// 页头的菜单按钮：只在窄屏显示（样式表决定）
export const SidebarMenuButton = () => {
  const t = useT()
  const { open, openMenu, closeMenu } = useSidebar()
  return (
    <button
      aria-controls="app-sidebar"
      aria-expanded={open}
      aria-label={open ? t('sidebar.closeMenu') : t('sidebar.openMenu')}
      className="sidebar-menu-button"
      data-testid="sidebar-menu"
      id={SIDEBAR_MENU_BUTTON_ID}
      onClick={open ? closeMenu : openMenu}
      type="button"
    >
      <AppIcon name="menu" />
    </button>
  )
}
