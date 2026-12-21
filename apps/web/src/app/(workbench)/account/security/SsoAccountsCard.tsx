'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { ResizableTable } from '@/components/ResizableTable'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'

// 账号安全页的「企业账号」块：本人已关联的外部身份（解除关联，带确认）与可关联的提供方（跳授权流程）。
// 数据由服务端页面取好传进来（可序列化），这里只管显示与两个动作
export const SsoAccountsCard = ({
  identities,
  linkable,
}: {
  identities: Array<{ id: string; providerSlug: string; providerName: string; linkedAt: string | null; lastLoginAt: string | null }>
  linkable: Array<{ slug: string; name: string; nameEn: string }>
}) => {
  const router = useRouter()
  const t = useT()
  const locale = useLocale()
  const [rows, setRows] = useState(identities)
  // 两步确认：点了「解除关联」先记下要解的那一条，再点「确认解除」才真的发请求
  const [pendingId, setPendingId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const unlink = async (id: string) => {
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch(`/api/auth/sso/identities/${encodeURIComponent(id)}`, { method: 'DELETE' })
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!res.ok || !body.success) throw new Error(body.message || t('sec.ssoUnlinkFailed'))
      setRows((prev) => prev.filter((row) => row.id !== id))
      setPendingId('')
      setMsg(t('sec.ssoUnlinked'))
      router.refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('sec.ssoUnlinkFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card" data-testid="sso-accounts-card" style={{ padding: 16 }}>
      <h3>{t('sec.ssoAccountsTitle')}</h3>
      <p className="muted" style={{ fontSize: 13, marginTop: 6 }}>
        {t('sec.ssoAccountsDesc')}
      </p>
      {msg && (
        <p data-testid="sso-accounts-msg" role="status" style={{ color: '#16a34a' }}>
          {msg}
        </p>
      )}
      {err && (
        <p data-testid="sso-accounts-err" role="alert" style={{ color: '#b91c1c' }}>
          {err}
        </p>
      )}
      {rows.length > 0 ? (
        <ResizableTable storageKey="account.sso-identities">
          <table className="table">
            <thead>
              <tr>
                <th>{t('sec.ssoCol.provider')}</th>
                <th>{t('sec.ssoCol.linkedAt')}</th>
                <th>{t('sec.ssoCol.lastLoginAt')}</th>
                <th>{t('sec.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.providerName}</td>
                  <td className="mono">{row.linkedAt ? formatDateTime(row.linkedAt, locale) : '—'}</td>
                  <td className="mono">{row.lastLoginAt ? formatDateTime(row.lastLoginAt, locale) : '—'}</td>
                  <td>
                    {pendingId === row.id ? (
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        <button className="button sm" disabled={busy} data-testid={`sso-unlink-confirm-${row.id}`} onClick={() => void unlink(row.id)} type="button">
                          {t('sec.ssoUnlinkConfirm')}
                        </button>
                        <button className="button sm" disabled={busy} onClick={() => setPendingId('')} type="button">
                          {t('common.cancel')}
                        </button>
                      </span>
                    ) : (
                      <button className="button sm" data-testid={`sso-unlink-${row.id}`} disabled={busy} onClick={() => setPendingId(row.id)} type="button">
                        {t('sec.ssoUnlink')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
      ) : (
        <p className="muted" data-testid="sso-accounts-empty">
          {t('sec.ssoNoIdentities')}
        </p>
      )}

      <div style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 12 }}>
        <h3 style={{ fontSize: 15 }}>{t('sec.ssoLinkable')}</h3>
        {linkable.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            {linkable.map((provider) => (
              <a className="button sm" data-testid={`sso-link-${provider.slug}`} href={`/api/auth/sso/${provider.slug}/link`} key={provider.slug}>
                {t('sec.ssoLink').replace('{name}', locale === 'zh' ? provider.name || provider.nameEn : provider.nameEn || provider.name)}
              </a>
            ))}
          </div>
        ) : (
          <p className="muted" style={{ fontSize: 13 }}>
            {t('sec.ssoNoneLinkable')}
          </p>
        )}
        <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
          {t('sec.ssoLinkNote')}
        </p>
      </div>
    </div>
  )
}
