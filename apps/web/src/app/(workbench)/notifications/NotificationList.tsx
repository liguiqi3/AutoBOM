'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ResizableTable } from '@/components/ResizableTable'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { describeNotification, isNotificationKind, type NotificationItem } from '@/modules/notify/client'
import { formatDateTime } from '@/lib/utils/datetime'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

// 标已读的几种入口（通知页）：全部、单条。请求成功后刷新页面（列表、未读数与页头的铃铛都由服务端重新出数）
const useMarkRead = () => {
  const t = useT()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const markRead = async (target: { ids?: string[]; all?: boolean }) => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/notifications/read', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(target) })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('notif.actionFailed'))
      router.refresh()
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : t('notif.actionFailed'))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, markRead }
}

// 标题栏右侧的「全部标为已读」
export const MarkAllReadButton = () => {
  const t = useT()
  const { busy, error, markRead } = useMarkRead()
  return (
    <span className="inline-action" style={{ gap: 8 }}>
      {error && (
        <span className="notif-error" role="alert">
          {error}
        </span>
      )}
      <button className="button" disabled={busy} onClick={() => markRead({ all: true })} type="button">
        {t('notif.markAllRead')}
      </button>
    </span>
  )
}

type ChannelInfo = { provider: string; ready: boolean; missing: string[] }
type ChannelSnapshot = { email: ChannelInfo; sms: ChannelInfo; im: ChannelInfo }

// 通知渠道状态栏（邮件 / 短信 / 即时通讯）+ 管理员一键 IM 连通性测试
export const ChannelStatusBar = ({ channels, canTestIm, imEnabled = true }: { channels: ChannelSnapshot; canTestIm: boolean; imEnabled?: boolean }) => {
  const t = useT()
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  const testIm = async () => {
    setTesting(true)
    setFeedback(null)
    try {
      const response = await fetch('/api/notifications/test-im', { method: 'POST', headers: JSON_HEADERS })
      const body = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        result?: { provider?: string; skipped?: boolean; mock?: boolean; reason?: string }
      }
      if (!response.ok || !body.success) throw new Error(body.message || t('notif.channels.testFailed'))
      const provider = body.result?.provider || channels.im.provider
      setFeedback({ ok: true, text: t('notif.channels.testOk').replace('{provider}', provider) })
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : t('notif.channels.testFailed') })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div
      className="panel"
      data-testid="notif-channels"
      style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', marginBottom: 12, padding: '10px 14px' }}
    >
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 14 }}>
        <span className="muted">{t('notif.channels.title')}</span>
        <span>
          {t('notif.channels.email')}：
          <strong className="mono">{channels.email.provider}</strong>
        </span>
        <span>
          {t('notif.channels.sms')}：
          <strong className="mono">{channels.sms.provider}</strong>
        </span>
        <span>
          {t('notif.channels.im')}：
          <strong className="mono" data-testid="notif-im-provider">{channels.im.provider}</strong>
        </span>
        {!imEnabled && (
          <span className="muted" data-testid="notif-im-disabled">
            {t('notif.channels.imDisabled')}
          </span>
        )}
      </div>

      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {feedback && (
          <span
            data-testid="notif-test-im-feedback"
            role={feedback.ok ? 'status' : 'alert'}
            style={{ color: feedback.ok ? 'var(--ok)' : 'var(--danger)', fontSize: 12 }}
          >
            {feedback.text}
          </span>
        )}
        {canTestIm && channels.im.provider !== 'none' && (
          <button
            className="button sm"
            data-testid="notif-test-im"
            disabled={testing}
            onClick={() => void testIm()}
            type="button"
          >
            {testing ? t('common.busy') : t('notif.channels.testIm')}
          </button>
        )}
      </div>
    </div>
  )
}

// 通知列表：点标题打开它指向的页面并顺手标为已读；没读的也可以只标已读不离开
export const NotificationList = ({ items }: { items: NotificationItem[] }) => {
  const t = useT()
  const locale = useLocale()
  const { busy, error, markRead } = useMarkRead()
  return (
    <>
      {error && (
        <p className="notif-error notif-error-bar" role="alert">
          {error}
        </p>
      )}
      <ResizableTable storageKey="notifications.list">
        <table className="notif-table">
          <thead>
            <tr>
              <th>{t('notif.col.time')}</th>
              <th>{t('notif.col.content')}</th>
              <th>{t('notif.col.state')}</th>
              <th style={{ whiteSpace: 'nowrap', width: '1%' }}>{t('field.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              // 按当前界面语言现渲染（接口与页面给的那份按请求语言渲染的文字在这里不用）
              const view = isNotificationKind(item.kind) ? describeNotification(item.kind, item.data, locale) : { title: item.title, body: item.body }
              return (
                <tr className={item.readAt ? '' : 'is-unread'} key={item.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(item.createdAt, locale)}</td>
                  <td style={{ maxWidth: 640, whiteSpace: 'normal' }}>
                    <span className={`notif-dot ${item.tone}`} aria-hidden="true" />
                    <Link
                      className="notif-row-title"
                      href={item.link || '/notifications'}
                      onClick={() => {
                        if (!item.readAt) void fetch('/api/notifications/read', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ids: [item.id] }) })
                      }}
                    >
                      {view.title}
                    </Link>
                    <span className="notif-row-body">{view.body}</span>
                  </td>
                  <td>{item.readAt ? <span className="status">{t('notif.state.read')}</span> : <span className="status warn">{t('notif.state.unread')}</span>}</td>
                  <td style={{ maxWidth: 'none', overflow: 'visible', whiteSpace: 'nowrap' }}>
                    {item.link && (
                      <Link className="button sm" href={item.link}>
                        {t('notif.open')}
                      </Link>
                    )}
                    {!item.readAt && (
                      <button className="button sm" disabled={busy} onClick={() => markRead({ ids: [item.id] })} type="button">
                        {t('notif.markRead')}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
            {items.length === 0 && (
              <tr>
                <td className="muted" colSpan={4} style={{ padding: 24, textAlign: 'center' }}>
                  {t('notif.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
    </>
  )
}
