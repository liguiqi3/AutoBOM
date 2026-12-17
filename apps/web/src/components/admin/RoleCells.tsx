import Link from 'next/link'
import type { Payload } from 'payload'
import React from 'react'

import type { Locale } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { listSeparator } from '@/i18n/format'
import { localeOf } from '@/i18n/language'
import { dataScopeOptions, permissionCatalog, type DataScope, type Permission } from '@/lib/access/permissions'
import { labelText } from '@/lib/payload/labels'

// 角色相关的单元格。都写成服务端组件：后台语言（i18n）只有服务端组件才收得到。
// 后台是六种语言：权限点与数据范围的叫法按语言从叫法术语表取，界面文字从应用词典取
const languageOf = (i18n?: { language?: string }): Locale => localeOf(i18n?.language)

const asId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  return String(typeof value === 'object' ? (value as { id: unknown }).id : value)
}

// 角色列表的「权限点」列：条数加前两项的名称，鼠标悬停看全部。宽度收着，免得把角色名称那一列挤得显示不全
export const PermissionsCell = ({ cellData, i18n }: { cellData?: unknown; i18n?: { language?: string } }) => {
  const codes: Permission[] = Array.isArray(cellData) ? (cellData as Permission[]) : []
  if (codes.length === 0) return <span className="ab__row-note">—</span>
  const language = languageOf(i18n)
  const names = codes.map((code) => (permissionCatalog[code] ? labelText(permissionCatalog[code].label, language) : code))
  return (
    <span className="ab-perm-cell" title={names.join(listSeparator(language))}>
      <span className="ab-perm-cell__count">{codes.length}</span>
      <span className="ab-perm-cell__names">{names.slice(0, 2).join(listSeparator(language))}</span>
      {names.length > 2 && <span className="ab__row-note"> +{names.length - 2}</span>}
    </span>
  )
}

// 角色列表的「内置角色」列：默认会显示成 true / false
export const BuiltInCell = ({ cellData, i18n }: { cellData?: unknown; i18n?: { language?: string } }) =>
  cellData ? (
    <span className="ab-pill">{translate(languageOf(i18n), 'adm.roles.builtin')}</span>
  ) : (
    <span className="ab__row-note">—</span>
  )

// 角色列表的「数据范围」列
export const DataScopeCell = ({ cellData, i18n }: { cellData?: unknown; i18n?: { language?: string } }) => {
  const option = dataScopeOptions.find((item) => item.value === cellData)
  if (!option) return <span className="ab__row-note">—</span>
  return <span>{labelText(option.label, languageOf(i18n))}</span>
}

type RoleLike = { name?: string | null; nameEn?: string | null }

// 角色名称是数据，只有中文与英文两种写法：中文界面显示中文名，其余语言显示英文名（没有英文名时退回中文名）
const roleLabel = (role: RoleLike, language: Locale) =>
  language === 'zh' ? role.name || role.nameEn || '' : role.nameEn || role.name || ''

// 角色列表的「角色名称」列（标题列）：按后台语言显示名称。Payload 默认的标题单元格只显示记录的标题字段（角色名称是中文）。
// 标题列要自己渲染进入详情的链接，否则这一列点不进去
export const RoleNameCell = ({
  cellData,
  rowData,
  i18n,
  link,
  linkURL,
  collectionSlug,
}: {
  cellData?: unknown
  rowData?: (RoleLike & { id?: number | string }) | null
  i18n?: { language?: string }
  link?: boolean
  linkURL?: string
  collectionSlug?: string
}) => {
  const name = typeof cellData === 'string' ? cellData : ''
  const content = <span>{roleLabel({ name, nameEn: rowData?.nameEn }, languageOf(i18n)) || '—'}</span>
  const href = link && rowData?.id ? linkURL ?? `/admin/collections/${collectionSlug}/${rowData.id}` : null
  return href ? <Link href={href}>{content}</Link> : content
}

// 用户列表的「角色」列：关系字段可能是展开后的角色，也可能是 ID（按 ID 再查一次名称）
export const UserRoleCell = async ({ cellData, i18n, payload }: { cellData?: unknown; i18n?: { language?: string }; payload?: Payload }) => {
  const language = languageOf(i18n)
  if (cellData && typeof cellData === 'object' && 'name' in cellData) return <span>{roleLabel(cellData as RoleLike, language)}</span>
  const id = asId(cellData)
  if (!id || !payload) return <span className="ab__row-note">—</span>
  const role = await payload.findByID({ collection: 'roles', id, depth: 0, overrideAccess: true }).catch(() => null)
  return <span>{role && role.name ? roleLabel(role, language) : '—'}</span>
}
