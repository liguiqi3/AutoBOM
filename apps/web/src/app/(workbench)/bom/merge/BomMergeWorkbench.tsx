'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'
import type { MergeBomsResult } from '@/modules/bom/client'

export type MergeBomOption = {
  id: string
  versionLabel: string
  customerId: string
  customerName: string
  projectName: string
  rowCount: number
  parseStatus: string
  lifecycleStatus: 'active' | 'delivered' | 'archived'
  frozen: boolean
  createdAt: string
}

export const BomMergeWorkbench = ({
  customers,
  boms,
  projects,
  initialCustomerId = '',
  initialBomId = '',
}: {
  customers: Array<{ id: string; name: string }>
  boms: MergeBomOption[]
  projects: Array<{ id: string; name: string; customerId: string }>
  initialCustomerId?: string
  initialBomId?: string
}) => {
  const t = useT()
  const locale = useLocale()
  const initialBom = boms.find((b) => b.id === initialBomId)
  const resolvedCustomer = initialCustomerId || initialBom?.customerId || customers[0]?.id || ''

  const [customerId, setCustomerId] = useState(resolvedCustomer)
  const [selectedIds, setSelectedIds] = useState<string[]>(initialBom && initialBom.customerId === resolvedCustomer ? [initialBom.id] : [])
  const [versionLabel, setVersionLabel] = useState('')
  const [projectId, setProjectId] = useState('')
  const [notes, setNotes] = useState('')
  const [runMatching, setRunMatching] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<MergeBomsResult | null>(null)

  const customerBoms = useMemo(() => boms.filter((b) => b.customerId === customerId), [boms, customerId])
  const customerProjects = useMemo(() => projects.filter((p) => p.customerId === customerId), [projects, customerId])
  const selectedRows = useMemo(
    () => customerBoms.filter((b) => selectedIds.includes(b.id)).reduce((sum, b) => sum + b.rowCount, 0),
    [customerBoms, selectedIds],
  )

  const changeCustomer = (nextCustomerId: string) => {
    setCustomerId(nextCustomerId)
    setSelectedIds([])
    setProjectId('')
    setCreated(null)
    setError('')
  }

  const toggleBom = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setCreated(null)
    try {
      const response = await fetch('/api/bom/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceBomIds: selectedIds,
          versionLabel,
          projectId: projectId || null,
          notes: notes || undefined,
          runMatching,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as Partial<MergeBomsResult> & { success?: boolean; message?: string }
      if (!response.ok || !result.success || !result.bomFileId) {
        throw new Error(result.message || t('merge.failed'))
      }
      setCreated({
        bomFileId: result.bomFileId,
        versionLabel: result.versionLabel || versionLabel,
        customerId: result.customerId || customerId,
        rowCount: result.rowCount || selectedRows,
        sourceBomIds: result.sourceBomIds || selectedIds,
        matchingQueued: Boolean(result.matchingQueued),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('merge.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="panel" style={{ marginBottom: 14, padding: 14 }}>
        <div className="filters" style={{ alignItems: 'flex-end', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 220 }}>
            <span className="muted" style={{ fontSize: 12 }}>{t('merge.customer')}</span>
            <select
              data-testid="merge-customer"
              onChange={(event) => changeCustomer(event.target.value)}
              value={customerId}
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flex: '1 1 240px', flexDirection: 'column', gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>{t('merge.label')}</span>
            <input
              data-testid="merge-label"
              onChange={(event) => setVersionLabel(event.target.value)}
              placeholder={t('merge.labelPlaceholder')}
              required
              value={versionLabel}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 180 }}>
            <span className="muted" style={{ fontSize: 12 }}>{t('merge.project')}</span>
            <select
              data-testid="merge-project"
              onChange={(event) => setProjectId(event.target.value)}
              value={projectId}
            >
              <option value="">{t('merge.projectNone')}</option>
              {customerProjects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        </div>

        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 12 }}>
          <input
            aria-label={t('merge.notes')}
            data-testid="merge-notes"
            onChange={(event) => setNotes(event.target.value)}
            placeholder={t('merge.notes')}
            style={{ flex: '1 1 280px' }}
            value={notes}
          />
          <label style={{ alignItems: 'center', display: 'inline-flex', fontSize: 13, gap: 6 }}>
            <input
              checked={runMatching}
              data-testid="merge-run-matching"
              onChange={(event) => setRunMatching(event.target.checked)}
              type="checkbox"
            />
            {t('merge.runMatching')}
          </label>
          <span className="muted" data-testid="merge-selected-summary" style={{ fontSize: 13 }}>
            {t('merge.selectedSummary').replace('{n}', String(selectedIds.length)).replace('{rows}', String(selectedRows))}
          </span>
          <button
            className="button primary"
            data-testid="merge-submit"
            disabled={busy || selectedIds.length < 2 || !versionLabel.trim()}
            type="submit"
          >
            {busy ? t('common.busy') : t('merge.submit')}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 'var(--radius)', color: 'var(--danger)', fontSize: 13, marginBottom: 12, padding: '8px 12px' }}>
          {error}
        </div>
      )}

      {created && (
        <div
          data-testid="merge-result-banner"
          style={{
            alignItems: 'center',
            background: 'var(--ok-soft, rgba(20, 140, 80, 0.08))',
            border: '1px solid var(--ok)',
            borderRadius: 'var(--radius)',
            display: 'flex',
            gap: 12,
            justifyContent: 'space-between',
            marginBottom: 12,
            padding: '10px 14px',
          }}
        >
          <span>{countText(locale, 'merge.done', created.rowCount)}</span>
          <Link className="button primary" data-testid="merge-result-link" href={`/bom/${created.bomFileId}`}>
            {t('merge.openResult')} →
          </Link>
        </div>
      )}

      <div className="panel" style={{ padding: 14 }}>
        <div style={{ fontWeight: 600, marginBottom: 10 }}>{t('merge.selectSources')}</div>
        {customerBoms.length === 0 ? (
          <div className="empty-state">{t('merge.empty')}</div>
        ) : (
          <ResizableTable storageKey="bom.merge.sources" testId="merge-bom-list">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 36 }} />
                  <th>{t('run.col.bom')}</th>
                  <th>{t('field.rows')}</th>
                  <th>{t('field.status')}</th>
                  <th>{t('rq.col.project')}</th>
                  <th>{t('field.createdAt')}</th>
                </tr>
              </thead>
              <tbody>
                {customerBoms.map((bom) => {
                  const checked = selectedIds.includes(bom.id)
                  return (
                    <tr key={bom.id} data-bom-id={bom.id}>
                      <td>
                        <input
                          aria-label={bom.versionLabel}
                          checked={checked}
                          data-testid={`merge-check-${bom.id}`}
                          onChange={() => toggleBom(bom.id)}
                          type="checkbox"
                        />
                      </td>
                      <td>
                        <Link href={`/bom/${bom.id}`}>{bom.versionLabel}</Link>
                      </td>
                      <td className="mono-num">{bom.rowCount}</td>
                      <td>
                        <StatusBadge value={bom.parseStatus} />
                        {bom.lifecycleStatus !== 'active' && (
                          <span style={{ marginLeft: 4 }}>
                            <StatusBadge value={bom.lifecycleStatus} />
                          </span>
                        )}
                        {bom.frozen && (
                          <span style={{ marginLeft: 4 }}>
                            <StatusBadge value="frozen" />
                          </span>
                        )}
                      </td>
                      <td>{bom.projectName || '—'}</td>
                      <td className="mono-num">{formatDateTime(bom.createdAt, locale)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        )}
      </div>
    </form>
  )
}
