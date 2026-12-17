'use client'

import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

// 文案由服务端的父组件按后台语言传进来（Payload 后台里没有应用自己的 I18nProvider）
export type RetryJobLabels = { submit: string; submitting: string; queued: string; failed: string }

// 导入任务的「重试」：调应用自己的接口（权限、幂等与审计都在那一层），成功后刷新页面拿到新状态
export const RetryJobButton = ({ jobId, disabled, labels }: { jobId: string; disabled: boolean; labels: RetryJobLabels }) => {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  return (
    <span className="ab__actions">
      <button
        className="btn btn--size-medium btn--style-primary"
        disabled={disabled || loading}
        onClick={async () => {
          setLoading(true)
          setMessage(null)
          try {
            const response = await fetch(`/api/import-jobs/${jobId}/retry`, { method: 'POST' })
            const result = (await response.json().catch(() => ({}))) as { message?: string }
            if (!response.ok) throw new Error(result.message || labels.failed)
            setMessage({ ok: true, text: labels.queued })
            router.refresh()
          } catch (error) {
            setMessage({ ok: false, text: error instanceof Error ? error.message : labels.failed })
          } finally {
            setLoading(false)
          }
        }}
        type="button"
      >
        {loading ? labels.submitting : labels.submit}
      </button>
      {message && <span className={message.ok ? 'ab__check-state ab__check-state--ok' : 'ab__check-state ab__check-state--danger'}>{message.text}</span>}
    </span>
  )
}
