'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useT } from '@/i18n/I18nProvider'
import type { MatchingProfileSummary } from '@/modules/matching/client'

export const MatchingProfileList = ({ initialProfiles, canWrite, canWriteGlobal }: { initialProfiles: MatchingProfileSummary[]; canWrite: boolean; canWriteGlobal: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [profiles, setProfiles] = useState(initialProfiles)
  const [filterScope, setFilterScope] = useState<'all' | 'global' | 'customer'>('all')
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')

  const visible = profiles.filter((item) => {
    if (filterScope === 'global') return !item.customerId
    if (filterScope === 'customer') return Boolean(item.customerId)
    return true
  })
  const canModify = (item: MatchingProfileSummary) => canWrite && (Boolean(item.customerId) || canWriteGlobal)

  const duplicate = async (item: MatchingProfileSummary) => {
    setBusyId(item.id)
    setError('')
    try {
      const res = await fetch(`/api/matching-profiles/${item.id}`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { profile?: { id: string }; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      router.push(`/matching-profiles/${data.profile?.id || ''}`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mp.duplicateFailed'))
    } finally {
      setBusyId('')
    }
  }

  const remove = async (item: MatchingProfileSummary) => {
    if (!window.confirm(t('mp.confirmDelete').replace('{name}', item.name))) return
    setBusyId(item.id)
    setError('')
    try {
      const res = await fetch(`/api/matching-profiles/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setProfiles((prev) => prev.filter((x) => x.id !== item.id))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mp.deleteFailed'))
    } finally {
      setBusyId('')
    }
  }

  return (
    <section className="panel">
      <div className="et-list-bar">
        <div className="inline-actions">
          <button className={`button sm ${filterScope === 'all' ? 'primary' : ''}`} onClick={() => setFilterScope('all')} type="button">
            {t('mp.filter.all').replace('{n}', String(profiles.length))}
          </button>
          <button className={`button sm ${filterScope === 'global' ? 'primary' : ''}`} onClick={() => setFilterScope('global')} type="button">
            {t('mp.scopeGlobal')} ({profiles.filter((x) => !x.customerId).length})
          </button>
          <button className={`button sm ${filterScope === 'customer' ? 'primary' : ''}`} onClick={() => setFilterScope('customer')} type="button">
            {t('mp.filter.customer').replace('{n}', String(profiles.filter((x) => Boolean(x.customerId)).length))}
          </button>
        </div>
        {error && (
          <span className="ap-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <ResizableTable storageKey="matching-profiles.list">
        <table>
          <thead>
            <tr>
              <th>{t('mp.col.name')}</th>
              <th>{t('mp.col.scope')}</th>
              <th>{t('mp.col.tuned')}</th>
              <th>{t('et.col.status')}</th>
              <th>{t('mp.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td className="muted" colSpan={5} style={{ padding: 24, textAlign: 'center' }}>
                  {t('mp.empty')}
                </td>
              </tr>
            ) : (
              visible.map((item) => (
                <tr data-testid={`mp-row-${item.id}`} key={item.id}>
                  <td>
                    <Link href={`/matching-profiles/${item.id}`}>
                      <strong>{item.name}</strong>
                    </Link>
                    {item.isDefault && (
                      <span className="badge info" style={{ marginLeft: 8 }}>
                        {t('mp.default')}
                      </span>
                    )}
                    {item.description && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {item.description}
                      </div>
                    )}
                  </td>
                  <td>{item.customerName || <span className="muted">{t('mp.scopeGlobal')}</span>}</td>
                  <td>{item.tunedCount === 0 ? <span className="muted">{t('mp.tunedNone')}</span> : `${item.tunedCount}`}</td>
                  <td>
                    <StatusBadge value={item.status} />
                  </td>
                  <td>
                    <div className="inline-actions">
                      <Link className="button sm" href={`/matching-profiles/${item.id}`}>
                        {canModify(item) ? t('mp.edit') : t('mp.view')}
                      </Link>
                      {canModify(item) && (
                        <>
                          <button className="button sm" disabled={busyId === item.id} onClick={() => void duplicate(item)} type="button">
                            {t('mp.duplicate')}
                          </button>
                          <button className="button sm danger" disabled={busyId === item.id} onClick={() => void remove(item)} type="button">
                            {t('mp.delete')}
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
