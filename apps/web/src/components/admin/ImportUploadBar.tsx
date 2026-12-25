import React from 'react'

import { can } from '@/lib/access/policy'
import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import type { User } from '@/payload-types'

import { ImportUpload } from './ImportUpload'

// Payload 在列表页渲染插槽组件时会把当前用户与后台语言传进来；属性名在不同位置略有出入，所以几种写法都认
type Props = {
  user?: User | null
  initPageResult?: { user?: User | null; req?: { user?: User | null; i18n?: { language?: string } } }
  i18n?: { language?: string }
}

const IMPORT_TYPES = ['rule_import', 'truth_import', 'material_import', 'price_import', 'customer_import']
// 有模板可下载的导入类型（价格数据的表头多、还有阶梯行的写法，照着模板填最省事）
const TEMPLATE_TYPES = ['price_import', 'customer_import']

// 导入任务列表上方的「后台数据导入」。数据导入是写操作，只对管理人员与物料工程师开放：
// 这里只决定显不显示入口，真正的权限校验在接口层。
// 价格数据导入还要「维护价格」的权限点（接口层会再核对一次），这里没有它的账号看不到这个选项
export const ImportUploadBar = ({ user, initPageResult, i18n }: Props) => {
  const account = user ?? initPageResult?.user ?? initPageResult?.req?.user ?? null
  const language = i18n?.language ?? initPageResult?.req?.i18n?.language
  if (!account || !can(account, 'jobs.import')) return null
  const locale = localeOf(language)
  const t = (key: string) => translate(locale, key)
  const types = IMPORT_TYPES.filter((value) => value !== 'price_import' || can(account, 'prices.manage'))

  return (
    <ImportUpload
      labels={{
        title: t('job.dataImport'),
        type: t('field.type'),
        file: t('field.file'),
        submit: t('common.import'),
        submitting: t('common.submitting'),
        queued: t('job.queued'),
        choose: t('adm.upload.choose'),
        noFile: t('adm.upload.noFile'),
        types: types.map((value) => ({ value, label: t(`job.type.${value}`) })),
        template: t('adm.upload.template'),
        templateTypes: TEMPLATE_TYPES,
      }}
    />
  )
}
