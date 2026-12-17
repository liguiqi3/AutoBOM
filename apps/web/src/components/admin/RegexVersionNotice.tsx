import type { Payload } from 'payload'
import React from 'react'

import { can } from '@/lib/access/policy'
import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import type { RuleVersion, User } from '@/payload-types'

import { CopyVersionButton } from './CopyVersionButton'

// Payload 渲染编辑页的插槽组件时传入的属性：文档 ID、当前用户、请求上下文里的 Payload 实例与后台语言
type Props = {
  id?: number | string | null
  user?: User | null
  payload?: Payload
  i18n?: { language?: string }
}

// 算子编辑页顶部的版本提示：所属版本是草稿时说明可以直接改；已发布或已归档时说明算子已锁定为只读，
// 并给系统管理员「复制为新草稿」的入口（调整规则一律从复制草稿开始）。此时表单本身已被访问控制渲染成只读
export const RegexVersionNotice = async ({ id, user, payload, i18n }: Props) => {
  const locale = localeOf(i18n?.language)
  const t = (key: string) => translate(locale, key)
  // 新建页没有文档：给一句选版本的提示就够了
  if (!payload || !id) return <p className="ab-notice">{t('adm.regex.pickVersion')}</p>

  const operator = await payload.findByID({ collection: 'regex-patterns', id, depth: 1, user: user ?? undefined, overrideAccess: false }).catch(() => null)
  const version = operator?.ruleVersion as RuleVersion | string | null | undefined
  if (!version) return null
  const full = typeof version === 'object' ? version : await payload.findByID({ collection: 'rule-versions', id: version, depth: 0, overrideAccess: true }).catch(() => null)
  if (!full) return null

  const locked = full.status !== 'draft'

  return (
    <div className={`ab-notice${locked ? ' ab-notice--locked' : ''}`} role="status">
      <p>{locked ? (full.status === 'published' ? t('adm.regex.lockedPublished') : t('adm.regex.lockedArchived')) : t('adm.regex.draftHint')}</p>
      {locked && user && can(user, 'rules.publish') && (
        <CopyVersionButton
          labels={{
            body: t('adm.regex.copyBody'),
            cancel: t('common.cancel'),
            confirm: t('adm.regex.copyConfirm'),
            failed: t('adm.regex.copyFailed'),
            heading: t('adm.regex.copyHeading'),
            submit: t('adm.regex.copySubmit'),
            submitting: t('adm.regex.copySubmitting'),
            success: t('adm.regex.copySuccess'),
          }}
          target="operators"
          versionCode={String(full.versionCode ?? '')}
          versionId={String(full.id)}
        />
      )}
    </div>
  )
}
