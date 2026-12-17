'use client'

import React from 'react'

import { ConfirmActionButton, type ConfirmActionLabels } from './ConfirmActionButton'

// 导入任务的「回滚」：不可逆，先弹确认框说清楚会删掉什么，确认后才调应用自己的接口（权限、核对、审计都在那一层）。
// 成功后刷新页面拿到「回滚中」的状态；失败把接口给的原因显示在按钮下面。
// 文案由服务端的父组件按后台语言传进来（Payload 后台里没有应用自己的 I18nProvider）
export const RollbackJobButton = ({ jobId, labels }: { jobId: string; labels: ConfirmActionLabels & { failed: string } }) => (
  <ConfirmActionButton
    labels={labels}
    onConfirm={async () => {
      const response = await fetch(`/api/import-jobs/${jobId}/rollback`, { method: 'POST' })
      const result = (await response.json().catch(() => ({}))) as { message?: string }
      if (!response.ok) throw new Error(result.message || labels.failed)
    }}
  />
)
