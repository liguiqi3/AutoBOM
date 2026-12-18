'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

const ALL_SCOPES = [
  'boms:read',
  'boms:write',
  'materials:read',
  'materials:write',
  'deliveries:read',
  'deliveries:write',
  'reports:read',
  'webhooks:manage',
  'reviews:write',
] as const

import { useAdminLocale } from './useAdminLocale'

// 开放集成台操作列与签发表单里的客户端组件：后台语言自己取（useAdminLocale），提示随后台语言
export const IssueApiKeyPanel = () => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>(['boms:read', 'materials:read'])
  const [rateLimit, setRateLimit] = useState(120)
  // 每日转化额度，空串表示不限（v0.41.0）
  const [dailyQuota, setDailyQuota] = useState('')
  const [busy, setBusy] = useState(false)
  const [issuedKey, setIssuedKey] = useState('')
  const [error, setError] = useState('')

  const toggleScope = (scope: string) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
  }

  const submit = async () => {
    setBusy(true)
    setError('')
    setIssuedKey('')
    try {
      const res = await fetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          rateLimitPerMinute: rateLimit,
          dailyConversionQuota: dailyQuota.trim() === '' ? null : Number(dailyQuota),
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; plainTextKey?: string; message?: string }
      if (!res.ok || !body.success || !body.plainTextKey) throw new Error(body.message || t('adm.int.issueFailed'))
      setIssuedKey(body.plainTextKey)
      setName('')
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('adm.int.issueFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ border: '1px solid var(--theme-elevation-150)', borderRadius: 6, marginBottom: 16, padding: 14 }}>
      <h4 style={{ marginBottom: 10 }}>{t('adm.int.issueTitle')}</h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
        <input
          data-testid="apikey-name-input"
          onChange={(e) => setName(e.target.value)}
          placeholder={t('adm.int.namePlaceholder')}
          style={{ minWidth: 220, padding: '6px 10px' }}
          value={name}
        />
        <label style={{ alignItems: 'center', display: 'inline-flex', gap: 6, fontSize: 13 }}>
          {t('adm.int.rateLimitLabel')}
          <input
            max={10000}
            min={10}
            onChange={(e) => setRateLimit(Number(e.target.value || 120))}
            style={{ padding: '6px 8px', width: 90 }}
            type="number"
            value={rateLimit}
          />
        </label>
        <label style={{ alignItems: 'center', display: 'inline-flex', gap: 6, fontSize: 13 }}>
          {t('adm.int.quotaLabel')}
          <input
            data-testid="apikey-daily-quota-input"
            min={1}
            onChange={(e) => setDailyQuota(e.target.value)}
            placeholder={t('adm.int.unlimitedPlaceholder')}
            style={{ padding: '6px 8px', width: 100 }}
            type="number"
            value={dailyQuota}
          />
        </label>
        <button
          className="ab__link"
          data-testid="apikey-issue-btn"
          disabled={busy || !name.trim() || scopes.length === 0}
          onClick={() => void submit()}
          type="button"
        >
          {busy ? t('adm.int.issuing') : t('adm.int.issue')}
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12 }}>
        {ALL_SCOPES.map((s) => (
          <label key={s} style={{ alignItems: 'center', display: 'inline-flex', gap: 4 }}>
            <input checked={scopes.includes(s)} onChange={() => toggleScope(s)} type="checkbox" />
            <code>{s}</code>
          </label>
        ))}
      </div>
      {issuedKey && (
        <div
          data-testid="issued-api-key-box"
          role="status"
          style={{
            background: 'var(--theme-elevation-100)',
            borderLeft: '3px solid #16a34a',
            marginTop: 12,
            padding: 10,
          }}
        >
          <div style={{ fontSize: 12, marginBottom: 4 }}>
            <strong>{t('adm.int.issuedKeyNotice')}</strong>
          </div>
          <code data-testid="issued-api-key-value" style={{ userSelect: 'all', wordBreak: 'break-all' }}>
            {issuedKey}
          </code>
        </div>
      )}
      {error && (
        <p role="alert" style={{ color: '#dc2626', fontSize: 13, marginTop: 8 }}>
          {error}
        </p>
      )}
    </div>
  )
}

