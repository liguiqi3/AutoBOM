'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

export const ImportJobRetryButton = ({ jobId, disabled }: { jobId: string; disabled?: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')

  return (
    <div className="inline-action">
      <button
        className="primary"
        disabled={disabled || loading}
        onClick={async () => {
          setLoading(true)
          setMessage('')
          const response = await fetch(`/api/import-jobs/${jobId}/retry`, { method: 'POST' })
          const result = await response.json().catch(() => ({}))
          setLoading(false)
          setMessage(response.ok ? t('job.retry.queued') : result.message || t('job.retry.failed'))
          if (response.ok) router.refresh()
        }}
        type="button"
      >
        {loading ? t('common.submitting') : t('job.retry.submit')}
      </button>
      {message && <span className="muted">{message}</span>}
    </div>
  )
}
