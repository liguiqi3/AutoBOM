import React from 'react'

import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'

import { StatusCell } from './StatusCell'

type SelectOption = { label?: { zh?: string; en?: string } | string; value: string }
type SelectField = { label?: { zh?: string; en?: string } | string; options?: SelectOption[] }

// 导入任务列表的「状态」列：任务状态的徽标之外，回滚过的任务再跟一枚回滚标记（回滚中 / 已回滚 / 回滚失败）。
// 「这次导入已经撤销了」是看列表时最需要知道的事之一，单独成列却太占地方。
// 与状态单元格一样不用客户端 hook：后台语言由 Payload 作为属性传进来
export const ImportJobStatusCell = ({
  cellData,
  field,
  i18n,
  rowData,
}: {
  cellData?: unknown
  field?: SelectField
  i18n?: { language?: string }
  rowData?: { rollbackStatus?: unknown } | null
}) => {
  const rollback = typeof rowData?.rollbackStatus === 'string' ? rowData.rollbackStatus : ''
  if (!rollback) return <StatusCell cellData={cellData} field={field} i18n={i18n} />
  const language = localeOf(i18n?.language)
  const tone = rollback === 'failed' ? 'danger' : rollback === 'rolling_back' ? 'warn' : 'neutral'
  return (
    <span className="ab-status-with-note">
      <StatusCell cellData={cellData} field={field} i18n={i18n} />
      <span className={`ab-pill ab-pill--${tone}`}>{translate(language, `job.rollback.status.${rollback}`)}</span>
    </span>
  )
}
