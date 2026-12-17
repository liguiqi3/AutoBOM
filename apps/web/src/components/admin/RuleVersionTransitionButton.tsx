'use client'

import { apiErrorMessage } from '@/lib/utils/apiError'

import { ConfirmActionButton, type ConfirmActionLabels, type ConfirmOverride } from './ConfirmActionButton'

// 规则版本的流转（发布、归档）：确认后提交给专门的流转接口。
// 已发布、已归档的版本整份只读（不能经普通更新改状态），流转接口以系统身份写入；
// 仅管理员、单向流转、发布门槛与仿真门槛都在领域逻辑与集合钩子里把关，这里只负责发请求与把原因告诉用户。
// override：仿真门槛没过时带上——确认框里说明拦在哪里，并要求写明越过的原因
export const RuleVersionTransitionButton = ({
  buttonStyle = 'secondary',
  disabled = false,
  disabledReason,
  failed,
  labels,
  next,
  override,
  versionId,
}: {
  buttonStyle?: 'primary' | 'secondary'
  disabled?: boolean
  disabledReason?: string
  // 接口没有给出原因时用的兜底文案
  failed: string
  labels: ConfirmActionLabels
  next: 'published' | 'archived'
  override?: ConfirmOverride
  versionId: string
}) => (
  <ConfirmActionButton
    buttonStyle={buttonStyle}
    compact
    disabled={disabled}
    disabledReason={disabledReason}
    labels={labels}
    onConfirm={async (reason) => {
      const response = await fetch(`/api/rule-versions/${encodeURIComponent(versionId)}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next, ...(reason ? { overrideReason: reason } : {}) }),
      })
      if (!response.ok) throw new Error(apiErrorMessage(await response.json().catch(() => null), failed))
    }}
    override={override}
  />
)
