import React from 'react'

import type { Locale } from '@/i18n/config'
import { localeOf } from '@/i18n/language'

import { InlineTextEditor } from './InlineTextEditor'

type CellProps = {
  cellData?: unknown
  collectionSlug?: string
  // Payload 把 link / linkURL / rowData 交给单元格；标题列要自己渲染进入详情的链接
  link?: boolean
  linkURL?: string
  // Payload 只把单元格当服务端组件渲染时才传入后台语言
  i18n?: { language?: string }
  rowData?: Record<string, unknown>
}

export type InlineTextCellOptions = {
  // 值为空时显示的文字（按后台语言取词，六种语言之一）
  emptyLabel?: (language: Locale) => string
  // 提交时除本字段外必须一起带上的字段：真值表改类别、封装时要带上位号，服务端才会重建签名
  extra?: (rowData: Record<string, unknown>) => Record<string, unknown>
  maxLength?: number
  mono?: boolean
  // 从单元格数据里得到要显示和编辑的值；缺省直接用单元格的值
  read?: (args: { cellData: unknown; rowData: Record<string, unknown> }) => string
}

// 可行内编辑的文本列（服务端单元格）：显示当前值，带进入整页编辑的链接（标题列）与行内编辑的铅笔。
// 读取与显示在这里（服务端）完成，编辑交互交给客户端组件
export const makeInlineTextCell = (fieldName: string, options: InlineTextCellOptions = {}) => {
  const read = options.read ?? (({ cellData }) => (cellData === null || cellData === undefined ? '' : String(cellData)))
  const InlineTextCell = ({ cellData, collectionSlug, link, linkURL, i18n, rowData }: CellProps) => {
    const data = rowData ?? {}
    const id = data.id
    if (!id || !collectionSlug) return null
    const language = localeOf(i18n?.language)
    return (
      <InlineTextEditor
        collectionSlug={collectionSlug}
        docId={String(id)}
        emptyLabel={options.emptyLabel?.(language)}
        extra={options.extra?.(data)}
        field={fieldName}
        href={link ? linkURL ?? `/admin/collections/${collectionSlug}/${id}` : null}
        maxLength={options.maxLength}
        mono={options.mono}
        value={read({ cellData, rowData: data })}
      />
    )
  }
  return InlineTextCell
}
