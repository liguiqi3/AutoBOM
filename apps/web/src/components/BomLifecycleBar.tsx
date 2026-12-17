'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'
import type { BomDerivationKind, BomLifecycleAction, BomLifecycleView } from '@/modules/bom/client'

type SourceBomLink = { id: string; versionLabel: string }

export const BomLifecycleBar = ({
  bomFileId,
  initial,
  derivationKind = 'upload',
  sourceBoms = [],
}: {
  bomFileId: string
  initial: BomLifecycleView
  derivationKind?: BomDerivationKind
  sourceBoms?: SourceBomLink[]
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  const [view, setView] = useState<BomLifecycleView>(initial)
  const [busy, setBusy] = useState<BomLifecycleAction | null>(null)
  const [pendingNoteAction, setPendingNoteAction] = useState<BomLifecycleAction | null>(null)
  const [note, setNote] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [error, setError] = useState('')

  const execute = async (action: BomLifecycleAction, noteText = '') => {
    setBusy(action)
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFileId}/lifecycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: noteText || undefined }),
      })
      const result = (await response.json().catch(() => ({}))) as Partial<BomLifecycleView> & { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('lc.failed'))
      setView({
        lifecycleStatus: result.lifecycleStatus ?? view.lifecycleStatus,
        frozen: result.frozen ?? view.frozen,
        stage: result.stage ?? view.stage,
        lockReason: result.lockReason ?? null,
        frozenAt: result.frozenAt ?? null,
        frozenByName: result.frozenByName ?? '',
        deliveredAt: result.deliveredAt ?? null,
        deliveredByName: result.deliveredByName ?? '',
        archivedAt: result.archivedAt ?? null,
        archivedByName: result.archivedByName ?? '',
        availableActions: result.availableActions ?? [],
        canTransition: result.canTransition ?? view.canTransition,
        transitions: result.transitions ?? view.transitions,
      })
      setPendingNoteAction(null)
      setNote('')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('lc.failed'))
    } finally {
      setBusy(null)
    }
  }

  const triggerAction = (action: BomLifecycleAction) => {
    if (action === 'reopen_delivery') {
      setPendingNoteAction(action)
      setNote('')
      setError('')
      return
    }
    void execute(action)
  }

  const labelStage = (stage: string) => {
    const key = `status.${stage}`
    const translated = t(key)
    return translated === key ? stage : translated
  }

  return (
    <div
      className="panel"
      data-locked={view.lockReason ? 'true' : 'false'}
      data-stage={view.stage}
      data-testid="bom-lifecycle-bar"
      style={{ marginBottom: 12, padding: '10px 14px' }}
    >
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            {t('lc.stage')}
          </span>
          <span data-testid="lc-stage-badge">
            <StatusBadge value={view.stage} />
          </span>
          {view.frozen && (
            <span data-testid="lc-frozen-badge">
              <StatusBadge value="frozen" />
            </span>
          )}
          {view.deliveredAt && (
            <span className="muted" style={{ fontSize: 12 }}>
              {view.deliveredByName ? `${view.deliveredByName} · ` : ''}
              {formatDateTime(view.deliveredAt, locale)}
            </span>
          )}
          {derivationKind !== 'upload' && sourceBoms.length > 0 && (
            <span data-testid="lc-provenance" style={{ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', fontSize: 12, gap: 6 }}>
              <span className="muted">{t(derivationKind === 'merge' ? 'lc.derived.merge' : 'lc.derived.split')}：</span>
              {sourceBoms.map((src, idx) => (
                <span key={src.id}>
                  <Link href={`/bom/${src.id}`}>{src.versionLabel}</Link>
                  {idx < sourceBoms.length - 1 ? '、' : ''}
                </span>
              ))}
            </span>
          )}
        </div>

        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {view.canTransition &&
            view.availableActions.map((action) => (
              <button
                className={`button${action === 'deliver' ? ' primary' : ''}`}
                data-testid={`lc-action-${action}`}
                disabled={busy !== null}
                key={action}
                onClick={() => triggerAction(action)}
                type="button"
              >
                {busy === action ? t('common.busy') : t(`lc.action.${action}`)}
              </button>
            ))}
          <button
            className="button"
            data-testid="lc-history-toggle"
            onClick={() => setShowHistory((prev) => !prev)}
            type="button"
          >
            {t('lc.history')} ({view.transitions.length})
          </button>
        </div>
      </div>

      {view.lockReason && (
        <div
          data-testid="lc-locked-banner"
          style={{
            background: 'var(--warn-soft, rgba(180, 120, 0, 0.08))',
            border: '1px solid var(--warn)',
            borderRadius: 'var(--radius)',
            color: 'var(--warn)',
            fontSize: 12,
            marginTop: 8,
            padding: '6px 10px',
          }}
        >
          {t('lc.lockedBanner')}
        </div>
      )}

      {pendingNoteAction && (
        <div data-testid="lc-note-box" style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <input
            aria-label={t('lc.notePlaceholder')}
            data-testid="lc-note-input"
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('lc.notePlaceholder')}
            style={{ flex: '1 1 260px' }}
            value={note}
          />
          <button
            className="button primary"
            data-testid="lc-note-confirm"
            disabled={busy !== null}
            onClick={() => void execute(pendingNoteAction, note)}
            type="button"
          >
            {busy ? t('common.busy') : t('lc.confirm')}
          </button>
          <button
            className="button"
            disabled={busy !== null}
            onClick={() => {
              setPendingNoteAction(null)
              setNote('')
            }}
            type="button"
          >
            {t('common.cancel')}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 550, marginTop: 8 }}>
          {error}
        </div>
      )}

      {showHistory && (
        <div data-testid="lc-history" style={{ borderTop: '1px solid var(--line)', marginTop: 10, paddingTop: 8 }}>
          {view.transitions.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>
              {t('lc.emptyHistory')}
            </div>
          ) : (
            <ResizableTable storageKey="bom.detail.lifecycle">
              <table>
                <thead>
                  <tr>
                    <th>{t('field.actions')}</th>
                    <th>{t('lc.stage')}</th>
                    <th>{t('field.actor')}</th>
                    <th>{t('prj.col.notes')}</th>
                    <th>{t('field.time')}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.transitions.map((tr) => (
                    <tr key={tr.id}>
                      <td>{t(`lc.action.${tr.action}`)}</td>
                      <td>
                        {tr.fromStage !== tr.toStage
                          ? `${labelStage(tr.fromStage)} → ${labelStage(tr.toStage)}`
                          : labelStage(tr.toStage)}
                      </td>
                      <td>{tr.actorName}</td>
                      <td>{tr.note || '—'}</td>
                      <td className="mono-num">{formatDateTime(tr.transitionedAt, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResizableTable>
          )}
        </div>
      )}
    </div>
  )
}
