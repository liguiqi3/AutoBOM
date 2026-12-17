import Link from 'next/link'
import React from 'react'

import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'

// 审计日志里的「模块」「动作」在库里存的是英文代码（如 review_confirm_candidate）。列表里显示成词典里的叫法
// （audit.module.* / audit.action.*），词典里没有的代码原样显示。与状态单元格同理，这里不用客户端 hook：
// 后台语言由 Payload 在服务端渲染时传进来。
// Payload 只把链接渲染交给单元格自己：标题列（这里是「动作」）要带进入详情的链接，否则列表里的行点不进去
type NameCellProps = {
  cellData?: unknown
  collectionSlug?: string
  i18n?: { language?: string }
  link?: boolean
  linkURL?: string
  rowData?: { id?: number | string } | null
}

const named = (prefix: 'audit.action' | 'audit.module', value: string, language?: string) => {
  const locale = localeOf(language)
  const text = translate(locale, `${prefix}.${value}`)
  return text === `${prefix}.${value}` ? value : text
}

const cell = (prefix: 'audit.action' | 'audit.module') =>
  function NameCell({ cellData, collectionSlug, i18n, link, linkURL, rowData }: NameCellProps) {
    const value = cellData === undefined || cellData === null ? '' : String(cellData)
    if (!value) return <span>—</span>
    const content = <span title={value}>{named(prefix, value, i18n?.language)}</span>
    const href = link && rowData?.id ? linkURL ?? `/admin/collections/${collectionSlug}/${rowData.id}` : null
    return href ? <Link href={href}>{content}</Link> : content
  }

export const ActionCell = cell('audit.action')
export const ModuleCell = cell('audit.module')
