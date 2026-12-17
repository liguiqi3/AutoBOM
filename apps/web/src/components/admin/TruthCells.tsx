import Link from 'next/link'
import React from 'react'

import { parseTruthSignature } from '@/modules/rules'
import { translate } from '@/i18n/dictionaries'

import { makeInlineTextCell } from './InlineTextCell'

// 真值表各列在列表里可以直接改。位号、类别与封装决定签名：改类别或封装时要把位号一起提交，服务端才会重建签名
const refdesOf = (rowData: Record<string, unknown>) => parseTruthSignature(String(rowData.inputSignature ?? '')).refdesPattern || ''
const withRefdes = (rowData: Record<string, unknown>) => ({ refdesPattern: refdesOf(rowData) })

// 标题列（输入签名）：显示的是其中的位号 RE——点文字进入整页编辑，点铅笔在原地改位号
export const RefdesCell = makeInlineTextCell('refdesPattern', {
  maxLength: 200,
  mono: true,
  read: ({ rowData }) => refdesOf(rowData),
})

export const CategoryCell = makeInlineTextCell('category', {
  emptyLabel: (language) => translate(language, 'truth.undefCategory'),
  extra: withRefdes,
  maxLength: 60,
})

export const PackageCell = makeInlineTextCell('package', {
  extra: withRefdes,
  maxLength: 60,
})

// 备注不影响签名，单独提交即可
export const NotesCell = makeInlineTextCell('notes', { maxLength: 2000 })

// 期望物料：有绑定就显示物料编码并链到物料，没有绑定显示一个短横线。
// 不用 Payload 默认的关系单元格——它给空值显示「<没有 期望物料>」，一列里大半是这样，太吵
export const ExpectedMaterialCell = ({ cellData, payload }: { cellData?: unknown; payload: { config: { routes: { admin: string } } } }) => {
  const material = cellData && typeof cellData === 'object' ? (cellData as { id?: unknown; materialCode?: unknown }) : null
  if (!material?.id) return <span className="ab-inline__empty">—</span>
  const id = String(material.id)
  return (
    <Link className="ab-link mono" href={`${payload.config.routes.admin}/collections/materials/${id}`} title={id}>
      {String(material.materialCode ?? id)}
    </Link>
  )
}
