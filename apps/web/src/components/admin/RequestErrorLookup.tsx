'use client'

import Link from 'next/link'
import React, { useState } from 'react'

import { formatDateTime } from '@/lib/utils/datetime'

import { useAdminLocale } from './useAdminLocale'

// 运维台的「按追踪号查接口错误」（清单第 141 节）：输入响应里的追踪号，从 GET /api/admin/request-errors 取那一条记录。
// 最近几条由运维台的服务端组件另查另画（OpsView）。看到的原因与调用栈是落库之前脱敏过的样子，只有管理员读得到

export type RequestErrorRecordView = {
  id: string
  requestId: string
  method: string | null
  path: string | null
  status: number | null
  errorName: string | null
  errorMessage: string | null
  errorCode: string | null
  stack: string | null
  userId: string | null
  appVersion: string | null
  createdAt: string
}

type Found = { record: RequestErrorRecordView; accountLabel: string | null }

const TRACKING_ID = /^[0-9A-F]{12}$/

export const RequestErrorLookup = () => {
  const { locale, t } = useAdminLocale()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  const [note, setNote] = useState<'invalid' | 'empty' | 'failed' | null>(null)

  const lookUp = async () => {
    const requestId = value.trim().toUpperCase()
    setFound(null)
    if (!TRACKING_ID.test(requestId)) {
      setNote('invalid')
      return
    }
    setBusy(true)
    setNote(null)
    try {
      const response = await fetch(`/api/admin/request-errors?requestId=${encodeURIComponent(requestId)}`, {
        headers: { 'Content-Type': 'application/json' },
      })
      const body = (await response.json().catch(() => ({}))) as { record?: RequestErrorRecordView | null; accountLabel?: string | null }
      if (!response.ok || typeof body.record !== 'object') {
        setNote('failed')
        return
      }
      if (body.record) setFound({ record: body.record, accountLabel: body.accountLabel ?? null })
      else setNote('empty')
    } catch {
      setNote('failed')
    } finally {
      setBusy(false)
    }
  }

  const notRecorded = t('adm.ops.requestErrorsNotRecorded')
  const record = found?.record
  const errorText = record ? [record.errorName, record.errorMessage].filter(Boolean).join(': ') || record.errorCode || notRecorded : ''

  return (
    <div className="ab-lookup" data-testid="request-error-lookup">
      <form
        className="ab-lookup__form"
        onSubmit={(event) => {
          event.preventDefault()
          void lookUp()
        }}
      >
        <label className="ab-lookup__field">
          <span>{t('adm.ops.requestErrorsTrackingId')}</span>
          <input
            autoCapitalize="characters"
            autoComplete="off"
            className="ab-lookup__input mono"
            data-testid="request-error-input"
            maxLength={32}
            onChange={(event) => setValue(event.target.value)}
            placeholder={t('adm.ops.requestErrorsPlaceholder')}
            spellCheck={false}
            value={value}
          />
        </label>
        <button
          className="ab-toolbar__button ab-toolbar__button--primary ab-lookup__submit"
          data-testid="request-error-submit"
          disabled={busy || value.trim() === ''}
          type="submit"
        >
          {busy ? t('common.busy') : t('adm.ops.requestErrorsSearch')}
        </button>
        <Link className="ab__link" data-testid="request-error-all" href="/admin/collections/request-errors">
          {t('adm.ops.requestErrorsAll')}
        </Link>
      </form>

      {note === 'invalid' && (
        <p className="ab__error" data-testid="request-error-invalid">
          {t('adm.ops.requestErrorsInvalid')}
        </p>
      )}
      {note === 'empty' && (
        <p className="ab__muted" data-testid="request-error-empty">
          {t('adm.ops.requestErrorsEmpty')}
        </p>
      )}
      {note === 'failed' && (
        <p className="ab__error" data-testid="request-error-failed">
          {t('adm.ops.requestErrorsLookupFailed')}
        </p>
      )}

      {record && (
        <div className="ab-lookup__result" data-testid="request-error-record">
          <dl className="ab__facts">
            <div className="ab__fact">
              <dt>{t('field.time')}</dt>
              <dd>{formatDateTime(record.createdAt, locale)}</dd>
            </div>
            <div className="ab__fact">
              <dt>{t('adm.ops.requestErrorsTrackingId')}</dt>
              <dd className="mono">{record.requestId}</dd>
            </div>
            <div className="ab__fact">
              <dt>{t('adm.ops.requestErrorsEndpoint')}</dt>
              <dd className="mono">{record.method && record.path ? `${record.method} ${record.path}` : notRecorded}</dd>
            </div>
            <div className="ab__fact">
              <dt>{t('adm.ops.requestErrorsStatus')}</dt>
              <dd className="mono">{record.status ?? '—'}</dd>
            </div>
            <div className="ab__fact">
              <dt>{t('adm.ops.requestErrorsAccount')}</dt>
              <dd>
                {found?.accountLabel ?? (record.userId ? (
                  <Link className="ab__link mono" href={`/admin/collections/users/${record.userId}`}>
                    {record.userId}
                  </Link>
                ) : (
                  t('adm.ops.requestErrorsNoAccount')
                ))}
              </dd>
            </div>
            <div className="ab__fact">
              <dt>{t('adm.ops.requestErrorsVersion')}</dt>
              <dd className="mono">{record.appVersion ?? '—'}</dd>
            </div>
            <div className="ab__fact ab-lookup__error">
              <dt>{t('adm.ops.requestErrorsError')}</dt>
              <dd>
                {errorText}
                {record.errorCode && record.errorMessage ? ` (${record.errorCode})` : ''}
              </dd>
            </div>
          </dl>
          {record.stack && (
            <div className="ab-lookup__stack">
              <div className="ab__muted ab-lookup__stack-title">{t('adm.ops.requestErrorsStack')}</div>
              <pre className="ab-lookup__pre mono" data-testid="request-error-stack">
                {record.stack}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
