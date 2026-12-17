'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export const QueueJobActionButton = ({
  queue,
  jobId,
  action,
  label,
  busyLabel,
  failedLabel,
}: {
  queue?: string
  jobId?: string
  action: 'retry' | 'remove' | 'flush_outbox'
  label: string
  busyLabel: string
  failedLabel: string
}) => {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const payload = action === 'flush_outbox' ? { action } : { queue, jobId, action }
      const response = await fetch('/api/admin/queues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !body.success) throw new Error(body.message || failedLabel)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : failedLabel)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button
        className="ab__link"
        data-testid={action === 'flush_outbox' ? 'ops-outbox-flush' : `ops-job-${action}-${jobId}`}
        disabled={busy}
        onClick={() => void run()}
        type="button"
      >
        {busy ? busyLabel : label}
      </button>
      {error && (
        <span role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>
          {error}
        </span>
      )}
    </span>
  )
}
