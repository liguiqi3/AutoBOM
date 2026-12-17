'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import type { ExportTemplateSummary } from '@/modules/bom/client'

export const ExportTemplateList = ({
  initialTemplates,
  canWrite,
  canWriteGlobal,
}: {
  initialTemplates: ExportTemplateSummary[]
  canWrite: boolean
  canWriteGlobal: boolean
}) => {
  const router = useRouter()
  const t = useT()
  const locale = useLocale()
  const [templates, setTemplates] = useState(initialTemplates)
  const [filterScope, setFilterScope] = useState<'all' | 'global' | 'customer'>('all')
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')

  const visible = templates.filter((item) => {
    if (filterScope === 'global') return !item.customerId
    if (filterScope === 'customer') return Boolean(item.customerId)
    return true
  })

  const canModify = (item: ExportTemplateSummary) => canWrite && (Boolean(item.customerId) || canWriteGlobal)

  const duplicate = async (item: ExportTemplateSummary) => {
    setBusyId(item.id)
    setError('')
    try {
      const res = await fetch(`/api/export-templates/${item.id}`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { template?: { id: string }; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      router.push(`/export-templates/${data.template?.id || ''}`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('et.duplicateFailed'))
    } finally {
      setBusyId('')
    }
  }

  const remove = async (item: ExportTemplateSummary) => {
    if (!window.confirm(t('et.confirmDelete').replace('{name}', item.name))) return
    setBusyId(item.id)
    setError('')
    try {
      const res = await fetch(`/api/export-templates/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setTemplates((prev) => prev.filter((x) => x.id !== item.id))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('et.deleteFailed'))
    } finally {
      setBusyId('')
    }
  }

  return (
    <section className="panel">
      <div className="et-list-bar">
        <div className="inline-actions">
          <button className={`button sm ${filterScope === 'all' ? 'primary' : ''}`} onClick={() => setFilterScope('all')} type="button">
            {t('et.filter.all').replace('{n}', String(templates.length))}
          </button>
          <button className={`button sm ${filterScope === 'global' ? 'primary' : ''}`} onClick={() => setFilterScope('global')} type="button">
            {t('et.scopeGlobal')} ({templates.filter((x) => !x.customerId).length})
          </button>
          <button className={`button sm ${filterScope === 'customer' ? 'primary' : ''}`} onClick={() => setFilterScope('customer')} type="button">
            {t('et.filter.customer').replace('{n}', String(templates.filter((x) => Boolean(x.customerId)).length))}
          </button>
        </div>
        {error && (
          <span className="ap-error" role="alert">
            {error}
          </span>
        )}
      </div>

      <ResizableTable storageKey="export-templates.list">
        <table>
          <thead>
            <tr>
              <th>{t('et.col.name')}</th>
              <th>{t('et.col.scope')}</th>
              <th>{t('et.col.structure')}</th>
              <th>{t('et.col.filename')}</th>
              <th>{t('et.col.status')}</th>
              <th>{t('et.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td className="muted" colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                  {t('et.empty')}
                </td>
              </tr>
            ) : (
              visible.map((item) => (
                <tr data-testid={`et-row-${item.code || item.id}`} key={item.id}>
                  <td>
                    <Link href={`/export-templates/${item.id}`}>
                      <strong>{item.name}</strong>
                    </Link>
                    {item.isDefault && (
                      <span className="badge info" style={{ marginLeft: 8 }}>
                        {t('et.defaultBadge')}
                      </span>
                    )}
                    {item.description && <div className="muted" style={{ fontSize: 12 }}>{item.description}</div>}
                  </td>
                  <td>{item.customerName || <span className="muted">{t('et.scopeGlobal')}</span>}</td>
                  <td>
                    {countText(locale, 'et.sheetCount', item.sheetCount)} / {countText(locale, 'et.columnCount', item.columnCount)}
                  </td>
                  <td>
                    <code style={{ fontSize: 12 }}>{item.fileNamePattern}</code>
                  </td>
                  <td>
                    <StatusBadge value={item.status} />
                  </td>
                  <td>
                    <div className="inline-actions">
                      <Link className="button sm" href={`/export-templates/${item.id}`}>
                        {canModify(item) ? t('et.action.edit') : t('et.action.view')}
                      </Link>
                      {canModify(item) && (
                        <>
                          <button className="button sm" disabled={busyId === item.id} onClick={() => void duplicate(item)} type="button">
                            {t('et.action.duplicate')}
                          </button>
                          <button className="button sm danger" disabled={busyId === item.id} onClick={() => void remove(item)} type="button">
                            {t('et.action.delete')}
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
