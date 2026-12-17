'use client'

import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

import { useAuth } from '@payloadcms/ui'

import { can } from '@/lib/access/policy'
import { apiErrorMessage } from '@/lib/utils/apiError'

import { useAdminLocale } from './useAdminLocale'

// 列表里的「启用」开关：点一下直接保存，不用进编辑页。保存走 Payload 的 REST，
// 已发布/已归档版本里的算子会被访问控制拒绝，原因显示在开关的提示里
export const EnabledToggle = ({
  collectionSlug,
  docId,
  value,
}: {
  collectionSlug: string
  docId: string
  value: boolean
}) => {
  const { user } = useAuth()
  const router = useRouter()
  const { t } = useAdminLocale()
  const [current, setCurrent] = useState(value)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const canEdit = can(user, 'rules.write')

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch(`/api/${collectionSlug}/${docId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !current }),
      })
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as unknown
        throw new Error(apiErrorMessage(result, t('adm.regex.toggleFailed')))
      }
      setCurrent(!current)
      router.refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('adm.regex.toggleFailed'))
    } finally {
      setBusy(false)
    }
  }

  const label = current ? t('adm.regex.toggleOn') : t('adm.regex.toggleOff')
  return (
    <span className="ab-toggle-wrap" title={message || undefined}>
      <button
        aria-checked={current}
        aria-label={label}
        className={`ab-toggle${current ? ' ab-toggle--on' : ''}`}
        disabled={!canEdit || busy}
        onClick={() => void toggle()}
        role="switch"
        type="button"
      >
        <span className="ab-toggle__knob" />
      </button>
      {message && (
        <span className="ab-toggle__error" role="alert">
          {message}
        </span>
      )}
    </span>
  )
}