export const RevokeApiKeyButton = ({ id }: { id: string }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const revoke = async () => {
    setBusy(true)
    try {
      await fetch(`/api/admin/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <button className="ab__link" disabled={busy} onClick={() => void revoke()} type="button">
      {busy ? t('adm.int.working') : t('adm.int.revoke')}
    </button>
  )
}

// 调整一把密钥的每日转化额度：留空保存表示不限（PATCH /api/admin/api-keys/{id}，v0.41.0）
export const ApiKeyQuotaEditor = ({ id, quota }: { id: string; quota: number | null }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [value, setValue] = useState(quota === null ? '' : String(quota))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const next = value.trim() === '' ? null : Number(value)
      if (next !== null && (!Number.isInteger(next) || next < 1 || next > 1000000)) {
        throw new Error(t('adm.int.quotaInvalid'))
      }
      const res = await fetch(`/api/admin/api-keys/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyConversionQuota: next }),
      })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('adm.int.saveFailed'))
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('adm.int.saveFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: 6 }}>
      <label style={{ alignItems: 'center', display: 'inline-flex', gap: 4, fontSize: 12 }}>
        {t('adm.int.quotaShort')}
        <input
          aria-label={t('usage.col.quota')}
          data-testid={`apikey-quota-input-${id}`}
          min={1}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t('adm.int.unlimitedPlaceholder')}
          style={{ padding: '4px 6px', width: 84 }}
          type="number"
          value={value}
        />
      </label>
      <button className="ab__link" data-testid={`apikey-quota-save-${id}`} disabled={busy} onClick={() => void save()} type="button">
        {busy ? t('adm.int.saving') : t('adm.int.save')}
      </button>
      {error && (
        <span role="alert" style={{ color: '#dc2626', fontSize: 12 }}>
          {error}
        </span>
      )}
    </span>
  )
}

export const TestWebhookButton = ({ id }: { id: string }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const run = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch(`/api/admin/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' })
      // 按这一次的实际结果说：发没发出去、对端回了什么；停用的订阅（422）把原因显示出来。
      // 以前只要接口回了 200 就写「已触发」，推送失败或订阅停用、一条都没发时也这么写
      const body = (await res.json().catch(() => ({}))) as { message?: string; deliveries?: Array<{ status?: string; httpStatus?: number; error?: string }> }
      if (!res.ok) {
        setNote(body.message || t('adm.int.testFailed'))
      } else {
        const delivery = body.deliveries?.[0]
        if (!delivery) setNote(t('adm.int.nothingSent'))
        else if (delivery.status === 'delivered') setNote(t('adm.int.deliveredWith', { status: delivery.httpStatus ?? '—' }))
        else
          setNote(
            t('adm.int.undelivered') +
              (delivery.httpStatus ? t('adm.int.httpParen', { status: delivery.httpStatus }) : '') +
              (delivery.error ? t('adm.int.errorPrefix', { error: delivery.error }) : ''),
          )
      }
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button className="ab__link" disabled={busy} onClick={() => void run()} type="button">
        {busy ? t('adm.int.sending') : t('adm.int.testPush')}
      </button>
      {note && <span role="status" style={{ fontSize: 12 }}>{note}</span>}
    </span>
  )
}

export const RetryDeliveryButton = ({ id }: { id: string }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const run = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch(`/api/admin/webhook-deliveries/${encodeURIComponent(id)}/retry`, { method: 'POST' })
      // 排队中或刚被认领的投递不能人工重发（409）：把原因显示出来，不要让按钮看起来没反应
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string }
        setNote(body.message || t('adm.int.replayFailed'))
      }
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button className="ab__link" disabled={busy} onClick={() => void run()} type="button">
        {busy ? t('adm.int.replaying') : t('adm.int.replay')}
      </button>
      {note && <span role="status" style={{ fontSize: 12 }}>{note}</span>}
    </span>
  )
}

export const TestConnectionButton = ({ id }: { id: string }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const run = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch(`/api/admin/integrations/connections/${encodeURIComponent(id)}/test`, { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; status?: string; message?: string }
      setNote(res.ok && body.success ? body.status || t('adm.int.connected') : body.message || t('adm.int.failed'))
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button className="ab__link" disabled={busy} onClick={() => void run()} type="button">
        {busy ? t('adm.int.testing') : t('adm.int.testConnection')}
      </button>
      {note && <span style={{ fontSize: 12 }}>{note}</span>}
    </span>
  )
}

export const ReplayFailedDeliveriesButton = ({ failedCount }: { failedCount: number }) => {
  const { t } = useAdminLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const run = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch('/api/admin/webhook-deliveries/replay-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sinceHours: 24, limit: 20 }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        total?: number
        succeeded?: number
        failed?: number
        skipped?: number
        message?: string
      }
      if (!res.ok || !body.success) throw new Error(body.message || t('adm.int.replayFailed'))
      // 跳过的是正被队列或兜底任务投递的超时待发记录
      const skipped = body.skipped ?? 0
      setNote(
        t('adm.int.replaySummary', { total: body.total ?? 0, succeeded: body.succeeded ?? 0, failed: body.failed ?? 0 }) +
          (skipped > 0 ? t('adm.int.replaySkipped', { skipped }) : ''),
      )
      router.refresh()
    } catch (err) {
      setNote(err instanceof Error ? err.message : t('adm.int.replayFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: 8 }}>
      <button
        className="ab__link"
        data-testid="replay-failed-deliveries-btn"
        disabled={busy || failedCount <= 0}
        onClick={() => void run()}
        type="button"
      >
        {busy ? t('adm.int.replayingBatch') : t('adm.int.replayBatch', { n: failedCount })}
      </button>
      {note && (
        <span data-testid="replay-failed-deliveries-note" role="status" style={{ fontSize: 12 }}>
          {note}
        </span>
      )}
    </span>
  )
}
