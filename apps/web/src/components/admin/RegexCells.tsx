import React from 'react'

import { dictionaryLabel } from './DictionaryCell'

type CellProps = {
  cellData?: unknown
  // Payload 只把单元格当服务端组件渲染时才传入后台语言
  i18n?: { language?: string }
}

// 算子库的「提取类型」列：库里存的是英文代码（capacitance、voltage…），显示成词典里的叫法
export const ExtractTypeCell = ({ cellData, i18n }: CellProps) => {
  const value = cellData === undefined || cellData === null ? '' : String(cellData)
  if (!value) return <span className="ab-inline__empty">—</span>
  return <span title={value}>{dictionaryLabel('regex.type', value, i18n?.language)}</span>
}
