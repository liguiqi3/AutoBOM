'use client'

import React, { useEffect, useState } from 'react'

// 表单钩子与输入组件从主入口引入：深路径（@payloadcms/ui/forms/*、fields/Select）会在服务端产物里解析成另一份模块副本，
// 上下文对不上，页面整页 500
import { SelectInput, useField } from '@payloadcms/ui'

import { L } from '@/lib/payload/labels'

import { useAdminLocale } from './useAdminLocale'

type RoleOption = { id: string; code: string; name: string; nameEn?: string | null; status?: string | null }

// 角色选项：从接口读取角色清单。写成独立的组件，是为了只在挂载时读一次，不在父组件的渲染周期里直接改状态
const RoleOptions = ({
  onError,
  onLoad,
}: {
  onError: (message: string) => void
  onLoad: (roles: RoleOption[]) => void
}) => {
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/roles?limit=100&depth=0&sort=code', { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return ((await response.json()) as { docs?: RoleOption[] }).docs ?? []
      })
      .then(onLoad)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        onError(error instanceof Error ? error.message : String(error))
      })
    return () => controller.abort()
  }, [onError, onLoad])
  return null
}

// 用户表单里的「角色」下拉：选项是角色记录，名称按后台语言显示（角色记录上只有中文与英文两个名称：中文界面显示中文名，其余语言显示英文名）。
// Payload 默认的关系下拉只显示记录的标题字段（角色名称是中文），非中文界面下会是一排中文。
// 值仍然是角色记录的 ID，与关系字段一致；下拉本身沿用 Payload 的 SelectInput，外观与其它字段相同
export const RoleSelectField = ({
  path,
  readOnly,
  showError,
  required,
}: {
  path: string
  readOnly?: boolean
  showError?: boolean
  required?: boolean
}) => {
  const { value, setValue } = useField<string>({ path })
  const { language, t } = useAdminLocale()
  const [roles, setRoles] = useState<RoleOption[]>([])
  const [failed, setFailed] = useState('')
  const current = value ?? ''

  return (
    // 外层沿用 Payload 字段容器的 id（field-<字段名>）：与原生字段的结构一致，校验与定位都靠它
    <div className="ab-role-field" id={`field-${path}`}>
      <RoleOptions onError={setFailed} onLoad={setRoles} />
      <SelectInput
        description={L('决定账号能做什么、能看到哪些数据', 'Decides what the account can do and which data it sees')}
        isClearable={false}
        label={L('角色', 'Role')}
        name={path}
        onChange={(option) => {
          const picked = Array.isArray(option) ? option[0] : option
          setValue(picked?.value ? String(picked.value) : '')
        }}
        // 启用的角色加上账号当前的角色（哪怕它已停用，表单里也要显示得出它现在是什么）
        options={roles
          .filter((role) => role.status !== 'inactive' || role.id === current)
          .map((role) => ({
            label: `${language === 'zh' ? role.name || role.nameEn || '' : role.nameEn || role.name || ''}${role.status === 'inactive' ? ` (${t('status.inactive')})` : ''}`,
            value: role.id,
          }))}
        path={path}
        readOnly={readOnly}
        required={required}
        showError={showError}
        value={current}
      />
      {failed && <div className="ab-role-field__error">{t('adm.roles.loadFailed', { reason: failed })}</div>}
    </div>
  )
}
