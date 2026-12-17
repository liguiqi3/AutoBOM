'use client'

import { useRouter } from 'next/navigation'
import React, { useContext, useId, useState } from 'react'

import { Button, ConfirmationModal, Modal, toast, useModal } from '@payloadcms/ui'
import { DrawerDepthContext, drawerZBase } from '@payloadcms/ui/elements/Drawer'

export type ConfirmActionLabels = {
  submit: string
  submitting: string
  heading: string
  body: string
  confirm: string
  cancel: string
  success: string
}

// 有一步没过、仍要继续时（仿真门槛没过、确有把握要越过）：确认框里说清楚拦在哪里，并要求写明原因，原因随请求交给服务端记审计
export type ConfirmOverride = {
  blockedMessage: string
  reasonLabel: string
  reasonPlaceholder: string
  requiredMessage: string
  minLength: number
  maxLength: number
}

// 重要或不可逆的操作（发布、归档、复制为新草稿……）：点一下先弹确认框说清楚要做什么，确认后才发请求。
// 文案由服务端的父组件按后台语言传进来。成功后提示并刷新页面拿到新状态；失败把接口给的原因告诉用户。
// compact：用在工具条这类放不下说明文字的地方——不可用的原因挪到按钮的悬停提示里，失败原因用消息条提示。
// 按钮用 Payload 自己的 Button 组件：外观与后台其它按钮一致（Payload 的样式类名是 btn--style-*，不是 btn--primary）
export const ConfirmActionButton = ({
  buttonStyle = 'secondary',
  compact = false,
  disabled = false,
  disabledReason,
  labels,
  onConfirm,
  override,
  refresh = true,
  successMessage,
}: {
  buttonStyle?: 'primary' | 'secondary'
  compact?: boolean
  disabled?: boolean
  // 不可用时说明原因（例如发布门槛未过）：显示在按钮下方，紧凑模式下放在悬停提示里
  disabledReason?: string
  labels: ConfirmActionLabels
  // 自己处理异常：抛出去的话确认框会停在「处理中」。越过门槛时带上填写的原因
  onConfirm: (reason?: string) => Promise<void>
  override?: ConfirmOverride
  refresh?: boolean
  // 成功后的提示文案默认取 labels.success；需要带上运行时才知道的信息（例如新草稿的版本号）时在这里给
  successMessage?: string
}) => {
  const { closeModal, openModal } = useModal()
  const router = useRouter()
  const depth = useContext(DrawerDepthContext)
  const modalSlug = `ab-confirm-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reason, setReason] = useState('')

  // 带原因的确认框自己渲染（不用 Payload 的 ConfirmationModal）：那一个在确认之后总是关掉，
  // 原因写得太短或服务端拒绝时，这里要停在框里、留着已经写的原因，把原因说清楚再提交
  const ownModal = Boolean(override)

  const confirm = async () => {
    const trimmed = reason.trim()
    if (override && trimmed.length < override.minLength) {
      setError(override.requiredMessage)
      return
    }
    setBusy(true)
    setError('')
    try {
      await onConfirm(override ? trimmed : undefined)
      toast.success(successMessage ?? labels.success)
      if (ownModal) closeModal(modalSlug)
      if (refresh) router.refresh()
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : labels.submitting
      // 自己渲染的框把原因写在框里；紧凑模式下的普通确认框已经关掉了，只能用消息条
      if (compact && !ownModal) toast.error(message)
      else setError(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className={`ab-confirm${compact ? ' ab-confirm--compact' : ''}`}>
      <Button
        buttonStyle={buttonStyle}
        disabled={disabled || busy}
        extraButtonProps={{ title: compact && disabled && disabledReason ? disabledReason : undefined }}
        onClick={() => {
          setError('')
          setReason('')
          openModal(modalSlug)
        }}
        type="button"
      >
        {busy ? labels.submitting : labels.submit}
      </Button>
      {!compact && disabled && disabledReason && <span className="ab-confirm__reason">{disabledReason}</span>}
      {!compact && !ownModal && error && (
        <span className="ab-confirm__error" role="alert">
          {error}
        </span>
      )}
      {override ? (
        <Modal className="confirmation-modal ab-confirm__override-modal" closeOnBlur={false} slug={modalSlug} style={{ zIndex: drawerZBase + depth }}>
          <div className="confirmation-modal__wrapper">
            <div className="confirmation-modal__content ab-confirm__override">
              <h1>{labels.heading}</h1>
              <p>{labels.body}</p>
              <p className="ab-confirm__blocked">{override.blockedMessage}</p>
              <label className="ab-confirm__reason-field">
                <span>{override.reasonLabel}</span>
                <textarea
                  aria-invalid={error ? 'true' : undefined}
                  data-testid="confirm-override-reason"
                  maxLength={override.maxLength}
                  onChange={(event) => {
                    setReason(event.target.value)
                    if (error === override.requiredMessage) setError('')
                  }}
                  placeholder={override.reasonPlaceholder}
                  rows={3}
                  value={reason}
                />
              </label>
              {error && (
                <p className="ab-confirm__error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="confirmation-modal__controls">
              <Button buttonStyle="secondary" disabled={busy} onClick={() => closeModal(modalSlug)} size="large" type="button">
                {labels.cancel}
              </Button>
              <Button buttonStyle="primary" disabled={busy} onClick={() => void confirm()} size="large" type="button">
                {busy ? labels.submitting : labels.confirm}
              </Button>
            </div>
          </div>
        </Modal>
      ) : (
        <ConfirmationModal
          body={labels.body}
          cancelLabel={labels.cancel}
          confirmLabel={labels.confirm}
          confirmingLabel={labels.submitting}
          heading={labels.heading}
          modalSlug={modalSlug}
          onConfirm={confirm}
        />
      )}
    </span>
  )
}
