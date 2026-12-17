'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { useT } from '@/i18n/I18nProvider'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

type ApiResult = { success?: boolean; message?: string }

// 原生 <dialog> 的开关：打开的状态变了，才去 showModal() / close()
const useDialogToggle = (ref: React.RefObject<HTMLDialogElement | null>, open: boolean) => {
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    else if (!open && dialog.open) dialog.close()
  }, [open, ref])
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback)

// 把重复物料合并到主物料（不经审批）。合并不能撤销：点按钮先弹确认框，写明会动哪两条、合并之后重复物料是停用而不是删除
export const MergeMaterialButton = ({
  primaryId,
  duplicateId,
  primaryCode,
  duplicateCode,
  label,
}: {
  primaryId: string
  duplicateId: string
  primaryCode: string
  duplicateCode: string
  label: string
}) => {
  const router = useRouter()
  const t = useT()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  useDialogToggle(dialogRef, confirmOpen)

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/materials/merge', {
        method: 'POST',
        headers: JSON_HEADERS,
        // 合并原因随操作人的界面语言：它是一条留痕说明，和评论、备注一样按操作人当时用的语言写
        body: JSON.stringify({ primaryId, duplicateId, reason: t('gov.mergeReason') }),
      })
      const body = (await res.json().catch(() => ({}))) as ApiResult
      if (!res.ok || !body.success) throw new Error(body.message || t('gov.err.mergeFailed'))
      setConfirmOpen(false)
      router.refresh()
    } catch (err) {
      setError(errorText(err, t('gov.err.mergeFailed')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        className="button sm"
        data-testid="gov-merge"
        disabled={busy}
        onClick={() => {
          setError('')
          setConfirmOpen(true)
        }}
        type="button"
      >
        {busy ? '…' : label}
      </button>
      <dialog className="rw-dialog" data-testid="gov-merge-dialog" onCancel={() => setConfirmOpen(false)} ref={dialogRef}>
        <div className="rw-dialog-form">
          <h3>{t('gov.mergeTitle')}</h3>
          <p>{t('gov.mergeDesc').replace('{primary}', primaryCode).replace('{duplicate}', duplicateCode)}</p>
          {error && (
            <p className="notif-error notif-error-bar" role="alert">
              {error}
            </p>
          )}
          <div className="rq-dialog-actions">
            <button className="button" onClick={() => setConfirmOpen(false)} type="button">
              {t('common.cancel')}
            </button>
            <button className="button primary" data-testid="gov-merge-confirm" disabled={busy} onClick={() => void run()} type="button">
              {t('gov.mergeConfirm')}
            </button>
          </div>
        </div>
      </dialog>
    </>
  )
}

// 审批物料变更申请：「通过」「驳回」。驳回要在对话框里写原因（申请人会看到）。
// 能不能批（「物料：维护」权限点、不是申请人自己）在页面上算好了才渲染这两个按钮；服务里还会再核对一遍
export const DecideChangeRequestButtons = ({ requestId }: { requestId: string }) => {
  const router = useRouter()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rejectOpen, setRejectOpen] = useState(false)
  const [note, setNote] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  useDialogToggle(dialogRef, rejectOpen)

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/materials/change-requests/${requestId}/decide`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      })
      const payload = (await res.json().catch(() => ({}))) as ApiResult
      if (!res.ok || !payload.success) throw new Error(payload.message || t('gov.err.actionFailed'))
      router.refresh()
      return true
    } catch (err) {
      setError(errorText(err, t('gov.err.actionFailed')))
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {/* 出错的原因显示两处：驳回的对话框开着时显示在对话框里（它是模态的，挡住了页面），其余时候显示在按钮旁 */}
      <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
        <button
          className="button sm primary"
          data-testid="cr-approve"
          disabled={busy}
          onClick={() => void post({ action: 'approve', note: '' })}
          type="button"
        >
          {t('gov.approve')}
        </button>
        <button
          className="button sm"
          data-testid="cr-reject"
          disabled={busy}
          onClick={() => {
            setNote('')
            setError('')
            setRejectOpen(true)
          }}
          type="button"
        >
          {t('gov.reject')}
        </button>
        {error && !rejectOpen && (
          <span className="cr-inline-error" role="alert">
            {error}
          </span>
        )}
      </span>
      <dialog className="rw-dialog" data-testid="cr-reject-dialog" onCancel={() => setRejectOpen(false)} onClose={() => setRejectOpen(false)} ref={dialogRef}>
        <div className="rw-dialog-form">
          <h3>{t('gov.rejectTitle')}</h3>
          <p className="muted">{t('gov.rejectDesc')}</p>
          <textarea
            aria-label={t('gov.rejectPrompt')}
            data-testid="cr-reject-note"
            maxLength={1000}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('gov.rejectPrompt')}
            rows={4}
            value={note}
          />
          {error && (
            <p className="notif-error notif-error-bar" role="alert">
              {error}
            </p>
          )}
          <div className="rq-dialog-actions">
            <button className="button" onClick={() => setRejectOpen(false)} type="button">
              {t('common.cancel')}
            </button>
            <button
              className="button primary"
              data-testid="cr-reject-submit"
              disabled={busy || !note.trim()}
              onClick={async () => {
                if (await post({ action: 'reject', note: note.trim() })) setRejectOpen(false)
              }}
              type="button"
            >
              {t('gov.rejectConfirm')}
            </button>
          </div>
        </div>
      </dialog>
    </>
  )
}
