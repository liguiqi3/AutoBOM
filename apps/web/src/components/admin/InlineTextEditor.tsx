'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { useAuth } from '@payloadcms/ui'

import { can } from '@/lib/access/policy'

import { useAdminLocale } from './useAdminLocale'

// 行内编辑：点铅笔进入编辑，回车或点勾保存，Esc 或点叉取消。保存走 Payload 的 REST（PATCH），
// 校验与业务规则都在集合那一层；成功后刷新列表拿到新值，失败把接口给的原因显示在单元格下方。
// 这里只决定显不显示铅笔，真正的权限在接口那一层把关
export const InlineTextEditor = ({
  collectionSlug,
  docId,
  emptyLabel,
  extra,
  field,
  href,
  maxLength,
  mono = false,
  value,
}: {
  collectionSlug: string
  docId: string
  // 值为空时显示的文字（例如「未指定」），由服务端按后台语言传进来
  emptyLabel?: string
  // 本次写入之外必须一起提交的字段：真值表改类别、封装时要带上位号，服务端才会重建签名
  extra?: Record<string, unknown>
  field: string
  // 进入整页编辑的地址；只在标题列有
  href?: string | null
  maxLength?: number
  mono?: boolean
  value: string
}) => {
  const { user } = useAuth()
  const router = useRouter()
  const { t } = useAdminLocale()
  const canEdit = can(user, 'rules.write')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  const start = () => {
    setDraft(value)
    setError('')
    setEditing(true)
  }

  const cancel = () => {
    if (saving) return
    setEditing(false)
    setError('')
  }

  const save = async () => {
    const next = draft.trim()
    if (saving) return
    if (next === value) {
      setEditing(false)
      return
    }
    setSaving(true)
    setError('')
    try {
      const response = await fetch(`/api/${collectionSlug}/${docId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...extra, [field]: next }),
      })
      if (!response.ok) {
        // Payload 的 REST 把校验与钩子给出的原因放在 errors 里，取第一条显示
        const result = (await response.json().catch(() => null)) as { errors?: { message?: string }[]; message?: string } | null
        throw new Error(result?.errors?.[0]?.message || result?.message || t('truth.saveFailed'))
      }
      setEditing(false)
      router.refresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : t('truth.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const display = value || <span className="ab-inline__empty">{emptyLabel ?? '—'}</span>

  return (
    <span className={`ab-inline${mono ? ' ab-inline--mono' : ''}${editing ? ' ab-inline--editing' : ''}`}>
      {editing ? (
        <>
          <span className="ab-inline__edit">
            <input
              aria-label={t('common.edit')}
              disabled={saving}
              maxLength={maxLength}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void save()
                if (event.key === 'Escape') cancel()
              }}
              ref={inputRef}
              value={draft}
            />
            <button className="ab-inline__button ab-inline__button--ok" disabled={saving} onClick={() => void save()} title={t('common.save')} type="button">
              ✓
            </button>
            <button className="ab-inline__button" disabled={saving} onClick={cancel} title={t('common.cancel')} type="button">
              ✕
            </button>
          </span>
          {error && (
            <span className="ab-inline__error" role="alert">
              {error}
            </span>
          )}
        </>
      ) : (
        <>
          {href ? (
            <Link className="ab-inline__value" href={href}>
              {display}
            </Link>
          ) : (
            <span className="ab-inline__value">{display}</span>
          )}
          {canEdit && (
            <button
              aria-label={`${t('common.edit')}：${value}`}
              className="ab-inline__start"
              onClick={start}
              title={t('common.edit')}
              type="button"
            >
              <svg aria-hidden="true" fill="none" height="12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="12">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </button>
          )}
        </>
      )}
    </span>
  )
}
