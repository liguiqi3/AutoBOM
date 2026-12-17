import React from 'react'

import { labelText } from '@/lib/payload/labels'
import { statusTone } from '@/lib/statusTone'

type BiLabel = { zh?: string; en?: string } | string
type SelectOption = { label?: BiLabel; value: string }
type SelectField = { label?: BiLabel; options?: SelectOption[] }

// Payload 后台里状态类下拉字段用的单元格：显示为带色调的徽标，文案取选项的标签，随后台语言切换（六种语言）。
// 不带状态含义的下拉值仍显示纯文字。
// 这个组件不用任何客户端 hook：Payload 把它当服务端组件渲染时会把后台语言（i18n）作为属性传进来；
// 写成客户端组件时拿不到这个属性，徽标就一直显示英文
type StatusCellProps = {
  cellData?: unknown
  field?: SelectField
  i18n?: { language?: string }
}

const currentLanguage = (i18n?: StatusCellProps['i18n']) => {
  if (i18n?.language) return i18n.language
  // 万一在浏览器端渲染（没有 i18n 属性）：语言已经写在 <html lang> 上
  return typeof document === 'undefined' ? 'en' : document.documentElement.lang
}

export const StatusCell = ({ cellData, field, i18n }: StatusCellProps) => {
  const value = Array.isArray(cellData) ? cellData[0] : cellData
  const text = value === undefined || value === null || value === '' ? '—' : String(value)
  const tone = statusTone(text)
  if (!tone) return <span>{text}</span>

  const option = field?.options?.find((item) => item.value === text)
  return (
    <span className={`ab-pill ab-pill--${tone}`} title={text}>
      {option ? labelText(option.label, currentLanguage(i18n)) : text}
    </span>
  )
}
