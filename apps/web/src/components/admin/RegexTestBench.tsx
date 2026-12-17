'use client'

import React from 'react'

import { useFormFields } from '@payloadcms/ui'

import { RegexPreview } from '@/components/regex/RegexPreview'

import { AppLocaleProvider } from './AppLocaleProvider'
import { useAdminLocale } from './useAdminLocale'

// 算子表单里「正则表达式」下方的测试台：贴几行样本，随输入即时看到命中位置、各分组，
// 以及导入时这个算子实际提取成什么。复用工作台的正则预览组件，值直接从表单状态读
export const RegexTestBench = () => {
  const name = useFormFields(([fields]) => fields?.name?.value as string | undefined)
  const pattern = useFormFields(([fields]) => fields?.pattern?.value as string | undefined)
  const flags = useFormFields(([fields]) => fields?.flags?.value as string | undefined)
  const { t } = useAdminLocale()

  return (
    <div className="ab-bench">
      <div className="ab-bench__head">
        <h3>{t('regex.preview.title')}</h3>
        <p>{t('adm.regex.benchHint')}</p>
      </div>
      <AppLocaleProvider>
        <RegexPreview flags={flags?.trim() || 'i'} name={(name ?? '').trim()} pattern={pattern ?? ''} />
      </AppLocaleProvider>
    </div>
  )
}
