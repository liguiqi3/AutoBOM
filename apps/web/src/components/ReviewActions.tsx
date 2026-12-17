'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { useLocale, useT } from '@/i18n/I18nProvider'
import type { ReviewAssignee, ReviewPriority, ReviewState } from '@/modules/review/client'

// 领取 / 释放 / 分派 / 分诊（平台蓝图 9.4）：复核队列页的每一行与 BOM 详情页共用。
// 判断都在服务端——权限点、数据范围、负责人的资格、状态（已完成、已被别人领取）；这里按当前账号能做什么显示入口，
// 把接口返回的原因原样显示出来，成功后刷新页面。分派与分诊用原生 <dialog>（渲染在顶层，不会被表格的滚动容器裁掉）

const priorities: ReviewPriority[] = ['normal', 'high', 'urgent']

const JSON_HEADERS = { 'Content-Type': 'application/json' }

// 接口要的是带时区的 ISO 时间：datetime-local 的值是浏览器本地时间，在这里转成 UTC
const toIso = (localValue: string) => (localValue ? new Date(localValue).toISOString() : '')

// datetime-local 的初值：把 ISO 时间换成浏览器本地时间的 YYYY-MM-DDTHH:mm
const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export const ReviewActions = ({
  bomFileId,
  state,
  currentUserId,
  canClaim,
  canAssign,
  canTriage,
  assignees = [],
}: {
  bomFileId: string
  state: ReviewState
  currentUserId: string
  canClaim: boolean
  canAssign: boolean
  canTriage: boolean
  // 这个客户名下可以被分派的人；只有有「复核：分派」权限点时才需要传
  assignees?: ReviewAssignee[]
}) => {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 当前打开的是哪个对话框（报错显示在对话框里；没打开时显示在按钮下方）
  const [openDialog, setOpenDialog] = useState<'assign' | 'triage' | null>(null)
  const assignDialog = useRef<HTMLDialogElement>(null)
  const triageDialog = useRef<HTMLDialogElement>(null)

  const completed = Boolean(state.completedAt)
  const mine = Boolean(state.assigneeId) && state.assigneeId === currentUserId
  const claimUrl = `/api/bom/${bomFileId}/review-claim`

  const submit = async (url: string, init: RequestInit, dialog?: { close: () => void } | null) => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url, init)
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('bom.actionFailed'))
      dialog?.close()
      router.refresh()
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : t('bom.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const claim = () => submit(claimUrl, { method: 'POST', headers: JSON_HEADERS, body: '{}' })

  // 释放自己领取的不用确认（再点一次领取就回来了）；替别人释放会让对方的工作突然回到队列，先确认
  const release = () => {
    if (!mine && !window.confirm(t('rq.action.confirmRelease').replace('{name}', state.assigneeName))) return
    submit(claimUrl, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ release: true }) })
  }

  const assign = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const assigneeId = String(new FormData(event.currentTarget).get('assigneeId') || '')
    if (assigneeId) submit(claimUrl, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ assigneeId }) }, assignDialog.current)
  }

  const triage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const dueAt = toIso(String(form.get('dueAt') || ''))
    // 没填截止时间、也没勾「清掉」时不传这一项：接口把缺省当作保持不变
    const body = {
      priority: String(form.get('priority')),
      ...(form.get('clearDue') ? { dueAt: null } : dueAt ? { dueAt } : {}),
      projectName: String(form.get('projectName') || '').trim() || null,
    }
    submit(`/api/bom/${bomFileId}/review-triage`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body) }, triageDialog.current)
  }

  const roleOf = (assignee: ReviewAssignee) => (locale === 'zh' ? assignee.roleName : assignee.roleNameEn || assignee.roleName)

  return (
    <span className="rq-actions">
      {!completed && canClaim && !state.assigneeId && (
        <button className="button sm" disabled={busy} onClick={claim} type="button">
          {t('rq.action.claim')}
        </button>
      )}
      {!completed && state.assigneeId && (mine ? canClaim : canAssign) && (
        <button className="button sm" disabled={busy} onClick={release} title={mine ? undefined : t('rq.action.releaseOther').replace('{name}', state.assigneeName)} type="button">
          {t('rq.action.release')}
        </button>
      )}

      {!completed && canAssign && (
        <>
          <button
            className="button sm"
            disabled={busy || assignees.length === 0}
            onClick={() => {
              setOpenDialog('assign')
              assignDialog.current?.showModal()
            }}
            title={assignees.length === 0 ? t('rq.action.noAssignees') : t('rq.action.assign')}
            type="button"
          >
            {t('rq.action.assign')}
          </button>
          <dialog className="rq-dialog" onClose={() => {
            setOpenDialog(null)
            setError('')
          }} ref={assignDialog}>
            <form onSubmit={assign}>
              <h3>{t('rq.action.assignTitle')}</h3>
              <p className="muted">{t('rq.action.assignHint')}</p>
              <div className="field">
                <label htmlFor={`rq-assignee-${bomFileId}`}>{t('rq.col.assignee')}</label>
                <select defaultValue="" id={`rq-assignee-${bomFileId}`} name="assigneeId" required>
                  <option disabled value="">
                    {t('rq.action.pickAssignee')}
                  </option>
                  {assignees
                    .filter((assignee) => assignee.id !== state.assigneeId)
                    .map((assignee) => (
                      <option key={assignee.id} value={assignee.id}>
                        {assignee.name}
                        {roleOf(assignee) ? ` · ${roleOf(assignee)}` : ''}
                      </option>
                    ))}
                </select>
              </div>
              {error && (
                <p className="rq-error" role="alert">
                  {error}
                </p>
              )}
              <div className="rq-dialog-actions">
                <button onClick={() => assignDialog.current?.close()} type="button">
                  {t('common.cancel')}
                </button>
                <button className="primary" disabled={busy} type="submit">
                  {t('rq.action.assign')}
                </button>
              </div>
            </form>
          </dialog>
        </>
      )}

      {canTriage && (
        <>
          <button className="button sm" disabled={busy} onClick={() => {
            setOpenDialog('triage')
            triageDialog.current?.showModal()
          }} type="button">
            {t('rq.action.triage')}
          </button>
          <dialog className="rq-dialog" onClose={() => {
            setOpenDialog(null)
            setError('')
          }} ref={triageDialog}>
            <form onSubmit={triage}>
              <h3>{t('rq.triage.title')}</h3>
              <div className="field">
                <label htmlFor={`rq-priority-${bomFileId}`}>{t('regex.col.priority')}</label>
                <select defaultValue={state.priority} id={`rq-priority-${bomFileId}`} name="priority">
                  {priorities.map((priority) => (
                    <option key={priority} value={priority}>
                      {t(`status.${priority}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`rq-due-${bomFileId}`}>{t('rq.col.due')}</label>
                <input defaultValue={toLocalInput(state.dueAt)} id={`rq-due-${bomFileId}`} name="dueAt" type="datetime-local" />
                <span className="muted">{t('rq.triage.dueHint')}</span>
              </div>
              <label className="inline-check">
                <input name="clearDue" type="checkbox" />
                <span>{t('rq.triage.clearDue')}</span>
              </label>
              <div className="field">
                <label htmlFor={`rq-project-${bomFileId}`}>{t('rq.col.project')}</label>
                <input defaultValue={state.projectName} id={`rq-project-${bomFileId}`} maxLength={100} name="projectName" />
              </div>
              {error && (
                <p className="rq-error" role="alert">
                  {error}
                </p>
              )}
              <div className="rq-dialog-actions">
                <button onClick={() => triageDialog.current?.close()} type="button">
                  {t('common.cancel')}
                </button>
                <button className="primary" disabled={busy} type="submit">
                  {t('common.save')}
                </button>
              </div>
            </form>
          </dialog>
        </>
      )}

      {error && openDialog === null && (
        <span className="rq-error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}
