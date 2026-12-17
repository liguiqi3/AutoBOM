import React from 'react'

import { StatusCell } from './StatusCell'

type SelectField = {
  label?: { zh?: string; en?: string } | string
  options?: { label?: { zh?: string; en?: string } | string; value: string }[]
}

type CellProps = {
  cellData?: unknown
  field?: SelectField
  // Payload 只把单元格当服务端组件渲染时才传入后台语言
  i18n?: { language?: string }
  rowData?: Record<string, unknown>
}

// 规则版本的「状态」列：状态徽标下面一行小字说明处境——草稿是「候选」还是「缺什么不能发布」、
// 已发布的是不是运行采用的版本、已归档的不再参与匹配。说明文字由集合的读取钩子算好放在 stateNote 里
export const RuleStatusCell = ({ cellData, field, i18n, rowData }: CellProps) => {
  const note = typeof rowData?.stateNote === 'string' ? rowData.stateNote : ''
  return (
    <span className="ab-status">
      <StatusCell cellData={cellData} field={field} i18n={i18n} />
      {note && <span className="ab-status__note" title={note}>{note}</span>}
    </span>
  )
}
