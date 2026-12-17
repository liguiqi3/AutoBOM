import type { Payload } from 'payload'
import React from 'react'

import { can } from '@/lib/access/policy'
import { countText, translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { loadOperatorCountsByVersion } from '@/modules/rules'
import type { RuleVersion, User } from '@/payload-types'

import { RegexToolbarClient } from './RegexToolbarClient'

// Payload 渲染列表页的插槽组件时传入的属性：当前用户、请求上下文里的 Payload 实例与后台语言
type Props = {
  user?: User | null
  payload?: Payload
  i18n?: { language?: string }
}

// 算子库列表上方工具条的服务端部分：取规则版本与各自的算子条数，文案按后台语言准备。
// 版本按当前登录人的读取权限取；这里只决定显不显示入口，真正的权限校验在集合与接口那一层
export const RegexToolbar = async ({ user, payload, i18n }: Props) => {
  if (!payload) return null
  const account = user ?? null
  const language = i18n?.language
  const locale = localeOf(language)
  const t = (key: string) => translate(locale, key)

  const [versions, counts] = await Promise.all([
    payload
      .find({ collection: 'rule-versions', sort: '-createdAt', limit: 100, depth: 0, user: account ?? undefined, overrideAccess: false })
      .catch(() => ({ docs: [] as RuleVersion[] })),
    loadOperatorCountsByVersion().catch(() => new Map<string, number>()),
  ])

  const options = versions.docs.map((doc) => {
    const status = (doc.status || 'draft') as 'draft' | 'published' | 'archived'
    const count = counts.get(String(doc.id)) ?? 0
    return {
      code: String(doc.versionCode || ''),
      count,
      id: String(doc.id),
      status,
      label: t('regex.versionOption')
        .replace('{code}', String(doc.versionCode || ''))
        .replace('{count}', countText(locale, 'regex.countSuffix', count))
        .replace('{status}', t(`status.${status}`)),
    }
  })
  const defaultVersion = options.find((option) => option.status === 'draft') ?? options[0] ?? null

  return (
    <RegexToolbarClient
      canCreateDraft={Boolean(account && can(account, 'rules.publish'))}
      canWrite={Boolean(account && can(account, 'rules.write'))}
      defaultVersionId={defaultVersion?.id ?? ''}
      labels={{
        all: t('adm.regex.allVersions'),
        benchDesc: t('regex.benchDesc'),
        benchEmpty: t('regex.benchEmpty'),
        benchInput: t('regex.benchInput'),
        benchPick: t('adm.regex.benchPick'),
        benchTitle: t('regex.bench'),
        body: t('adm.regex.copyBody'),
        cancel: t('common.cancel'),
        confirm: t('adm.regex.copyConfirm'),
        draftHint: t('adm.regex.draftHint'),
        failed: t('adm.regex.copyFailed'),
        heading: t('adm.regex.copyHeading'),
        lockedArchived: t('adm.regex.lockedArchived'),
        lockedPublished: t('adm.regex.lockedPublished'),
        newOperator: t('adm.regex.newOperator'),
        submit: t('adm.regex.copySubmit'),
        submitting: t('adm.regex.copySubmitting'),
        success: t('adm.regex.copySuccess'),
        version: t('regex.version'),
      }}
      versions={options}
    />
  )
}
