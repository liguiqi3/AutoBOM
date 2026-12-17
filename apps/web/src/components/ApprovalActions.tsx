'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { StatusBadge } from '@/components/StatusBadge'
import type { ApprovalView } from '@/modules/review/client'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

// 四眼审批的操作条（平台蓝图 9.4、阶段 3-5）：审批状态、经过（谁申请、谁通过或驳回、原因）与三个动作——
// 申请审批（复核完成之后）、通过、驳回（驳回要在对话框里写原因）。客户不要求审批的 BOM 不渲染。
// 申请与审批的权限点、数据范围、「不是申请人、没参与过复核」都在服务里核对；这里只按服务给的可操作性显示按钮，
// 不能审批时把原因显示出来。动作成功后刷新服务端组件
export const ApprovalActions = ({ bomFileId, approval }: { bomFileId: string; approval: ApprovalView }) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rejectOpen, setRejectOpen] = useState(false)
  const [note, setNote] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (rejectOpen && !dialog.open) dialog.showModal()
    else if (!rejectOpen && dialog.open) dialog.close()
  }, [rejectOpen])

  if (!approval.required) return null

  const post = async (body: Record<string, unknown>, failure: string) => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFileId}/review-approval`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
      const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string }
      if (!response.ok) throw new Error(payload.message || payload.error || `HTTP ${response.status}`)
      router.refresh()
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : failure)
      return false
    } finally {
      setBusy(false)
    }
  }

  const statusKey = `approval_${approval.status === 'not_required' ? 'needed' : approval.status}`
  const requestedAt = approval.requestedAt ? formatDateTime(approval.requestedAt, locale) : ''
  const decidedAt = approval.decidedAt ? formatDateTime(approval.decidedAt, locale) : ''
  const history =
    approval.status === 'pending'
      ? t('ap.pendingHistory').replace('{name}', approval.requestedByName).replace('{time}', requestedAt)
      : approval.status === 'approved'
        ? t('ap.approvedHistory').replace('{name}', approval.decidedByName).replace('{time}', decidedAt)
        : approval.status === 'rejected'
          ? t('ap.rejectedHistory').replace('{name}', approval.decidedByName).replace('{time}', decidedAt).replace('{note}', approval.note)
          : approval.exportBlocked
            ? t('ap.neededHistory')
            : ''

  return (
    <div className="ap-bar" data-testid="approval-bar" data-status={approval.status}>
      <StatusBadge value={statusKey} />
      <span className="ap-history">
        {history}
        {approval.note && approval.status === 'approved' ? ` ${approval.note}` : ''}
      </span>
      {approval.canRequest && (
        <button className="button sm" disabled={busy} onClick={() => void post({ action: 'request' }, t('ap.actionFailed'))} type="button" data-testid="approval-request">
          {t('ap.request')}
        </button>
      )}
      {approval.canDecide && (
        <>
          <button className="button sm primary" disabled={busy} onClick={() => void post({ action: 'approve' }, t('ap.actionFailed'))} type="button" data-testid="approval-approve">
            {t('ap.approve')}
          </button>
          <button
            className="button sm"
            disabled={busy}
            onClick={() => {
              setNote('')
              setRejectOpen(true)
            }}
            type="button"
            data-testid="approval-reject"
          >
            {t('ap.reject')}
          </button>
        </>
      )}
      {!approval.canDecide && approval.status === 'pending' && approval.decideBlocked && <span className="muted ap-blocked">{approval.decideBlocked}</span>}
      {error && (
        <span className="ap-error" role="alert">
          {error}
        </span>
      )}
      <dialog className="rw-dialog" onClose={() => setRejectOpen(false)} ref={dialogRef}>
        <h3>{t('ap.rejectTitle')}</h3>
        <p className="muted">{t('ap.rejectDesc')}</p>
        <textarea rows={4} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} placeholder={t('ap.rejectPlaceholder')} data-testid="approval-reject-note" />
        {error && (
          <p className="notif-error notif-error-bar" role="alert">
            {error}
          </p>
        )}
        <div className="rq-dialog-actions">
          <button className="button" type="button" onClick={() => setRejectOpen(false)}>
            {t('rw.close')}
          </button>
          <button
            className="button primary"
            disabled={busy || !note.trim()}
            type="button"
            data-testid="approval-reject-submit"
            onClick={async () => {
              if (await post({ action: 'reject', note: note.trim() }, t('ap.actionFailed'))) setRejectOpen(false)
            }}
          >
            {t('ap.rejectConfirm')}
          </button>
        </div>
      </dialog>
    </div>
  )
}
