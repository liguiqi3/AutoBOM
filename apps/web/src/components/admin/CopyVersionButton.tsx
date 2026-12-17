'use client'

import { useRouter } from 'next/navigation'
import React from 'react'

import { useConfig } from '@payloadcms/ui'

import { apiErrorMessage } from '@/lib/utils/apiError'

import { ConfirmActionButton, type ConfirmActionLabels } from './ConfirmActionButton'

// body 是带 {code} 的模板：服务端组件不能把函数传给客户端组件，占位符在这里替换
export type CopyVersionLabels = Omit<ConfirmActionLabels, 'body'> & { body: string; failed: string }

// 「复制为新草稿」：把一个规则版本（已发布或已归档，不能原地修改）的全部规则复制成新的草稿版本，随后打开新草稿。
// 先弹确认框说清楚要做什么；文案由服务端的父组件按后台语言传进来。
// target 决定复制完打开哪里：算子库里点的打开新草稿的算子列表，规则版本页上点的打开新草稿本身
export const CopyVersionButton = ({
  buttonStyle = 'secondary',
  compact = false,
  labels,
  target = 'version',
  versionCode,
  versionId,
}: {
  buttonStyle?: 'primary' | 'secondary'
  compact?: boolean
  labels: CopyVersionLabels
  target?: 'operators' | 'version'
  versionCode: string
  versionId: string
}) => {
  const router = useRouter()
  const { config } = useConfig()

  return (
    <ConfirmActionButton
      buttonStyle={buttonStyle}
      compact={compact}
      labels={{
        submit: labels.submit,
        submitting: labels.submitting,
        heading: labels.heading,
        body: labels.body.replace('{code}', versionCode),
        confirm: labels.confirm,
        cancel: labels.cancel,
        success: labels.success,
      }}
      onConfirm={async () => {
        const response = await fetch('/api/rule-versions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourceVersionIds: [versionId] }),
        })
        const result = (await response.json().catch(() => null)) as { id?: string; versionCode?: string; message?: string } | null
        if (!response.ok || !result?.id) throw new Error(apiErrorMessage(result, labels.failed))
        const admin = config.routes.admin
        if (target === 'operators') {
          const filter = encodeURIComponent('where[ruleVersion][equals]')
          router.push(`${admin}/collections/regex-patterns?${filter}=${encodeURIComponent(result.id)}`)
          return
        }
        router.push(`${admin}/collections/rule-versions/${encodeURIComponent(result.id)}`)
      }}
      // 跳到新草稿就是刷新，不必再多刷一次当前页
      refresh={false}
    />
  )
}
