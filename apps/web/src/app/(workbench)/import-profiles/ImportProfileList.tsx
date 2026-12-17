'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import type { ImportProfileView } from '@/modules/bom/client'

export const ImportProfileList = ({ initialProfiles, canWrite }: { initialProfiles: ImportProfileView[]; canWrite: boolean }) => {
  const router = useRouter()
  const t = useT()
  const locale = useLocale()
  const [profiles, setProfiles] = useState(initialProfiles)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')

  const duplicate = async (profile: ImportProfileView) => {
    setBusyId(profile.id)
    setError('')
    try {
      const res = await fetch(`/api/import-profiles/${profile.id}`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { profile?: { id: string }; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      router.push(`/import-profiles/${data.profile?.id || ''}`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ip.duplicateFailed'))
    } finally {
      setBusyId('')
    }
  }

  const remove = async (profile: ImportProfileView) => {
    if (!window.confirm(t('ip.confirmDelete').replace('{name}', profile.profileName))) return
    setBusyId(profile.id)
    setError('')
    try {
      const res = await fetch(`/api/import-profiles/${profile.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setProfiles((prev) => prev.filter((item) => item.id !== profile.id))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ip.deleteFailed'))
    } finally {
      setBusyId('')
    }
  }

  const ruleCount = (profile: ImportProfileView) =>
    ['columns', 'rowFilters', 'derivedFields', 'requiredFields'].reduce((sum, key) => sum + (Array.isArray(profile.spec?.[key]) ? (profile.spec[key] as unknown[]).length : 0), 0)

  return (
    <section className="panel">
      {error && (
        <p className="ap-error" role="alert">
          {error}
        </p>
      )}
      <ResizableTable storageKey="import-profiles.list">
        <table>
          <thead>
            <tr>
              <th>{t('ip.col.name')}</th>
              <th>{t('ip.col.customer')}</th>
              <th>{t('ip.col.rules')}</th>
              <th>{t('ip.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {profiles.length === 0 ? (
              <tr>
                <td className="muted" colSpan={4} style={{ padding: 24, textAlign: 'center' }}>
                  {t('ip.empty')}
                </td>
              </tr>
            ) : (
              profiles.map((profile) => (
                <tr data-testid={`ip-row-${profile.id}`} key={profile.id}>
                  <td>
                    <Link href={`/import-profiles/${profile.id}`}>
                      <strong>{profile.profileName}</strong>
                    </Link>
                    {profile.isDefault && (
                      <span className="badge info" style={{ marginLeft: 8 }}>
                        {t('ip.default')}
                      </span>
                    )}
                    {profile.description && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {profile.description}
                      </div>
                    )}
                  </td>
                  <td>{profile.customerName || <span className="muted">—</span>}</td>
                  <td>{countText(locale, 'ip.ruleCountValue', ruleCount(profile))}</td>
                  <td>
                    <div className="inline-actions">
                      <Link className="button sm" href={`/import-profiles/${profile.id}`}>
                        {canWrite ? t('ip.edit') : t('ip.view')}
                      </Link>
                      {canWrite && (
                        <>
                          <button className="button sm" disabled={busyId === profile.id} onClick={() => void duplicate(profile)} type="button">
                            {t('ip.duplicate')}
                          </button>
                          <button className="button sm danger" disabled={busyId === profile.id} onClick={() => void remove(profile)} type="button">
                            {t('ip.delete')}
                          </button>
                        </>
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
