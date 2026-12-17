'use client'

import React from 'react'

import { FieldDescription } from '@payloadcms/ui/fields/FieldDescription'
import { FieldError } from '@payloadcms/ui/fields/FieldError'
import { FieldLabel } from '@payloadcms/ui/fields/FieldLabel'
import { useFormFields } from '@payloadcms/ui'

import { useAdminLocale } from './useAdminLocale'

// 真值表单里的「输入签名」：只读展示由客户、位号 RE、类别、封装拼出来的签名（见集合钩子）。
// 这个字段在配置里的标签是「位号 RE」——列表的标题列用的是它，而表头只能取字段的标签；
// 所以表单里显示的名称由这里另给，不跟字段标签走
export const SignatureField = ({
  path,
  readOnly,
  showError,
}: {
  path: string
  readOnly?: boolean
  showError?: boolean
}) => {
  const value = useFormFields(([fields]) => fields?.[path]?.value as string | undefined)
  const { t } = useAdminLocale()

  return (
    <div className="ab-readonly-field">
      <FieldLabel htmlFor={path} label={t('adm.truth.signature')} />
      <div className="ab-readonly-field__value" id={path}>
        {value || <span className="ab-inline__empty">{readOnly ? '—' : t('adm.truth.signaturePending')}</span>}
      </div>
      <FieldError path={path} showError={showError} />
      <FieldDescription description={t('adm.truth.signatureHint')} path={path} />
    </div>
  )
}
