'use client'

import { useRouter } from 'next/navigation'
import React, { useContext, useId, useState } from 'react'

import { Button, Modal, toast, useConfig, useModal } from '@payloadcms/ui'
import { DrawerDepthContext, drawerZBase } from '@payloadcms/ui/elements/Drawer'

import { apiErrorMessage } from '@/lib/utils/apiError'

export type MergeOption = { code: string; id: string; status: 'draft' | 'published' | 'archived'; summary: string }

export type MergeLabels = {
  cancel: string
  confirm: string
  // 带来 {code} 的模板
  created: string
  empty: string
  failed: string
  heading: string
  merging: string
  none: string
  // 带 {code} 的模板
  pick: string
  submit: string
}

// 接口限制一次最多合并 6 个来源，这里已经算上当前版本
const MAX_EXTRA_SOURCES = 5

// 「合并其它版本」：勾选几个版本，与当前版本一起合并成一个新的草稿版本（重复的规则自动去重），随后打开新草稿。
// 来源版本保持不变。文案由服务端的父组件按后台语言传进来
export const MergeVersionsButton = ({
  currentCode,
  currentId,
  labels,
  versions,
}: {
  currentCode: string
  currentId: string
  labels: MergeLabels
  versions: MergeOption[]
}) => {
  const router = useRouter()
  const { config } = useConfig()
  const { closeModal, openModal } = useModal()
  const depth = useContext(DrawerDepthContext)
  const slug = `ab-merge-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const toggle = (id: string) =>
    setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : current.length >= MAX_EXTRA_SOURCES ? current : [...current, id]))

  const merge = async () => {
    if (picked.length === 0) {
      setError(labels.none)
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/rule-versions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceVersionIds: [currentId, ...picked] }),
      })
      const result = (await response.json().catch(() => null)) as { id?: string; versionCode?: string; message?: string } | null
      if (!response.ok || !result?.id) throw new Error(apiErrorMessage(result, labels.failed))
      closeModal(slug)
      toast.success(labels.created.replace('{code}', String(result.versionCode ?? '')))
      router.push(`${config.routes.admin}/collections/rule-versions/${encodeURIComponent(result.id)}`)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : labels.failed)
    } finally {
      setBusy(false)
    }
  }

  const none = versions.length === 0
  return (
    <span className="ab-confirm ab-confirm--compact">
      <Button
        buttonStyle="secondary"
        disabled={none}
        extraButtonProps={{ title: none ? labels.empty : undefined }}
        onClick={() => {
          setPicked([])
          setError('')
          openModal(slug)
        }}
        type="button"
      >
        {labels.submit}
      </Button>
      <Modal className="confirmation-modal ab-merge" closeOnBlur={false} slug={slug} style={{ zIndex: drawerZBase + depth }}>
        <div className="confirmation-modal__wrapper">
          <div className="confirmation-modal__content">
            <h1>{labels.heading}</h1>
            <p>{labels.pick.replace('{code}', currentCode)}</p>
            <ul className="ab-merge__list">
              {versions.map((version) => (
                <li key={version.id}>
                  <label>
                    <input checked={picked.includes(version.id)} onChange={() => toggle(version.id)} type="checkbox" />
                    <span className="mono">{version.code}</span>
                    <span className="ab-merge__meta">{version.summary}</span>
                  </label>
                </li>
              ))}
            </ul>
            {error && (
              <p className="ab-merge__error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="confirmation-modal__controls">
            <Button buttonStyle="secondary" disabled={busy} onClick={() => closeModal(slug)} size="large" type="button">
              {labels.cancel}
            </Button>
            <Button buttonStyle="primary" disabled={busy} onClick={() => void merge()} size="large" type="button">
              {busy ? labels.merging : labels.confirm}
            </Button>
          </div>
        </div>
      </Modal>
    </span>
  )
}
