'use client'

import React, { useCallback } from 'react'

import { FieldDescription } from '@payloadcms/ui/fields/FieldDescription'
import { FieldError } from '@payloadcms/ui/fields/FieldError'
import { FieldLabel } from '@payloadcms/ui/fields/FieldLabel'
// 表单钩子必须从主入口引入：从 @payloadcms/ui/forms/* 这类深路径引入会在服务端产物里解析成另一份模块副本，
// 上下文对不上，编辑页整页 500（Cannot destructure property 'config' of useConfig()）
import { useField } from '@payloadcms/ui'

import { PERMISSIONS, permissionCatalog, permissionGroups, type Permission } from '@/lib/access/permissions'

import { useAdminLocale } from './useAdminLocale'

// 角色表单里的「权限点」：按域分组的勾选清单（Payload 默认把多选渲染成标签式输入框，26 个权限点得逐个搜索，不好用）。
// 每个权限点一行：名称加一句说明；组头可以整组全选或清空。值还是权限点编码的数组，与字段配置一致
export const PermissionsField = ({
  path,
  readOnly,
  showError,
}: {
  path: string
  readOnly?: boolean
  showError?: boolean
}) => {
  const { value, setValue } = useField<string[]>({ path })
  const { language, t } = useAdminLocale()
  const selected = new Set(Array.isArray(value) ? value : [])
  // 值始终按全集的先后顺序存，读出来与列表里显示的顺序一致
  const write = useCallback(
    (next: Set<string>) => setValue(PERMISSIONS.filter((permission) => next.has(permission))),
    [setValue],
  )
  const toggle = (permission: Permission) => {
    const next = new Set(selected)
    if (next.has(permission)) next.delete(permission)
    else next.add(permission)
    write(next)
  }
  const setGroup = (permissions: Permission[], on: boolean) => {
    const next = new Set([...selected].filter((permission) => !permissions.includes(permission as Permission)))
    if (on) permissions.forEach((permission) => next.add(permission))
    write(next)
  }

  return (
    // 外层沿用 Payload 字段容器的 id（field-<字段名>）：与原生字段的结构一致，校验提示与自动化定位都靠它
    <div className="ab-perm-field" id={`field-${path}`}>
      <FieldLabel htmlFor={`${path}-group-0`} label={t('adm.roles.permissions')} />
      <div className="ab-perm-field__wrap">
        <div className="ab-perm-field__summary">
          <span className="ab-perm-field__count">{t('adm.roles.selectedCount').replace('{n}', String(selected.size))}</span>
          {selected.size > 0 && !readOnly && (
            <button className="ab-perm-field__clear" onClick={() => write(new Set())} type="button">
              {t('adm.roles.clearAll')}
            </button>
          )}
        </div>
        <div className="ab-perm-field__groups">
          {permissionGroups.map((group, groupIndex) => {
            const picked = group.permissions.filter((permission) => selected.has(permission)).length
            const all = picked === group.permissions.length
            return (
              <section className="ab-perm-group" key={group.key}>
                <header className="ab-perm-group__head">
                  <label className="ab-perm-group__toggle">
                    <input
                      checked={all}
                      disabled={readOnly}
                      id={`${path}-group-${groupIndex}`}
                      onChange={() => setGroup(group.permissions, !all)}
                      ref={(element) => {
                        if (element) element.indeterminate = picked > 0 && !all
                      }}
                      type="checkbox"
                    />
                    <span className="ab-perm-group__name">{group.label[language]}</span>
                  </label>
                  <span className="ab-perm-group__count">
                    {picked}/{group.permissions.length}
                  </span>
                  {!readOnly && (
                    <button className="ab-perm-group__action" onClick={() => setGroup(group.permissions, !all)} type="button">
                      {all ? t('adm.roles.clearGroup') : t('adm.roles.selectAll')}
                    </button>
                  )}
                </header>
                <div className="ab-perm-group__items">
                  {group.permissions.map((permission) => (
                    <label className="ab-perm-item" key={permission} title={permissionCatalog[permission].description[language]}>
                      <input checked={selected.has(permission)} disabled={readOnly} onChange={() => toggle(permission)} type="checkbox" />
                      <span className="ab-perm-item__text">
                        <span className="ab-perm-item__name">{permissionCatalog[permission].label[language]}</span>
                        <span className="ab-perm-item__code">{permission}</span>
                      </span>
                      <span className="ab-perm-item__desc">{permissionCatalog[permission].description[language]}</span>
                    </label>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      </div>
      <FieldError path={path} showError={showError} />
      <FieldDescription description={t('adm.roles.permissionsHint')} path={path} />
    </div>
  )
}
