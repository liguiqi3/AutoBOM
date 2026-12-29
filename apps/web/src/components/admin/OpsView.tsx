import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { can } from '@/lib/access/policy'
import { formatDateTime } from '@/lib/utils/datetime'
import { loadSystemDiagnostics } from '@/lib/diagnostics'
import { registrationPrerequisites } from '@/lib/settings'
import { loadQueueMonitor } from '@/lib/queue/monitor'
import { metricsTokenConfigured } from '@/lib/metrics/token'
import type { User } from '@/payload-types'
import { listRecentRequestErrors, requestErrorAccountLabels } from '@/modules/platform'

import { QueueJobActionButton } from './QueueJobActionButton'
import { RequestErrorLookup } from './RequestErrorLookup'

const capacityLevelKey = (level: 'ok' | 'warn' | 'critical'): string =>
  level === 'critical' ? 'adm.ops.capTrendLevel.critical' : level === 'warn' ? 'adm.ops.capTrendLevel.warn' : 'adm.ops.capTrendLevel.ok'

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

// Payload 后台「平台运维台」自定义视图（/admin/ops，蓝图阶段 6：N6-02 任务监控 + N6-03 存储与诊断）。
// 需登录且具备 admin.access；任务重试按钮仅对具备 jobs.retry 的账号显示，清理按钮仅对 data.maintain 显示。
export const OpsView = async ({ initPageResult }: AdminViewServerProps) => {
  const { req } = initPageResult
  const user = req.user as User | undefined
  const locale = localeOf(req.i18n?.language)
  const t = (key: string) => translate(locale, key)

  const canRetry = can(user, 'jobs.retry')
  const canMaintain = can(user, 'data.maintain')
  const canEditSettings = can(user, 'roles.manage')
  // 进入后台的权限点由后台布局的门禁把关；这里只看队列那张表自己的权限点（与 /api/admin/queues 的读取一致）
  const canReadJobs = can(user, 'jobs.read')

  const [monitor, diag, registration] = await Promise.all([loadQueueMonitor(), loadSystemDiagnostics(), registrationPrerequisites()])

  // 接口错误记录（清单第 141 节）：最近 20 条列在这里，按追踪号查的那一块在客户端组件里。
  // 查不出来（比如还没跑迁移）时不让整页报错，按没有记录显示
  const recentErrors = user ? await listRecentRequestErrors(req.payload, user).catch(() => []) : []
  const accountLabels: Record<string, string> = recentErrors.length > 0 ? await requestErrorAccountLabels(req.payload, recentErrors).catch(() => ({})) : {}
  const failedJobs = monitor.queues.flatMap((q) => q.recentFailed)
  const capacity = diag.capacity
  const connectionPct = capacity.database.maxConnections > 0 ? Math.round((capacity.database.totalConnections / capacity.database.maxConnections) * 100) : 0
  const readinessParts = [
    `PAYLOAD_SERVER_URL: ${capacity.env.payloadServerUrlConfigured ? t('adm.ops.capConfigured') : t('adm.ops.capMissing')}`,
    `REDIS_URL: ${capacity.env.redisConfigured ? t('adm.ops.capConfigured') : t('adm.ops.capMissing')}`,
    `${capacity.env.objectStorage === 's3' ? 'S3' : t('adm.ops.capLocalStorage')}`,
  ]

  return (
    <div className="ab" data-testid="admin-ops-view">
      <header className="ab__head">
        <div>
          <h1>{t('adm.ops.title')}</h1>
          <p>{t('adm.ops.desc')}</p>
        </div>
        <div className="ab__actions">
          <Link className="ab__link" data-testid="ops-integrations-link" href="/admin/integrations">
            {t('adm.ops.linkIntegrations')}
          </Link>
          {/* 数据维护（v0.43.0）：存储对账与孤儿对象回收、保留期。入口对能进后台的人都显示，页内数据与操作要 data.maintain */}
          <Link className="ab__link" data-testid="ops-maintenance-link" href="/admin/maintenance">
            {t('adm.link.maintenance')}
          </Link>
          {canEditSettings && (
            <Link className="ab__link" data-testid="ops-settings-link" href="/admin/globals/system-settings">
              {t('adm.ops.linkSettings')}
            </Link>
          )}
          <Link className="ab__link" href="/admin/collections/import-jobs">
            {t('nav.importJobs')}
          </Link>
          <Link className="ab__link" href="/admin">
            {t('nav.dashboard')}
          </Link>
        </div>
      </header>

      {/* 系统诊断 KPI */}
      <section className="ab__kpis" aria-label={t('adm.ops.diagTitle')} data-testid="ops-diag-kpis">
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.ops.version')}</span>
          <span className="ab__kpi-value mono">v{diag.appVersion}</span>
        </div>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.ops.migrations')}</span>
          <span className="ab__kpi-value mono">
            {diag.migrationsCount} (#{diag.latestBatch})
          </span>
        </div>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.ops.storageUsed')}</span>
          <span className="ab__kpi-value mono">
            {formatBytes(diag.storage.totalBytes)} ({diag.storage.totalFiles})
          </span>
        </div>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.ops.bomLocks')}</span>
          <span className="ab__kpi-value mono">{diag.activeBomLocks}</span>
        </div>
        <div className={`ab__kpi${diag.health.ok ? '' : ' ab__kpi--danger'}`}>
          <span className="ab__kpi-label">{t('adm.ops.health')}</span>
          <span className="ab__kpi-value">{diag.health.ok ? 'OK' : 'DEGRADED'}</span>
        </div>
      </section>

      {/* 容量与多实例（清单第 209 节）：数据库连接、会话、每进程连接池与多实例就绪项一屏看清 */}
      <section className="ab__panel" data-testid="ops-capacity-section" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.capTitle')}</h2>
        <p className="ab__muted" style={{ marginBottom: 8 }}>
          {t('adm.ops.capDesc')}
        </p>
        <div className="ab__kpis">
          <div className={`ab__kpi${connectionPct >= 80 ? ' ab__kpi--danger' : ''}`} data-testid="ops-cap-connections">
            <span className="ab__kpi-label">{t('adm.ops.capConnections')}</span>
            <span className="ab__kpi-value mono">
              {capacity.database.totalConnections} / {capacity.database.maxConnections}
            </span>
          </div>
          <div className="ab__kpi" data-testid="ops-cap-active">
            <span className="ab__kpi-label">{t('adm.ops.capActive')}</span>
            <span className="ab__kpi-value mono">{capacity.database.activeConnections}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-cap-pool">
            <span className="ab__kpi-label">{t('adm.ops.capPerInstance')}</span>
            <span className="ab__kpi-value mono">
              {capacity.database.payloadPoolMax} + {capacity.database.sharedPoolMax}
            </span>
          </div>
          <div className="ab__kpi" data-testid="ops-cap-instances">
            <span className="ab__kpi-label">{t('adm.ops.capInstances')}</span>
            <span className="ab__kpi-value mono">{capacity.database.estimatedInstances}</span>
          </div>
          <div className={`ab__kpi${capacity.sessions.expired > 0 ? ' ab__kpi--danger' : ''}`} data-testid="ops-cap-sessions">
            <span className="ab__kpi-label">{t('adm.ops.capSessions')}</span>
            <span className="ab__kpi-value mono">
              {capacity.sessions.active} / {capacity.sessions.expired}
            </span>
          </div>
        </div>
        <ResizableTable className="ab__table-wrap" storageKey="admin.ops.capacity" style={{ marginTop: 10 }}>
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.ops.capColItem')}</th>
                <th>{t('adm.ops.capColValue')}</th>
                <th>{t('adm.ops.capColNote')}</th>
              </tr>
            </thead>
            <tbody data-testid="ops-capacity-rows">
              <tr>
                <td>{t('adm.ops.capRowLimit')}</td>
                <td className="mono">
                  {capacity.database.maxConnections} ({t('adm.ops.capReserved')} {capacity.database.reservedConnections})
                </td>
                <td className="ab__muted">POSTGRES_MAX_CONNECTIONS</td>
              </tr>
              <tr>
                <td>{t('adm.ops.capRowNow')}</td>
                <td className="mono">
                  {capacity.database.totalConnections} / {capacity.database.currentDatabaseConnections}
                </td>
                <td className="ab__muted">
                  {t('adm.ops.capNowNote')
                    .replace('{active}', String(capacity.database.activeConnections))
                    .replace('{idle}', String(capacity.database.idleConnections))
                    .replace('{idleTx}', String(capacity.database.idleInTransactionConnections))
                    .replace('{waiting}', String(capacity.database.waitingConnections))}
                </td>
              </tr>
              <tr>
                <td>{t('adm.ops.capRowPool')}</td>
                <td className="mono">
                  {capacity.database.payloadPoolMax} + {capacity.database.sharedPoolMax} = {capacity.database.perInstanceConnections}
                </td>
                <td className="ab__muted">PAYLOAD_DB_POOL_MAX / APP_DB_POOL_MAX</td>
              </tr>
              <tr>
                <td>{t('adm.ops.capRowEstimate')}</td>
                <td className="mono">{capacity.database.estimatedInstances}</td>
                <td className="ab__muted">{t('adm.ops.capEstimateNote')}</td>
              </tr>
              <tr>
                <td>{t('adm.ops.capRowSessions')}</td>
                <td className="mono">
                  {capacity.sessions.active} / {capacity.sessions.expired} / {capacity.sessions.total}
                </td>
                <td className="ab__muted">{t('adm.ops.capSessionsNote')}</td>
              </tr>
              <tr data-testid="ops-cap-readiness">
                <td>{t('adm.ops.capRowReadiness')}</td>
                <td className="mono">{readinessParts.join(' · ')}</td>
                <td className="ab__muted">{t('adm.ops.capReadinessNote')}</td>
              </tr>
            </tbody>
          </table>
        </ResizableTable>
        {capacity.sessions.topAccounts.length > 0 && (
          <div data-testid="ops-cap-top-sessions" style={{ marginTop: 10 }}>
            <h3>{t('adm.ops.capTopSessions')}</h3>
            <ul className="ab__list">
              {capacity.sessions.topAccounts.map((account) => (
                <li className="ab__row" key={account.userId}>
                  <span className="ab__row-main">
                    <Link className="ab__row-title" href={`/admin/collections/users/${account.userId}`}>
                      {account.email}
                    </Link>
                    <span className="ab__row-note">
                      {t('adm.ops.capTopSessionsItem')
                        .replace('{active}', String(account.active))
                        .replace('{expired}', String(account.expired))
                        .replace('{total}', String(account.total))}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="ab__muted" style={{ marginTop: 8 }}>
          <Link className="ab__link" href="/docs/deploy/production#scale" target="_blank">
            {t('adm.ops.capGuide')}
          </Link>
        </p>
      </section>

      {/* 容量与会话趋势（v2.39.0）：最近 14 天的每日容量快照（Worker 每天采一次）与告警阈值（系统设置里改） */}
      <section className="ab__panel" data-testid="ops-capacity-trend-section" style={{ marginTop: 18 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <h2>{t('adm.ops.capTrendTitle')}</h2>
          <div className="ab__actions">
            <a className="ab__link" data-testid="ops-cap-trend-export" href="/api/admin/diagnostics/capacity-trend" download>
              {t('adm.ops.capTrendExport')}
            </a>
          </div>
        </div>
        <p className="ab__muted" style={{ marginBottom: 8 }}>
          {t('adm.ops.capTrendDesc')
            .replace('{warn}', String(diag.capacityTrend.alertSettings.warnPct))
            .replace('{critical}', String(diag.capacityTrend.alertSettings.criticalPct))}
        </p>
        <div className="ab__kpis" data-testid="ops-cap-trend-summary">
          <div className={`ab__kpi${diag.capacityTrend.summary.level === 'critical' ? ' ab__kpi--danger' : ''}`} data-testid="ops-cap-trend-peak">
            <span className="ab__kpi-label">{t('adm.ops.capTrendPeak')}</span>
            <span className="ab__kpi-value mono">{diag.capacityTrend.summary.peakConnectionPct}%</span>
          </div>
          <div className="ab__kpi" data-testid="ops-cap-trend-sessions">
            <span className="ab__kpi-label">{t('adm.ops.capTrendPeakSessions')}</span>
            <span className="ab__kpi-value mono">{diag.capacityTrend.summary.peakSessionExpired}</span>
          </div>
          <div className={`ab__kpi${diag.capacityTrend.summary.level === 'warn' || diag.capacityTrend.summary.level === 'critical' ? ' ab__kpi--danger' : ''}`} data-testid="ops-cap-trend-level">
            <span className="ab__kpi-label">{t('adm.ops.capTrendLevel')}</span>
            <span className="ab__kpi-value">{t(capacityLevelKey(diag.capacityTrend.summary.level))}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-cap-trend-days">
            <span className="ab__kpi-label">{t('adm.ops.capTrendRecordedDays')}</span>
            <span className="ab__kpi-value mono">
              {diag.capacityTrend.points.filter((point) => point.recorded).length} / {diag.capacityTrend.points.length}
            </span>
          </div>
        </div>
        {diag.capacityTrend.points.some((point) => point.recorded) ? (
          <ResizableTable className="ab__table-wrap" storageKey="admin.ops.capacity-trend" style={{ marginTop: 10 }}>
            <table className="ab__table">
              <thead>
                <tr>
                  <th>{t('adm.ops.capTrendColDay')}</th>
                  <th>{t('adm.ops.capTrendColConnections')}</th>
                  <th>{t('adm.ops.capTrendColPct')}</th>
                  <th>{t('adm.ops.capTrendColSessions')}</th>
                  <th>{t('adm.ops.capTrendColExpired')}</th>
                  <th>{t('adm.ops.capTrendColInstances')}</th>
                  <th>{t('adm.ops.capTrendColLevel')}</th>
                </tr>
              </thead>
              <tbody data-testid="ops-cap-trend-rows">
                {diag.capacityTrend.points.map((point) => {
                  const level = point.recorded
                    ? point.connectionPct >= diag.capacityTrend.alertSettings.criticalPct
                      ? 'critical'
                      : point.connectionPct >= diag.capacityTrend.alertSettings.warnPct
                        ? 'warn'
                        : 'ok'
                    : null
                  return (
                    <tr key={point.day} data-testid={`ops-cap-trend-day-${point.day}`} data-recorded={point.recorded ? '1' : '0'}>
                      <td className="mono">{point.day}</td>
                      <td className="mono">
                        {point.recorded ? `${point.totalConnections} / ${point.maxConnections}` : t('adm.ops.capTrendNoData')}
                      </td>
                      <td className="mono">{point.recorded ? `${point.connectionPct}%` : '—'}</td>
                      <td className="mono">{point.recorded ? point.sessionsTotal : '—'}</td>
                      <td className="mono">{point.recorded ? point.sessionsExpired : '—'}</td>
                      <td className="mono">{point.recorded ? point.estimatedInstances : '—'}</td>
                      <td>{level ? t(capacityLevelKey(level)) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        ) : (
          <p className="ab__muted" data-testid="ops-cap-trend-empty">
            {t('adm.ops.capTrendEmpty')}
          </p>
        )}
        <p className="ab__muted" style={{ marginTop: 8 }}>
          {t('adm.ops.capTrendHint')}
        </p>
      </section>

      {/* 自助注册的前置条件（清单第 208 节）：开关、邮件 / 短信通道、邀请码与条款版本一屏看清；不满足时写明差哪一项 */}
      <section className="ab__panel" data-testid="ops-registration-prerequisites" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.regTitle')}</h2>
        <p className="ab__muted" style={{ marginBottom: 8 }}>
          {t('adm.ops.regDesc')}
        </p>
        <div className="ab__kpis">
          <div className={`ab__kpi${registration.open ? '' : ' ab__kpi--danger'}`} data-testid="ops-reg-status">
            <span className="ab__kpi-label">{t('adm.ops.regStatus')}</span>
            <span className="ab__kpi-value">{registration.open ? t('adm.ops.regOpen') : t('adm.ops.regClosed')}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-reg-enabled">
            <span className="ab__kpi-label">{t('adm.ops.regSetting')}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{registration.enabled ? t('adm.ops.regEnabled') : t('adm.ops.regDisabled')}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-reg-email">
            <span className="ab__kpi-label">{t('adm.ops.regEmail')}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{registration.emailChannel ? t('adm.ops.regChannelReady') : t('adm.ops.regChannelMissing')}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-reg-sms">
            <span className="ab__kpi-label">{t('adm.ops.regSms')}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{registration.smsChannel ? t('adm.ops.regChannelReady') : t('adm.ops.regChannelMissing')}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-reg-invite">
            <span className="ab__kpi-label">{t('adm.ops.regInvite')}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{registration.inviteRequired ? t('adm.ops.regInviteRequired') : t('adm.ops.regInviteOptional')}</span>
          </div>
          <div className="ab__kpi" data-testid="ops-reg-terms">
            <span className="ab__kpi-label">{t('adm.ops.regTerms')}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{registration.termsVersion}</span>
          </div>
        </div>
        <p className="ab__muted" data-testid="ops-reg-hint" style={{ marginTop: 10 }}>
          {registration.open ? t('adm.ops.regHintOpen') : registration.enabled ? t('adm.ops.regHintChannels') : t('adm.ops.regHintDisabled')}
        </p>
      </section>

      {/* 按追踪号查接口错误（清单第 141 节）：接口回 500 时响应里带着追踪号，管理员凭它查是哪个接口、什么时候、什么原因 */}
      <section className="ab__panel" data-testid="ops-request-errors" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.requestErrorsTitle')}</h2>
        <p className="ab__muted" style={{ marginBottom: 8 }}>
          {t('adm.ops.requestErrorsDesc')}
        </p>
        <RequestErrorLookup />
        <h3 style={{ marginTop: 16 }}>{t('adm.ops.requestErrorsRecent')}</h3>
        {recentErrors.length === 0 ? (
          <p className="ab__muted" data-testid="ops-request-errors-empty">
            {t('adm.ops.requestErrorsRecentEmpty')}
          </p>
        ) : (
          <ResizableTable className="ab__table-wrap" storageKey="admin.ops.request-errors">
            <table className="ab__table">
              <thead>
                <tr>
                  <th>{t('field.time')}</th>
                  <th>{t('adm.ops.requestErrorsEndpoint')}</th>
                  <th>{t('adm.ops.requestErrorsTrackingId')}</th>
                  <th>{t('adm.ops.requestErrorsStatus')}</th>
                  <th>{t('adm.ops.requestErrorsError')}</th>
                  <th>{t('adm.ops.requestErrorsAccount')}</th>
                  <th>{t('adm.ops.requestErrorsVersion')}</th>
                </tr>
              </thead>
              <tbody data-testid="ops-request-errors-rows">
                {recentErrors.map((item) => {
                  const errorText = [item.errorName, item.errorMessage].filter(Boolean).join(': ') || item.errorCode || t('adm.ops.requestErrorsNotRecorded')
                  return (
                    <tr key={item.id}>
                      <td className="mono">{formatDateTime(item.createdAt, locale)}</td>
                      <td className="mono">{item.method && item.path ? `${item.method} ${item.path}` : t('adm.ops.requestErrorsNotRecorded')}</td>
                      <td className="mono">
                        <Link className="ab__row-title" href={`/admin/collections/request-errors/${item.id}`}>
                          {item.requestId}
                        </Link>
                      </td>
                      <td className="mono">{item.status ?? '—'}</td>
                      <td className="ab-lookup__cell" title={errorText}>
                        {errorText}
                      </td>
                      <td>
                        {item.userId ? (
                          <Link className="ab__link" href={`/admin/collections/users/${item.userId}`}>
                            {accountLabels[item.userId] ?? item.userId}
                          </Link>
                        ) : (
                          t('adm.ops.requestErrorsNoAccount')
                        )}
                      </td>
                      <td className="mono">{item.appVersion ?? '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        )}
      </section>

      {/* 监控指标端点（v0.40.0）：地址、当前的鉴权方式，配了抓取令牌时顺带给一份 Prometheus 抓取配置 */}
      <section className="ab__panel" data-testid="ops-metrics-endpoint" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.metricsTitle')}</h2>
        <p className="ab__muted" style={{ marginBottom: 8 }}>
          <span className="mono">GET /api/metrics</span>
          {t('adm.ops.metricsFormat')}
          {metricsTokenConfigured() ? t('adm.ops.metricsTokenOn') : t('adm.ops.metricsTokenOff')}
        </p>
        {metricsTokenConfigured() && (
          <pre
            className="mono"
            data-testid="ops-metrics-scrape-config"
            style={{ fontSize: 12, lineHeight: 1.5, margin: '0 0 8px', overflowX: 'auto', whiteSpace: 'pre' }}
          >
            {`scrape_configs:
  - job_name: autobom
    metrics_path: /api/metrics
    authorization:
      type: Bearer
      credentials: <METRICS_TOKEN>`}
          </pre>
        )}
        <Link className="ab__link" href="/docs/deploy/production#metrics" target="_blank">
          {t('adm.ops.metricsGuide')}
        </Link>
      </section>

      {/* 队列监控（与 /api/admin/queues 的读取一样要 jobs.read） */}
      <section className="ab__panel" data-testid="ops-queues-section" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.queuesTitle')}</h2>
        {!canReadJobs ? (
          <p className="ab__muted">{t('adm.ops.queuesDenied')}</p>
        ) : !monitor.available ? (
          <p className="ab__muted">{monitor.error || t('adm.ops.queueUnavailable')}</p>
        ) : (
          <>
            <div
              data-testid="ops-outbox-summary"
              style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', marginBottom: 10 }}
            >
              <span className="ab__muted" style={{ fontSize: 13 }}>
                {t('adm.ops.outboxSummary')
                  .replace('{pending}', String(monitor.outbox.pending))
                  .replace('{failed}', String(monitor.outbox.failed))
                  .replace('{dispatched}', String(monitor.outbox.dispatchedLast24h))}
              </span>
              {canRetry && (monitor.outbox.pending > 0 || monitor.outbox.failed > 0) && (
                <QueueJobActionButton
                  action="flush_outbox"
                  busyLabel={t('common.busy')}
                  failedLabel={t('adm.ops.actionFailed')}
                  label={t('adm.ops.outboxFlush')}
                />
              )}
            </div>
            <ResizableTable className="ab__table-wrap" storageKey="admin.ops.queues">
            <table className="ab__table">
              <thead>
                <tr>
                  <th>{t('adm.ops.col.queue')}</th>
                  <th>{t('adm.ops.col.waiting')}</th>
                  <th>{t('adm.ops.col.active')}</th>
                  <th>{t('adm.ops.col.delayed')}</th>
                  <th>{t('adm.ops.col.completed')}</th>
                  <th>{t('adm.ops.col.failed')}</th>
                </tr>
              </thead>
              <tbody>
                {monitor.queues.map((q) => (
                  <tr key={q.name}>
                    <td className="mono">{q.name}</td>
                    <td className="mono">{q.waiting}</td>
                    <td className="mono">{q.active}</td>
                    <td className="mono">{q.delayed}</td>
                    <td className="mono">{q.completed}</td>
                    <td className="mono" style={q.failed > 0 ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                      {q.failed}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
          </>
        )}

        <h3 style={{ marginTop: 16 }}>{t('adm.ops.failedTitle')} ({failedJobs.length})</h3>
        {failedJobs.length === 0 ? (
          <p className="ab__muted">{t('adm.ops.noFailed')}</p>
        ) : (
          <ResizableTable className="ab__table-wrap" storageKey="admin.ops.failed-jobs">
            <table className="ab__table">
              <thead>
                <tr>
                  <th>{t('adm.ops.col.queue')}</th>
                  <th>ID</th>
                  <th>{t('adm.ops.col.reason')}</th>
                  <th>{t('field.time')}</th>
                  <th>{t('field.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {failedJobs.map((job) => (
                  <tr key={`${job.queue}-${job.id}`}>
                    <td className="mono">{job.queue}</td>
                    <td className="mono">{job.id}</td>
                    <td>{job.failedReason || '—'}</td>
                    <td className="mono">{job.timestamp ? formatDateTime(job.timestamp, locale) : '—'}</td>
                    <td>
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        {canRetry && (
                          <QueueJobActionButton
                            action="retry"
                            busyLabel={t('common.busy')}
                            failedLabel={t('adm.ops.actionFailed')}
                            jobId={job.id}
                            label={t('adm.ops.retry')}
                            queue={job.queue}
                          />
                        )}
                        {canMaintain && (
                          <QueueJobActionButton
                            action="remove"
                            busyLabel={t('common.busy')}
                            failedLabel={t('adm.ops.actionFailed')}
                            jobId={job.id}
                            label={t('adm.ops.remove')}
                            queue={job.queue}
                          />
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        )}
      </section>

      {/* 存储用量与分布 */}
      <section className="ab__panel" data-testid="ops-storage-section" style={{ marginTop: 18 }}>
        <h2>
          {t('adm.ops.storageTitle')} ({diag.storage.backend.toUpperCase()} · {diag.storage.bucket})
        </h2>
        <p className="ab__muted" style={{ marginBottom: 10 }}>
          {diag.storage.endpoint}
          {' · '}
          {/* 一句话里嵌着「数据维护」的链接：{link} 的两边各是一段文字，按语言取（adm.ops.storageNote） */}
          {(() => {
            const [before, after] = t('adm.ops.storageNote').split('{link}')
            return (
              <>
                {before}
                <Link href="/admin/maintenance">{t('adm.link.maintenance')}</Link>
                {after}
              </>
            )
          })()}
        </p>
        <ResizableTable className="ab__table-wrap" storageKey="admin.ops.storage">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.ops.col.sourceType')}</th>
                <th>{t('adm.ops.col.fileCount')}</th>
                <th>{t('adm.ops.col.size')}</th>
              </tr>
            </thead>
            <tbody>
              {diag.storage.bySource.map((row) => (
                <tr key={row.sourceType}>
                  <td className="mono">{row.sourceType}</td>
                  <td className="mono">{row.fileCount}</td>
                  <td className="mono">{formatBytes(row.totalBytes)}</td>
                </tr>
              ))}
              {diag.storage.bySource.length === 0 && (
                <tr>
                  <td className="ab__muted" colSpan={3}>
                    {t('adm.ops.emptyStorage')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>

        {/* 对象浏览：最大的 20 个文件，点名称进文件库里的那一条 */}
        {diag.storage.largestFiles.length > 0 && (
          <>
            <h3 style={{ marginTop: 14 }}>{t('adm.ops.largestTitle')}</h3>
            <ResizableTable className="ab__table-wrap" storageKey="admin.ops.largest-files">
              <table className="ab__table">
                <thead>
                  <tr>
                    <th>{t('adm.ops.col.file')}</th>
                    <th>{t('adm.ops.col.sourceType')}</th>
                    <th>{t('adm.ops.col.size')}</th>
                    <th>{t('field.time')}</th>
                  </tr>
                </thead>
                <tbody data-testid="ops-largest-files">
                  {diag.storage.largestFiles.map((file) => (
                    <tr key={file.id}>
                      <td>
                        <Link className="ab__row-title" href={`/admin/collections/stored-files/${file.id}`}>
                          {file.originalFilename}
                        </Link>
                      </td>
                      <td className="mono">{file.sourceType}</td>
                      <td className="mono">{formatBytes(file.size)}</td>
                      <td className="mono">{formatDateTime(file.createdAt, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResizableTable>
          </>
        )}
      </section>

      {/* 运行环境、迁移与消息渠道诊断 */}
      <section className="ab__panel" data-testid="ops-env-section" style={{ marginTop: 18 }}>
        <h2>{t('adm.ops.diagTitle')}</h2>
        <div className="ab__table-wrap">
          <table className="ab__table">
            <tbody>
              <tr>
                <td>Node.js / Platform</td>
                <td className="mono">
                  {diag.nodeVersion} · {diag.platform} · RSS {diag.memoryRssMb} MB
                </td>
              </tr>
              <tr>
                <td>PostgreSQL</td>
                <td className="mono">
                  {diag.postgresVersion} · {diag.health.checks.database.ok ? 'OK' : diag.health.checks.database.message}
                </td>
              </tr>
              <tr>
                <td>Redis</td>
                <td className="mono">{diag.health.checks.redis.ok ? 'OK' : diag.health.checks.redis.message}</td>
              </tr>
              <tr>
                <td>Object Storage</td>
                <td className="mono">{diag.health.checks.objectStorage.ok ? 'OK' : diag.health.checks.objectStorage.message}</td>
              </tr>
              <tr>
                <td>Messaging</td>
                <td className="mono">
                  email={diag.messaging.channels.email.provider} · sms={diag.messaging.channels.sms.provider} · im={diag.messaging.channels.im.provider}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3 style={{ marginTop: 14 }}>{t('adm.ops.recentMigrations')}</h3>
        <ResizableTable className="ab__table-wrap" storageKey="admin.ops.migrations">
          <table className="ab__table">
            <thead>
              <tr>
                <th>Migration</th>
                <th>Batch</th>
                <th>{t('field.time')}</th>
              </tr>
            </thead>
            <tbody>
              {diag.recentMigrations.map((m) => (
                <tr key={m.name}>
                  <td className="mono">{m.name}</td>
                  <td className="mono">#{m.batch}</td>
                  <td className="mono">{formatDateTime(m.createdAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
      </section>
    </div>
  )
}
