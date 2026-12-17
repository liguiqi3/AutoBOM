'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

type PendingNav = { sourcePathname: string } | null

// 顶部导航进度条：点击站内链接立即出现，路由提交（pathname 变化）后自动收起
// 等待期 = pending 存在且 pathname 仍停在来源页；提交后经 timeout(0) 异步清除
// （不在 effect 中同步 setState，避免级联渲染）；10s 兜底超时防悬挂
export const NavProgress = () => {
  const pathname = usePathname() || ''
  const [pending, setPending] = useState<PendingNav>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = (event.target as HTMLElement | null)?.closest?.('a')
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href || !href.startsWith('/')) return
      let target: URL
      try {
        target = new URL(href, location.href)
      } catch {
        return
      }
      if (target.origin !== location.origin) return
      if (target.pathname === location.pathname && target.search === location.search) return
      setPending({ sourcePathname: location.pathname })
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setPending(null), 10000)
    }
    document.addEventListener('click', onClick, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  useEffect(() => {
    if (!pending || pathname === pending.sourcePathname) return
    // 路由已提交：异步清除 pending（同步 setState 于 effect 内会触发级联渲染告警）
    const cleanup = setTimeout(() => setPending(null), 0)
    return () => clearTimeout(cleanup)
  }, [pathname, pending])

  const active = pending !== null && pathname === pending.sourcePathname

  return <div aria-hidden="true" className={`nav-progress${active ? ' active' : ''}`} />
}
