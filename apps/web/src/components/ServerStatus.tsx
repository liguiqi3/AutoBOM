'use client'

import { useCallback, useEffect, useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

type HealthState = 'ok' | 'degraded' | 'down' | 'checking'

type HealthResponse = {
  success?: boolean
  status?: string
  checks?: Record<string, { ok?: boolean }>
}

// 服务健康状态圆点（替代 Next.js 开发态 N 角标）：
// 轮询 /api/health（30s）+ 浏览器在线状态监听；
// 绿=全部正常，黄=部分降级，红=不可达或离线。悬停显示明细。
export const ServerStatus = () => {
  const tt = useT()
  const [state, setState] = useState<HealthState>('checking')
  const [detail, setDetail] = useState(tt('srv.checking'))

  const probe = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setState('down')
      setDetail(tt('srv.offline'))
      return
    }
    try {
      const startedAt = Date.now()
      const response = await fetch('/api/health', { cache: 'no-store' })
      const elapsed = Date.now() - startedAt
      const body = (await response.json().catch(() => ({}))) as HealthResponse
      const checks = body.checks || {}
      const entries = Object.entries(checks)
      const failed = entries.filter(([, value]) => !value?.ok).map(([key]) => key)

      if (!response.ok || failed.length === entries.length) {
        setState('down')
        setDetail(`${tt('srv.abnormal').replace('{detail}', failed.join(' / ') || 'health check failed')}`)
      } else if (failed.length > 0 || elapsed > 3000) {
        setState('degraded')
        setDetail(`${tt('srv.degraded').replace('{detail}', failed.join(' / ') || tt('srv.slow').replace('{ms}', String(elapsed)))}`)
      } else {
        setState('ok')
        setDetail(`${tt('srv.ok').replace('{n}', String(entries.length)).replace('{ms}', String(elapsed))}`)
      }
    } catch {
      setState('down')
      setDetail(tt('srv.down'))
    }
  }, [])

  useEffect(() => {
    // 初次探测延迟到宏任务：避免 effect 内同步 setState 触发级联渲染
    const initial = setTimeout(probe, 0)
    const timer = setInterval(probe, 30000)
    const onOffline = () => {
      setState('down')
      setDetail(tt('srv.offline'))
    }
    const onOnline = () => void probe()
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [probe])

  return (
    <span
      aria-label={tt('srv.aria').replace('{state}', tt(`srv.state.${state}`))}
      className={`server-dot server-dot-${state}`}
      title={detail}
    />
  )
}
