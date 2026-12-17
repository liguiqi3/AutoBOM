import Link from 'next/link'
import React from 'react'

import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'

// 用应用词典给代码值换成人话的单元格（服务端组件，与状态单元格同理：后台语言由 Payload 传进来）。
// prefix 是词典里的命名空间（如 dash.jobType），cellData 是库里存的代码（如 bom_import）；词典里没有的代码原样显示。
// 标题列要自己渲染进入详情的链接：Payload 把 link / linkURL / rowData 交给单元格
type DictCellProps = {
  cellData?: unknown
  collectionSlug?: string
  i18n?: { language?: string }
  link?: boolean
  linkURL?: string
  rowData?: { id?: number | string } | null
}

export const dictionaryLabel = (prefix: string, value: string, language?: string) => {
  const locale = localeOf(language)
  const text = translate(locale, `${prefix}.${value}`)
  return text === `${prefix}.${value}` ? value : text
}

export const makeDictionaryCell = (prefix: string) =>
  function DictionaryCell({ cellData, collectionSlug, i18n, link, linkURL, rowData }: DictCellProps) {
    const value = cellData === undefined || cellData === null ? '' : String(cellData)
    if (!value) return <span>—</span>
    const content = <span title={value}>{dictionaryLabel(prefix, value, i18n?.language)}</span>
    const href = link && rowData?.id ? linkURL ?? `/admin/collections/${collectionSlug}/${rowData.id}` : null
    return href ? <Link href={href}>{content}</Link> : content
  }

// 导入任务的类型列（标题列）：bom_import → 「BOM 转化」/ "BOM conversion"
export const JobTypeCell = makeDictionaryCell('dash.jobType')
