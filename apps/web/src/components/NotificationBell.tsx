'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'

import { AppIcon } from '@/components/AppIcon'
import type { Locale } from '@/i18n/config'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { describeNotification, isNotificationKind, type NotificationItem } from '@/modules/notify/client'
import { formatDateTime } from '@/lib/utils/datetime'

const POLL_MS = 60_000
const PREVIEW_LIMIT = 10
const JSON_HEADERS = { 'Content-Type': 'application/json' }

// 一条通知在界面上显示的文字：按当前界面语言现渲染（接口也给了按请求语言渲染的一份，这里不用它——
// 切换语言时不用重新请求）。类型不在全集里的（后来下线的类型）显示接口给的标题
const viewOf = (item: NotificationItem, locale: Locale) =>
  isNotificationKind(item.kind) ? describeNotification(item.kind, item.data, locale) : { title: item.title, body: item.body }

// 页头的通知铃铛（平台蓝图 9.6）：显示未读数，点开是最近的通知，可以标已读；「查看全部」进通知页。
// 未读数每 60 秒轮询一次（标签页在后台时不查，回到前台立刻查一次），不做实时推送。
// 标已读先在本地把数字减下去，失败了再恢复并提示——通知页与这里都不靠整页刷新来更新数字
export const NotificationBell = ({ initialUnread }: { initialUnread: number }) => {
  const t = useT()
  const locale = useLocale()
  const [unread, setUnread] = useState(initialUnread)
  // 服务端每次渲染都带来最新的未读数（通知页里标了已读、页面随 router.refresh 重新渲染）：它变了就以它为准，
  // 不等下一轮轮询。useState 的初值只在第一次渲染时生效，所以要自己跟着属性调整
  const [seenInitial, setSeenInitial] = useState(initialUnread)
  if (seenInitial !== initialUnread) {
    setSeenInitial(initialUnread)
    setUnread(initialUnread)
  }
  const [open, setOpen] = useState(false)
  // null：面板还没打开过，列表没加载
  const [items, setItems] = useState<NotificationItem[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  const refreshUnread = useCallback(async () => {
    try {
      const response = await fetch('/api/notifications/unread-count')
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; unread?: number }
      if (response.ok && result.success) setUnread(result.unread ?? 0)
    } catch {
      // 网络抖动：下一轮再查
    }
  }, [])

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void refreshUnread()
    }, POLL_MS)
    const onVisible = () => {
      if (!document.hidden) void refreshUnread()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshUnread])

  // 点到面板外面、按 Esc 都收起
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const loadPreview = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`/api/notifications?limit=${PREVIEW_LIMIT}`)
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; items?: NotificationItem[]; unread?: number }
      if (!response.ok || !result.success) throw new Error(result.message || t('notif.actionFailed'))
      setItems(result.items ?? [])
      setUnread(result.unread ?? 0)
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : t('notif.actionFailed'))
    } finally {
      setLoading(false)
    }
  }

  const toggle = async () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    await loadPreview()
  }

  const markRead = async (target: { ids?: string[]; all?: boolean }) => {
    const previous = unread
    setBusy(true)
    setError('')
    setUnread((current) => (target.all ? 0 : Math.max(0, current - (target.ids?.length ?? 0))))
    if (items) {
      const now = new Date().toISOString()
      setItems((current) => current?.map((item) => (target.all || target.ids?.includes(item.id) ? { ...item, readAt: item.readAt || now } : item)) ?? current)
    }
    try {
      const response = await fetch('/api/notifications/read', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(target) })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; unread?: number }
      if (!response.ok || !result.success) throw new Error(result.message || t('notif.actionFailed'))
      setUnread(result.unread ?? 0)
    } catch (error_) {
      setUnread(previous)
      setError(error_ instanceof Error ? error_.message : t('notif.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="notif-bell" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={unread > 0 ? `${t('notif.bellLabel')}: ${t('notif.unreadCount').replace('{n}', String(unread))}` : t('notif.bellLabel')}
        className="notif-bell-button"
        onClick={toggle}
        title={t('notif.bellLabel')}
        type="button"
      >
        <AppIcon name="bell" />
        {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div aria-label={t('notif.bellLabel')} className="notif-pop" role="dialog">
          <div className="notif-pop-head">
            <strong>{t('notif.title')}</strong>
            {unread > 0 && (
              <button className="button sm" disabled={busy} onClick={() => markRead({ all: true })} type="button">
                {t('notif.markAllRead')}
              </button>
            )}
          </div>
          {error && (
            <p className="notif-error" role="alert">
              {error}
            </p>
          )}
          {items === null || loading ? (
            <p className="notif-empty muted">{t('common.busy')}</p>
          ) : items.length === 0 ? (
            <p className="notif-empty muted">{t('notif.empty')}</p>
          ) : (
            <ul className="notif-list">
              {items.map((item) => {
                const view = viewOf(item, locale)
                return (
                  <li key={item.id}>
                    <Link
                      className={`notif-item${item.readAt ? '' : ' is-unread'}`}
                      href={item.link || '/notifications'}
                      onClick={() => {
                        // 点开一条就算看过：标为已读，再跟着链接走
                        if (!item.readAt) void markRead({ ids: [item.id] })
                        setOpen(false)
                      }}
                    >
                      <span className={`notif-dot ${item.tone}`} aria-hidden="true" />
                      <span className="notif-item-text">
                        <span className="notif-item-title">{view.title}</span>
                        <span className="notif-item-body">{view.body}</span>
                        <span className="notif-item-time">{formatDateTime(item.createdAt, locale)}</span>
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
          <div className="notif-pop-foot">
            <Link href="/notifications" onClick={() => setOpen(false)}>
              {t('notif.viewAll')} →
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
