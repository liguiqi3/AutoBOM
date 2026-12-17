'use client'

import { useT } from '@/i18n/I18nProvider'
import { statusTone } from '@/lib/statusTone'

// 状态词典键（status.<value>）：显示文案随界面语言切换，色调由 lib/statusTone 统一给出（后台的状态单元格也用它）
export const StatusBadge = ({ value }: { value?: string | null }) => {
  const t = useT()
  const status = value || 'unknown'
  const label = t(`status.${status}`)
  return (
    <span className={`status ${statusTone(status)}`} title={status}>
      {label === `status.${status}` ? status : label}
    </span>
  )
}
