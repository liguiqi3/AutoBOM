'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { useT } from '@/i18n/I18nProvider'

export const RunScheduledReportButton = ({ reportId }: { reportId: string }) => {
  const router = useRouter()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const run = async () => {
    setBusy(true)
    setMsg('')
    try {
      const res = await fetch(`/api/reports/scheduled/${reportId}/run`, { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('rpt.err.runFailed'))
      setMsg(t('rpt.sent'))
      router.refresh()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t('rpt.err.runFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button className="button sm" disabled={busy} onClick={() => void run()} type="button">
        {busy ? t('rpt.running') : t('rpt.runNow')}
      </button>
      {msg && <span className="muted" style={{ fontSize: 12 }}>{msg}</span>}
    </span>
  )
}
