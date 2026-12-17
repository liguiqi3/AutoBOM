import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { countText, translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { ADMIN_ROUTES, adminDocumentRoute, adminListRoute } from '@/lib/adminRoutes'
import { emptyDashboard, jobTypeKeys, loadDashboardStats, percent } from '@/lib/dashboard/stats'
import { runHealthChecks } from '@/lib/health/checks'
import { statusTone } from '@/lib/statusTone'
import { formatDateTime } from '@/lib/utils/datetime'
import type { User } from '@/payload-types'

type ActivityItem = { id: string; action?: string; module?: string; targetType?: string; createdAt: string; actor?: { email?: string } | string | null }
const actorLabel = (item: ActivityItem) => (typeof item.actor === 'object' && item.actor ? item.actor.email || '—' : item.actor ? String(item.actor) : '—')

// Payload 后台首页，替换默认的集合卡片墙：待办（失败的导入任务、待复核的行、还是草稿的规则版本）、关键数量、
// 系统健康、最近任务与最近活动。
// 数字与工作台总览出自同一份统计（lib/dashboard/stats），按当前用户的客户范围过滤；
// 这里访问数据一律显式关闭 overrideAccess 并带上当前用户——Local API 默认绕过访问控制
export const Overview = async ({ initPageResult }: AdminViewServerProps) => {
  const { req } = initPageResult
  const payload = req.payload
  const user = req.user as User | undefined
  // 后台界面只开了中英两种语言，其余取值按中文处理
  const locale = localeOf(req.i18n?.language)
  const t = (key: string) => translate(locale, key)
  // 审计的动作与模块在词典里有对应的叫法（audit.action.* / audit.module.*），没有的保留原值
  const named = (prefix: string, value?: string) => {
    if (!value) return ''
    const text = t(`${prefix}.${value}`)
    return text === `${prefix}.${value}` ? value : text
  }
  const scoped = { overrideAccess: false, user: req.user } as const

  const [stats, health, draftVersions, materials, customers, users, activity] = await Promise.all([
    user ? loadDashboardStats(user).catch(() => emptyDashboard) : Promise.resolve(emptyDashboard),
    runHealthChecks(),
    payload.count({ collection: 'rule-versions', where: { status: { equals: 'draft' } }, ...scoped }).catch(() => ({ totalDocs: 0 })),
    payload.count({ collection: 'materials', ...scoped }).catch(() => ({ totalDocs: 0 })),
    payload.count({ collection: 'customers', ...scoped }).catch(() => ({ totalDocs: 0 })),
    payload.count({ collection: 'users', ...scoped }).catch(() => ({ totalDocs: 0 })),
    // 审计日志只对管理人员与只读审计员可读，其他人拿到空列表
    payload
      .find({ collection: 'audit-logs', sort: '-createdAt', limit: 6, depth: 1, ...scoped })
      .then((result) => result.docs as unknown as ActivityItem[])
      .catch(() => [] as ActivityItem[]),
  ])

  const checks = [
    { key: 'database', name: t('adm.health.db'), state: health.checks.database },
    { key: 'redis', name: t('adm.health.redis'), state: health.checks.redis },
    { key: 'objectStorage', name: t('adm.health.storage'), state: health.checks.objectStorage },
  ] as const

  const firstReview = stats.worklist[0] ? `/bom/${stats.worklist[0].id}?status=needs_review` : '/dashboard'
  // 后台里的地址统一取自 lib/adminRoutes.ts
  const failedJobsRoute = adminListRoute(ADMIN_ROUTES.importJobs, { status: { equals: 'failed' } })
  const draftVersionsRoute = adminListRoute(ADMIN_ROUTES.ruleVersions, { status: { equals: 'draft' } })
  const todos = [
    { tone: 'danger', count: stats.failedJobs, text: 'adm.todo.failed', href: failedJobsRoute },
    { tone: 'warn', count: stats.pendingRows, text: 'adm.todo.review', href: firstReview },
    { tone: '', count: draftVersions.totalDocs, text: 'adm.todo.draft', href: draftVersionsRoute },
  ].filter((todo) => todo.count > 0)

  return (
    <div className="ab">
      <header className="ab__head">
        <div>
          <h1>{t('nav.dashboard')}</h1>
          <p>{t('adm.overview.desc')}</p>
        </div>
        <div className="ab__actions">
          <Link className="ab__link" href="/admin/ops">{t('adm.ops.title')}</Link>
          <Link className="ab__link" href="/admin/maintenance">{t('adm.link.maintenance')}</Link>
          <Link className="ab__link" href="/admin/benchmark">{t('adm.benchmark.title')}</Link>
          <Link className="ab__link" href="/dashboard">{t('adm.link.workbench')}</Link>
          <Link className="ab__link" href="/docs">{t('adm.link.docs')}</Link>
        </div>
      </header>

      <section className="ab__kpis" aria-label={t('adm.viewAll')}>
        <Link className="ab__kpi" href={firstReview}>
          <span className="ab__kpi-label">{t('adm.kpi.pendingRows')}</span>
          <span className={`ab__kpi-value${stats.pendingRows > 0 ? ' ab__kpi-value--warn' : ''}`}>{stats.pendingRows}</span>
        </Link>
        <Link className={`ab__kpi${stats.failedJobs > 0 ? ' ab__kpi--danger' : ''}`} href={failedJobsRoute}>
          <span className="ab__kpi-label">{t('adm.kpi.failedJobs')}</span>
          <span className={`ab__kpi-value${stats.failedJobs > 0 ? ' ab__kpi-value--danger' : ''}`}>{stats.failedJobs}</span>
        </Link>
        <Link className="ab__kpi" href={draftVersionsRoute}>
          <span className="ab__kpi-label">{t('adm.kpi.draftVersions')}</span>
          <span className="ab__kpi-value">{draftVersions.totalDocs}</span>
        </Link>
        <Link className="ab__kpi" href={ADMIN_ROUTES.importJobs}>
          <span className="ab__kpi-label">{t('adm.kpi.todayImports')}</span>
          <span className="ab__kpi-value">{stats.todayImports}</span>
        </Link>
        <Link className="ab__kpi" href={ADMIN_ROUTES.materials}>
          <span className="ab__kpi-label">{t('adm.kpi.materials')}</span>
          <span className="ab__kpi-value">{materials.totalDocs}</span>
        </Link>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.kpi.weekRate')}</span>
          <span className="ab__kpi-value">{percent(stats.weekSuccessRate)}</span>
        </div>
      </section>

      <div className="ab__grid">
        <section className="ab__card">
          <h2>{t('adm.todo.title')}</h2>
          {todos.length === 0 ? (
            <p className="ab__empty">{t('adm.todo.clear')}</p>
          ) : (
            todos.map((todo) => (
              <Link className={`ab__todo${todo.tone ? ` ab__todo--${todo.tone}` : ''}`} href={todo.href} key={todo.text}>
                <span className="ab__todo-count">{todo.count}</span>
                <span className="ab__todo-text">{t(todo.text)}</span>
              </Link>
            ))
          )}
          <p className="ab__empty">
            {countText(locale, 'adm.customers', customers.totalDocs)} · {countText(locale, 'adm.actors', users.totalDocs)}
          </p>
        </section>

        <section className="ab__card">
          <h2>{t('adm.health.title')}</h2>
          <div className="ab__health">
            {checks.map((check) => (
              <div className="ab__check" key={check.key}>
                <span className="ab__check-name">
                  <span className={`ab__dot ab__dot--${check.state.ok ? 'ok' : 'danger'}`} />
                  {check.name}
                </span>
                <span className={`ab__check-state ab__check-state--${check.state.ok ? 'ok' : 'danger'}`}>
                  {check.state.ok ? 'OK' : <span className="ab__check-message">{check.state.message}</span>}
                </span>
              </div>
            ))}
          </div>
          <p className="ab__empty">{health.ok ? t('adm.health.ok') : t('adm.health.degraded')}</p>
        </section>

        <section className="ab__card">
          <div className="ab__card-head">
            <h2>{t('adm.recent.title')}</h2>
            <Link className="ab__more" href={ADMIN_ROUTES.importJobs}>{t('adm.viewAll')}</Link>
          </div>
          <ul className="ab__list">
            {stats.recentJobs.map((job) => (
              <li className="ab__row" key={job.id}>
                <span className="ab__row-main">
                  <Link className="ab__row-title" href={adminDocumentRoute(ADMIN_ROUTES.importJobs, job.id)} title={job.filename || t(jobTypeKeys[job.jobType] || '') || job.jobType}>
                    {job.filename || t(jobTypeKeys[job.jobType] || '') || job.jobType}
                  </Link>
                </span>
                <span className="ab__row-side">
                  <span className={`ab-pill ab-pill--${statusTone(job.status) || 'warn'}`}>{t(`status.${job.status}`)}</span>
                  <span className="ab__row-note">{formatDateTime(job.createdAt, locale)}</span>
                </span>
              </li>
            ))}
            {stats.recentJobs.length === 0 && <li className="ab__empty">{t('adm.empty')}</li>}
          </ul>
        </section>

        <section className="ab__card">
          <div className="ab__card-head">
            <h2>{t('adm.activity.title')}</h2>
            <Link className="ab__more" href={ADMIN_ROUTES.auditLogs}>{t('adm.viewAll')}</Link>
          </div>
          <ul className="ab__list">
            {activity.map((item) => (
              <li className="ab__row" key={item.id}>
                <span className="ab__row-main">
                  <span className="ab__row-title">{named('audit.action', item.action) || '—'}</span>
                  <span className="ab__row-note">{[named('audit.module', item.module), item.targetType].filter(Boolean).join(' · ')} · {actorLabel(item)}</span>
                </span>
                <span className="ab__row-side">{formatDateTime(item.createdAt, locale)}</span>
              </li>
            ))}
            {activity.length === 0 && <li className="ab__empty">{t('adm.empty')}</li>}
          </ul>
        </section>
      </div>
    </div>
  )
}
