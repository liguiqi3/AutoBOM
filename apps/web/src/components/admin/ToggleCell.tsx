import React from 'react'

import { EnabledToggle } from './EnabledToggle'

type CellProps = {
  cellData?: unknown
  collectionSlug?: string
  rowData?: Record<string, unknown>
}

// 「启用」列（规则类集合共用）：一个可以直接点的开关，点一下保存，不用进编辑页。
// 列表从服务端渲染时拿不到当前用户，开关是否可点由客户端按登录人判断
export const EnabledToggleCell = ({ cellData, collectionSlug, rowData }: CellProps) => {
  const id = rowData?.id
  if (!id || !collectionSlug) return null
  return <EnabledToggle collectionSlug={collectionSlug} docId={String(id)} value={Boolean(cellData)} />
}
