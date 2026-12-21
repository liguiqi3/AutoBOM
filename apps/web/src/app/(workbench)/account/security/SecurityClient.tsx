'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { ResizableTable } from '@/components/ResizableTable'
import { LOCALES, LOCALE_META } from '@/i18n/config'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'

type SessionRow = { id: string; createdAt: string | null; expiresAt: string }

export const SecurityClient = ({
  email,
  initialNotificationLocale,
  initialTotpEnabled,
  initialTotpVerifiedAt,
  initialSessions,
  oidcEnabled,
  oidcLinked,
}: {
  email: string
  // 账号上记的通知语言；空串表示还没有选（跟随系统默认）
  initialNotificationLocale: string
  initialTotpEnabled: boolean
  initialTotpVerifiedAt: string | null
  initialSessions: SessionRow[]
  oidcEnabled: boolean
  oidcLinked: boolean
}) => {
  const router = useRouter()
  const t = useT()
  const locale = useLocale()
  const [totpEnabled, setTotpEnabled] = useState(initialTotpEnabled)
  const [sessions, setSessions] = useState<SessionRow[]>(initialSessions)
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUri: string; backupCodes: string[] } | null>(null)
  const [code, setCode] = useState('')
  const [disableCode, setDisableCode] = useState('')
  const [notifyLocale, setNotifyLocale] = useState(initialNotificationLocale)
  const [savedNotifyLocale, setSavedNotifyLocale] = useState(initialNotificationLocale)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  // 改自己的通知语言：下拉里选了与已保存的不同的值才能点；空串是「跟随系统默认」
  const saveNotifyLocale = async () => {
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch('/api/auth/notification-locale', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: notifyLocale }),
      })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.err.notifyLocaleSave'))
      setSavedNotifyLocale(notifyLocale)
      setMsg(t('sec.notifyLocaleSaved'))
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.notifyLocaleSave'))
    } finally {
      setBusy(false)
    }
  }

  const startSetup = async () => {
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch('/api/auth/2fa/setup', { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        secret?: string
        otpauthUri?: string
        backupCodes?: string[]
        message?: string
      }
      if (!res.ok || !body.success || !body.secret) throw new Error(body.message || t('sec.err.keyFailed'))
      setSetupData({
        secret: body.secret,
        otpauthUri: body.otpauthUri || '',
        backupCodes: body.backupCodes || [],
      })
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const confirmEnable = async () => {
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.err.invalidCode'))
      setTotpEnabled(true)
      setSetupData(null)
      setCode('')
      setMsg(t('sec.msg.enabled'))
      router.refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.enableFailed'))
    } finally {
      setBusy(false)
    }
  }

  const confirmDisable = async () => {
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: disableCode }),
      })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.err.disableFailed'))
      setTotpEnabled(false)
      setDisableCode('')
      setMsg(t('sec.msg.disabled'))
      router.refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.disableFailed'))
    } finally {
      setBusy(false)
    }
  }

  const revokeOne = async (sid: string) => {
    setBusy(true)
    setErr('')
    try {
      const res = await fetch(`/api/auth/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.err.revokeFailed'))
      setSessions((prev) => prev.filter((s) => s.id !== sid))
      setMsg(t('sec.msg.sessionRevoked'))
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.revokeFailed'))
    } finally {
      setBusy(false)
    }
  }

  const revokeAll = async () => {
    setBusy(true)
    setErr('')
    try {
      const res = await fetch('/api/auth/sessions', { method: 'DELETE' })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.err.actionFailed'))
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/login')
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.err.actionFailed'))
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {msg && (
        <div className="card" role="status" style={{ borderLeft: '3px solid var(--ok, #16a34a)', padding: 12 }}>
          {msg}
        </div>
      )}
      {err && (
        <div className="card" role="alert" style={{ borderLeft: '3px solid #dc2626', color: '#b91c1c', padding: 12 }}>
          {err}
        </div>
      )}

      <div className="card" style={{ padding: 16 }}>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ minWidth: 0 }}>
            <h3>{t('sec.totpTitle')}</h3>
            <p className="muted" style={{ fontSize: 13 }}>
              {t('sec.accountLabel').replace('{email}', email)}
              <span className={`badge ${totpEnabled ? 'badge-success' : ''}`} data-testid="totp-status-badge" style={{ marginLeft: 6 }}>
                {totpEnabled ? t('sec.enabled') : t('sec.notEnabled')}
              </span>
              {totpEnabled && initialTotpVerifiedAt && (
                <span className="muted" style={{ marginLeft: 8 }}>
                  {t('sec.enabledAt').replace('{time}', formatDateTime(initialTotpVerifiedAt, locale))}
                </span>
              )}
            </p>
          </div>
          {!totpEnabled && !setupData && (
            <button className="button primary" data-testid="totp-setup-btn" disabled={busy} onClick={() => void startSetup()} type="button">
              {t('sec.start')}
            </button>
          )}
        </div>

        {setupData && (
          <div data-testid="totp-setup-panel" style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 12 }}>
            <p style={{ marginBottom: 8 }}>{t('sec.step1')}</p>
            <div style={{ background: 'var(--bg-subtle, #f8fafc)', borderRadius: 6, marginBottom: 10, padding: 10 }}>
              <div>
                <strong>{t('sec.secretLabel')}</strong>
                <code className="mono" data-testid="totp-secret-value">
                  {setupData.secret}
                </code>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4, wordBreak: 'break-all' }}>
                {t('sec.uriLabel').replace('{uri}', setupData.otpauthUri)}
              </div>
            </div>
            <p style={{ marginBottom: 6 }}>{t('sec.step2')}</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {setupData.backupCodes.map((b) => (
                <code className="badge mono" key={b}>
                  {b}
                </code>
              ))}
            </div>
            <div style={{ alignItems: 'center', display: 'flex', gap: 8 }}>
              <input
                data-testid="totp-verify-input"
                maxLength={6}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t('sec.verifyPlaceholder')}
                style={{ width: 220 }}
                value={code}
              />
              <button
                className="button primary"
                data-testid="totp-enable-btn"
                disabled={busy || code.trim().length < 6}
                onClick={() => void confirmEnable()}
                type="button"
              >
                {t('sec.verifyAndEnable')}
              </button>
            </div>
          </div>
        )}

        {totpEnabled && (
          <div style={{ alignItems: 'center', borderTop: '1px solid var(--border)', display: 'flex', gap: 8, marginTop: 12, paddingTop: 12 }}>
            <input
              data-testid="totp-disable-input"
              onChange={(e) => setDisableCode(e.target.value)}
              placeholder={t('sec.disablePlaceholder')}
              style={{ width: 240 }}
              value={disableCode}
            />
            <button
              className="button"
              data-testid="totp-disable-btn"
              disabled={busy || !disableCode.trim()}
              onClick={() => void confirmDisable()}
              type="button"
            >
              {t('sec.disable')}
            </button>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 16 }}>
        <h3>{t('sec.notifyLocaleTitle')}</h3>
        <p className="muted" data-testid="notification-locale-desc" style={{ fontSize: 13, marginTop: 6 }}>
          {t('sec.notifyLocaleDesc')}
        </p>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          {/* 选项写每种语言自己的名字（中文、English、日本語……），在哪种界面语言下都认得出来 */}
          <select
            aria-label={t('sec.notifyLocaleTitle')}
            data-testid="notification-locale-select"
            onChange={(e) => setNotifyLocale(e.target.value)}
            style={{ minWidth: 200 }}
            value={notifyLocale}
          >
            <option value="">{t('sec.notifyLocaleDefault')}</option>
            {LOCALES.map((code) => (
              <option key={code} value={code}>
                {LOCALE_META[code].label}
              </option>
            ))}
          </select>
          <button
            className="button"
            data-testid="notification-locale-save"
            disabled={busy || notifyLocale === savedNotifyLocale}
            onClick={() => void saveNotifyLocale()}
            type="button"
          >
            {t('sec.notifyLocaleSave')}
          </button>
        </div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <h3>{t('sec.ssoTitle')}</h3>
        <p className="muted" style={{ fontSize: 13, marginTop: 6 }}>
          {t('sec.ssoConfigLabel')}
          {oidcEnabled ? t('sec.enabled') : t('sec.ssoNotConfigured')}
          {t('sec.ssoBindingLabel')}
          <strong>{oidcLinked ? t('sec.bound') : t('sec.notBound')}</strong>
        </p>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', marginBottom: 10 }}>
          <h3>{t('sec.sessionsTitle').replace('{n}', String(sessions.length))}</h3>
          {sessions.length > 0 && (
            <button className="button sm" disabled={busy} onClick={() => void revokeAll()} type="button">
              {t('sec.signOutAll')}
            </button>
          )}
        </div>
        <ResizableTable storageKey="account.sessions">
          <table className="table">
            <thead>
              <tr>
                <th>{t('sec.col.id')}</th>
                <th>{t('sec.col.signedInAt')}</th>
                <th>{t('sec.col.expiresAt')}</th>
                <th>{t('sec.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td className="mono">{s.id}</td>
                  <td className="mono">{formatDateTime(s.createdAt, locale)}</td>
                  <td className="mono">{formatDateTime(s.expiresAt, locale)}</td>
                  <td>
                    <button className="button sm" disabled={busy} onClick={() => void revokeOne(s.id)} type="button">
                      {t('sec.signOut')}
                    </button>
                  </td>
                </tr>
              ))}
              {sessions.length === 0 && (
                <tr>
                  <td className="muted" colSpan={4}>
                    {t('sec.noSessions')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </div>
    </div>
  )
}
