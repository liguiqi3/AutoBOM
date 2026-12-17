'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { useT } from '@/i18n/I18nProvider'
import type { ConversionProfileView } from '@/modules/conversion/client'

export const ConversionProfileList = ({ initialProfiles, canWrite }: { initialProfiles: ConversionProfileView[]; canWrite: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [profiles, setProfiles] = useState(initialProfiles)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')

  const remove = async (profile: ConversionProfileView) => {
    if (!window.confirm(t('cp.confirmDelete').replace('{name}', profile.name))) return
    setBusyId(profile.id)
    setError('')
    try {
      const res = await fetch(`/api/conversion-profiles/${profile.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setProfiles((prev) => prev.filter((item) => item.id !== profile.id))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('cp.deleteFailed'))
    } finally {
      setBusyId('')
    }
  }

  const step = (id: string, name: string) => (id ? name || id.slice(0, 8) : <span className="muted">{t('cp.fallback')}</span>)

  return (
    <section className="panel">
      {error && (
        <p className="ap-error" role="alert">
          {error}
        </p>
      )}
      <ResizableTable storageKey="conversion-profiles.list">
        <table>
          <thead>
            <tr>
              <th>{t('cp.col.name')}</th>
              <th>{t('cp.col.customer')}</th>
              <th>{t('cp.col.chain')}</th>
              <th>{t('cp.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {profiles.length === 0 ? (
              <tr>
                <td className="muted" colSpan={4} style={{ padding: 24, textAlign: 'center' }}>
                  {t('cp.empty')}
                </td>
              </tr>
            ) : (
              profiles.map((profile) => (
                <tr data-testid={`cp-row-${profile.id}`} key={profile.id}>
                  <td>
                    <Link href={`/conversion-profiles/${profile.id}`}>
                      <strong>{profile.name}</strong>
                    </Link>
                    {profile.isDefault && (
                      <span className="badge info" style={{ marginLeft: 8 }}>
                        {t('cp.default')}
                      </span>
                    )}
                    {profile.description && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {profile.description}
                      </div>
                    )}
                  </td>
                  <td>{profile.customerName || <span className="muted">—</span>}</td>
                  <td style={{ fontSize: 12 }}>
                    {step(profile.importProfileId, profile.importProfileName)} → {step(profile.matchingProfileId, profile.matchingProfileName)} → {step(profile.exportTemplateId, profile.exportTemplateName)}
                  </td>
                  <td>
                    <div className="inline-actions">
                      <Link className="button sm" href={`/conversion-profiles/${profile.id}`}>
                        {canWrite ? t('cp.edit') : t('cp.view')}
                      </Link>
                      {canWrite && (
                        <button className="button sm danger" disabled={busyId === profile.id} onClick={() => void remove(profile)} type="button">
                          {t('cp.delete')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </ResizableTable>
    </section>
  )
}
