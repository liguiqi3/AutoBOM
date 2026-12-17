'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { useT } from '@/i18n/I18nProvider'

// 任务详情页自动联动失败连接的一键重试按钮（v0.37.0）
export const AutoSyncRetryButton = ({
  jobId,
  label,
  busyLabel,
}: {
  jobId: string
  label: string
  busyLabel: string
}) => {
  const router = useRouter()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)

  const handleRetry = async () => {
    setBusy(true)
    setMessage('')
    setIsError(false)
    try {
      const res = await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}/retry-auto-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        data?: { summary?: { succeeded?: number; total?: number; failed?: number } }
      }
      if (!res.ok || !body.success) throw new Error(body.message || t('sync.retry.failed'))
      const summary = body.data?.summary
      if (summary) {
        const done = t('sync.retry.done').replace('{succeeded}', String(summary.succeeded ?? 0)).replace('{total}', String(summary.total ?? 0))
        setMessage(summary.failed ? `${done}${t('sync.retry.stillFailed').replace('{n}', String(summary.failed))}` : done)
        setIsError(Boolean(summary.failed))
      } else {
        setMessage(t('sync.retry.donePlain'))
      }
      router.refresh()
    } catch (err) {
      setIsError(true)
      setMessage(err instanceof Error ? err.message : t('sync.retry.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: 8 }}>
      <button
        className="button"
        data-testid="job-auto-sync-retry-btn"
        disabled={busy}
        onClick={() => void handleRetry()}
        type="button"
      >
        {busy ? busyLabel : label}
      </button>
      {message && (
        <span
          data-testid="job-auto-sync-retry-status"
          role={isError ? 'alert' : 'status'}
          style={{ color: isError ? 'var(--danger)' : '#15803d', fontSize: 12 }}
        >
          {message}
        </span>
      )}
    </div>
  )
}
