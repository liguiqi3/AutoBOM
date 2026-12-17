import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { formatDateTime } from '@/lib/utils/datetime'

import { JsonCompare } from './JsonCompare'

type AuditDoc = {
  id?: string
  module?: string | null
  action?: string | null
  targetType?: string | null
  targetId?: string | null
  createdAt?: string
  beforeData?: unknown
  afterData?: unknown
  meta?: unknown
  actor?: { id?: string; email?: string; username?: string } | string | null
}

// 取出这条记录：Payload 会把文档数据放在 initialData 里；万一没有（换了视图类型时出现过只有空对象的情况），
// 就从地址里取 ID 再查一次，带当前用户、不绕过访问控制
const resolveDoc = async ({
  docID,
  initialData,
  initPageResult,
  params,
}: Pick<AdminViewServerProps, 'docID' | 'initialData' | 'initPageResult' | 'params'>) => {
  const hasData = initialData && Object.keys(initialData).some((key) => key !== 'id')
  if (hasData) return initialData
  const segments = (params?.segments as string[] | undefined) ?? []
  const id = docID ?? (segments[0] === 'collections' ? segments[2] : undefined)
  if (!id) return {}
  return initPageResult.req.payload.findByID({ collection: 'audit-logs', id, depth: 1, overrideAccess: false, user: initPageResult.req.user }).catch(() => ({}))
}

// 审计日志的详情页（Payload 编辑视图的自定义组件）。审计记录只追加、不可改，所以这里不是表单，
// 而是一页「谁、什么时候、对什么、做了什么、改了什么」：上面是事实，中间是变更前后的逐字段对比，最下面是原始记录。
// 文案取自应用词典（adm.audit.* 与 audit.module.* / audit.action.*），按后台语言显示
export const AuditLogDetail = async ({ initialData, initPageResult, docID, params }: AdminViewServerProps) => {
  const { req } = initPageResult
  const locale = localeOf(req.i18n?.language)
  const t = (key: string) => translate(locale, key)
  const named = (prefix: 'audit.action' | 'audit.module', value?: string | null) => {
    if (!value) return '—'
    const text = t(`${prefix}.${value}`)
    return text === `${prefix}.${value}` ? value : text
  }
  const doc = (await resolveDoc({ docID, initialData, initPageResult, params })) as AuditDoc

  // 操作人是关系字段：列表跳转过来时通常已展开成对象；只有 ID 时再查一次邮箱（带当前用户，不绕过访问控制）
  let actorLabel: string | null = null
  if (typeof doc.actor === 'object' && doc.actor) actorLabel = doc.actor.email || doc.actor.username || doc.actor.id || null
  else if (typeof doc.actor === 'string' && doc.actor) {
    const account = await req.payload
      .findByID({ collection: 'users', id: doc.actor, depth: 0, overrideAccess: false, user: req.user })
      .catch(() => null)
    actorLabel = account?.email || account?.username || doc.actor
  }

  const listHref = `${req.payload.config.routes?.admin || '/admin'}/collections/audit-logs`
  const facts = [
    { label: t('adm.audit.actor'), value: actorLabel || t('adm.audit.noActor') },
    { label: t('adm.audit.time'), value: formatDateTime(doc.createdAt, locale) },
    { label: t('adm.audit.target'), value: [doc.targetType, doc.targetId].filter(Boolean).join(' · ') || '—' },
  ]

  return (
    <div className="ab">
      <header className="ab__head">
        <div>
          <h1>{named('audit.action', doc.action)}</h1>
          <p>
            {named('audit.module', doc.module)}
            {doc.id ? ` · ${doc.id}` : ''}
          </p>
        </div>
        <div className="ab__actions">
          <Link className="ab__link" href={listHref}>
            ← {t('adm.audit.back')}
          </Link>
        </div>
      </header>

      <dl className="ab__facts">
        {facts.map((fact) => (
          <div className="ab__fact" key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>

      <section className="ab__card">
        <div className="ab__card-head">
          <h2>{t('adm.audit.changes')}</h2>
        </div>
        <JsonCompare
          after={doc.afterData}
          before={doc.beforeData}
          labels={{
            field: t('adm.audit.field'),
            before: t('adm.audit.before'),
            after: t('adm.audit.after'),
            onlyChanged: t('adm.audit.onlyChanged'),
            allFields: t('adm.audit.allFields'),
            noChange: t('adm.audit.noChange'),
            none: t('adm.audit.none'),
            summary: t('adm.audit.summary'),
          }}
        />
      </section>

      {doc.meta !== undefined && doc.meta !== null && (
        <section className="ab__card">
          <div className="ab__card-head">
            <h2>{t('adm.audit.context')}</h2>
          </div>
          <pre className="ab__code">{JSON.stringify(doc.meta, null, 2)}</pre>
        </section>
      )}

      <section className="ab__card">
        <div className="ab__card-head">
          <h2>{t('adm.audit.raw')}</h2>
        </div>
        <pre className="ab__code">{JSON.stringify(doc, null, 2)}</pre>
      </section>
    </div>
  )
}
