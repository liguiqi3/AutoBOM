import React from 'react'

import { localeOf, translatorFor } from '@/i18n/language'

// 仿真逐行差异里「行号」一格的单元格：行号是一个链接，打开 BOM 详情并定位到这一行（地址带 ?row=<行 ID>）。
// BOM 已经删了（关系是空的）时只显示行号。这个组件不用任何客户端 hook：Payload 把它当服务端组件渲染时会把后台语言（i18n）作为属性传进来
type RowData = { bomFile?: unknown; bomRowId?: unknown }

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

export const SimulationRowCell = ({ cellData, rowData, i18n }: { cellData?: unknown; rowData?: RowData; i18n?: { language?: string } }) => {
  const bomFileId = relationId(rowData?.bomFile)
  const bomRowId = typeof rowData?.bomRowId === 'string' ? rowData.bomRowId : ''
  const text = cellData === null || cellData === undefined ? '' : String(cellData)
  if (!bomFileId || !bomRowId) return <span className="ab-sim-row">{text}</span>
  const t = translatorFor(localeOf(i18n?.language))
  return (
    <a
      className="ab-sim-row ab-sim-row--link"
      href={`/bom/${encodeURIComponent(bomFileId)}?row=${encodeURIComponent(bomRowId)}`}
      rel="noreferrer"
      target="_blank"
      title={t('rpt.truth.openRow')}
    >
      {text}
    </a>
  )
}
