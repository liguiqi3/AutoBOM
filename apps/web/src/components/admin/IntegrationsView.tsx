import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import type { Locale } from '@/i18n/config'
import { listSeparator } from '@/i18n/format'
import { localeOf, translatorOf, type Translator } from '@/i18n/language'
import { can } from '@/lib/access/policy'
import { formatDateTime } from '@/lib/utils/datetime'
import { getIntegrationHealthMetrics } from '@/modules/integrations'
import { getApiUsageOverview } from '@/modules/platform'
import type { User } from '@/payload-types'

import {
  ApiKeyQuotaEditor,
  IssueApiKeyPanel,
  ReplayFailedDeliveriesButton,
  RetryDeliveryButton,
  RevokeApiKeyButton,
  TestConnectionButton,
  TestWebhookButton,
} from './IntegrationsActions'

// 开放 API 用量面板统计的天数（含今天）
const USAGE_WINDOW_DAYS = 7

// 密钥持有人在 GET /api/v1/usage 看自己的；这里给管理人员看全体密钥的（v0.41.0）。调整额度的入口在密钥表的操作列。
// 日期格式与并列项的分隔符按后台界面的语言走（六种语言之一）
const ApiUsagePanel = ({
  overview,
  language,
  t,
}: {
  overview: Awaited<ReturnType<typeof getApiUsageOverview>>
  language: Locale
  t: Translator
}) => {
  const endpoints = Object.entries(overview.endpoints).sort((a, b) => b[1] - a[1]).slice(0, 8)
  const orderedDays = [...overview.history].reverse()
  return (
    <div data-testid="api-usage-panel">
      <div style={{ alignItems: 'center', display: 'flex', fontSize: 12, gap: 12, justifyContent: 'space-between', marginBottom: 8 }}>
        <span style={{ opacity: 0.8 }}>
          {t('adm.int.usageSummary', {
            tz: overview.timeZone,
            days: overview.days,
            today: overview.today,
            time: formatDateTime(overview.quotaResetsAt, language),
            requests: overview.totals.requests,
            conversions: overview.totals.conversions,
            rows: overview.totals.convertedRows,
            limited: overview.totals.rateLimited,
            denied: overview.totals.denied,
          })}
        </span>
        {/* 全体密钥逐日的用量（含已删除的密钥），给对账与周报用 */}
        <a className="ab__link" data-testid="api-usage-export" download href="/api/admin/api-keys/usage/export?days=30" style={{ flexShrink: 0 }}>
          {t('adm.int.usageExport')}
        </a>
      </div>
      <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))' }}>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.usage-days">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('usage.col.day')}</th>
                <th>{t('usage.col.dayRequests')}</th>
                <th>{t('usage.col.dayConversions')}</th>
                <th>{t('usage.col.dayRows')}</th>
                <th>{t('usage.col.dayLimited')}</th>
                <th>{t('usage.col.dayDenied')}</th>
              </tr>
            </thead>
            <tbody>
              {orderedDays.map((day) => (
                <tr key={day.day}>
                  <td>
                    <code>{day.day}</code>
                    {day.day === overview.today && t('usage.today')}
                  </td>
                  <td>{day.requests}</td>
                  <td>{day.conversions}</td>
                  <td>{day.convertedRows}</td>
                  <td>{day.rateLimited}</td>
                  <td>{day.denied}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.usage-endpoints">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.endpoint', { days: overview.days })}</th>
                <th>{t('usage.col.dayRequests')}</th>
              </tr>
            </thead>
            <tbody>
              {endpoints.map(([name, count]) => (
                <tr key={name}>
                  <td>
                    <code>{name}</code>
                  </td>
                  <td>{count}</td>
                </tr>
              ))}
              {endpoints.length === 0 && (
                <tr>
                  <td colSpan={2}>{t('adm.int.noRequests')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </div>
      <h3 style={{ fontSize: 15, margin: '16px 0 8px' }}>{t('adm.int.byKey')}</h3>
      <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.usage-keys">
        <table className="ab__table">
          <thead>
            <tr>
              <th>{t('usage.col.key')}</th>
              <th>{t('adm.int.col.owner')}</th>
              <th>{t('usage.col.quota')}</th>
              <th>{t('usage.todayRequests')}</th>
              <th>{t('usage.todayConversions')}</th>
              <th>{t('usage.col.requests', { days: overview.days })}</th>
              <th>{t('usage.col.conversions', { days: overview.days })}</th>
              <th title={t('adm.int.col.alertedTodayHint')}>{t('adm.int.col.alertedToday')}</th>
              <th>{t('usage.col.dayLimited')}</th>
              <th>{t('usage.col.dayDenied')}</th>
            </tr>
          </thead>
          <tbody>
            {overview.keys.map((key) => {
              const quota = key.dailyConversionQuota === null ? t('usage.unlimited') : `${key.todayUsage.conversions} / ${key.dailyConversionQuota}`
              return (
                <tr key={key.keyId ?? `deleted-${key.keyPrefix}`}>
                  <td>
                    {key.name ?? t('adm.int.deletedKey')}
                    <br />
                    <code>{key.keyPrefix}…</code>
                    {key.isActive === false && <span style={{ fontSize: 12, opacity: 0.7 }}>{t('adm.int.revokedTag')}</span>}
                  </td>
                  <td>{key.ownerEmail ?? '—'}</td>
                  <td>{key.dailyConversionQuota === null ? t('usage.unlimited') : key.dailyConversionQuota}</td>
                  <td>{key.todayUsage.requests}</td>
                  <td>{quota}</td>
                  <td>{key.totals.requests}</td>
                  <td>{t('adm.int.conversionsWithRows', { conversions: key.totals.conversions, n: key.totals.convertedRows })}</td>
                  <td data-testid={key.keyId ? `apikey-alerts-${key.keyPrefix}` : undefined}>
                    {key.quotaAlerts.length > 0 ? key.quotaAlerts.map((level) => `${level}%`).join(listSeparator(language)) : '—'}
                  </td>
                  <td>{key.totals.rateLimited}</td>
                  <td>{key.totals.denied}</td>
                </tr>
              )
            })}
            {overview.keys.length === 0 && (
              <tr>
                <td colSpan={10}>{t('adm.int.noUsage')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
    </div>
  )
}

// Payload 后台「开放集成控制台」自定义视图（/admin/integrations，蓝图阶段 8 + v0.29.0 Odoo/Jira/Confluence 连接器）。
// 界面文字走应用词典、随后台语言（payload-lng，与工作台相同的六种语言）；操作列里的按钮是客户端组件，自己取词
export const IntegrationsView = async ({ initPageResult }: AdminViewServerProps) => {
  const { req } = initPageResult
  const user = req.user as User | undefined
  const language = localeOf(req.i18n?.language)
  const t = translatorOf(req)
  const canManage = can(user, 'roles.manage')

  const [keysRes, hooksRes, deliveriesRes, connectionsRes, linksRes, metrics, usage] = await Promise.all([
    req.payload.find({
      collection: 'api-keys',
      sort: '-createdAt',
      limit: 50,
      depth: 1,
      user,
      overrideAccess: false,
    }),
    req.payload.find({
      collection: 'webhooks',
      sort: '-createdAt',
      limit: 50,
      depth: 0,
      user,
      overrideAccess: false,
    }),
    req.payload.find({
      collection: 'webhook-deliveries',
      sort: '-createdAt',
      limit: 30,
      depth: 0,
      user,
      overrideAccess: false,
    }),
    req.payload.find({
      collection: 'integration-connections',
      sort: '-createdAt',
      limit: 50,
      depth: 0,
      user,
      overrideAccess: false,
    }),
    req.payload.find({
      collection: 'external-links',
      sort: '-lastSyncedAt',
      limit: 30,
      depth: 0,
      user,
      overrideAccess: false,
    }),
    getIntegrationHealthMetrics(24).catch(() => null),
    getApiUsageOverview({ days: USAGE_WINDOW_DAYS }).catch(() => null),
  ])

  const retryableDeliveries = (metrics?.webhooks.failed ?? 0) + (metrics?.webhooks.stalePending ?? 0)
  // 今日每个密钥的用量（按密钥 ID 取；今天没有用量的不在这张表里）
  const usageByKey = new Map((usage?.keys ?? []).filter((key) => key.keyId !== null).map((key) => [key.keyId as string, key]))

  return (
    <div className="ab" data-testid="admin-integrations-view">
      <header className="ab__head">
        <div>
          <h1>{t('adm.int.title')}</h1>
          <p>{t('adm.int.desc')}</p>
        </div>
        <div className="ab__actions">
          <a className="ab__link" href="/api/v1/openapi.json" rel="noreferrer" target="_blank">
            OpenAPI 3.1 JSON
          </a>
          <Link className="ab__link" href="/admin/collections/integration-connections">
            {t('adm.int.linkConnections')}
          </Link>
          <Link className="ab__link" href="/admin/collections/webhooks">
            {t('adm.int.linkWebhooks')}
          </Link>
          <Link className="ab__link" href="/admin/ops">
            {t('adm.int.linkOps')}
          </Link>
        </div>
      </header>

      {metrics && (
        <section
          className="ab__section"
          data-testid="integration-health-grid"
          style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}
        >
          <div style={{ border: '1px solid var(--theme-elevation-150)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.72 }}>{t('adm.int.health.conversions')}</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{metrics.conversions.total}</div>
            <div style={{ fontSize: 12, marginTop: 4, opacity: 0.8 }}>
              {t('adm.int.health.conversionsDetail', {
                completed: metrics.conversions.completed,
                failed: metrics.conversions.failed,
                json: metrics.conversions.apiJson,
                excel: metrics.conversions.excel,
              })}
            </div>
          </div>
          <div style={{ border: '1px solid var(--theme-elevation-150)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.72 }}>{t('adm.int.health.autoSync')}</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
              {metrics.autoSync.completedJobs} / {metrics.autoSync.totalJobs}
            </div>
            <div style={{ fontSize: 12, marginTop: 4, opacity: 0.8 }}>
              {t('adm.int.health.autoSyncDetail', {
                enabled: metrics.connections.autoSyncEnabled,
                active: metrics.connections.active,
                n: metrics.autoSync.partialJobs + metrics.autoSync.failedJobs,
              })}
            </div>
          </div>
          <div style={{ border: '1px solid var(--theme-elevation-150)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.72 }}>{t('adm.int.health.webhooks')}</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
              {metrics.webhooks.successRate !== null ? `${metrics.webhooks.successRate}%` : '—'}
            </div>
            <div style={{ fontSize: 12, marginTop: 4, opacity: 0.8 }}>
              {t('adm.int.health.webhooksDetail', {
                delivered: metrics.webhooks.delivered,
                failed: metrics.webhooks.failed,
                stale: metrics.webhooks.stalePending,
              })}
            </div>
          </div>
          <div style={{ border: '1px solid var(--theme-elevation-150)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.72 }}>{t('adm.int.health.keys')}</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
              {t('adm.int.health.keysValue', { used: metrics.apiKeys.usedInWindow, active: metrics.apiKeys.active })}
            </div>
            <div style={{ fontSize: 12, marginTop: 4, opacity: 0.8 }}>
              {t('adm.int.health.linksDetail', {
                total: metrics.externalLinks.totalInWindow,
                auto: metrics.externalLinks.autoCount,
                manual: metrics.externalLinks.manualCount,
              })}
            </div>
          </div>
        </section>
      )}

      <section className="ab__section">
        <h2>{t('adm.int.keysTitle', { n: keysRes.totalDocs })}</h2>
        {canManage && <IssueApiKeyPanel />}
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.api-keys">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.name')}</th>
                <th>{t('adm.int.col.prefix')}</th>
                <th>{t('adm.int.col.scopes')}</th>
                <th>{t('adm.int.col.rateLimit')}</th>
                <th>{t('usage.col.quota')}</th>
                <th>{t('field.status')}</th>
                <th>{t('adm.int.col.lastUsed')}</th>
                <th>{t('adm.int.col.todayUsage')}</th>
                {canManage && <th>{t('field.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {keysRes.docs.map((k) => {
                const today = usageByKey.get(String(k.id))?.todayUsage
                return (
                  <tr key={k.id}>
                    <td>{k.name}</td>
                    <td>
                      <code>{k.keyPrefix}…</code>
                    </td>
                    <td>
                      <code>{Array.isArray(k.scopes) ? k.scopes.join(', ') : ''}</code>
                    </td>
                    <td>{k.rateLimitPerMinute}</td>
                    <td>{k.dailyConversionQuota ?? t('usage.unlimited')}</td>
                    <td>{k.isActive ? t('adm.int.enabled') : t('adm.int.revoked')}</td>
                    <td>{k.lastUsedAt ? formatDateTime(k.lastUsedAt, language) : t('adm.int.neverUsed')}</td>
                    <td data-testid={`apikey-usage-${k.keyPrefix}`}>
                      {today ? t('adm.int.todayUsageValue', { requests: today.requests, conversions: today.conversions }) : t('adm.int.noUsageToday')}
                    </td>
                    {canManage && (
                      <td style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {k.isActive ? <RevokeApiKeyButton id={String(k.id)} /> : '—'}
                        <ApiKeyQuotaEditor id={String(k.id)} quota={k.dailyConversionQuota ?? null} />
                      </td>
                    )}
                  </tr>
                )
              })}
              {keysRes.docs.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 8 : 7}>{t('adm.int.noKeys')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <section className="ab__section">
        <h2>{t('adm.int.usageTitle', { days: USAGE_WINDOW_DAYS })}</h2>
        {usage ? (
          <ApiUsagePanel language={language} overview={usage} t={t} />
        ) : (
          <p role="alert" style={{ color: '#dc2626', fontSize: 13 }}>
            {t('adm.int.usageUnavailable')}
          </p>
        )}
      </section>

      <section className="ab__section">
        <h2>{t('adm.int.webhooksTitle', { n: hooksRes.totalDocs })}</h2>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.webhooks">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.name')}</th>
                <th>{t('adm.int.col.targetUrl')}</th>
                <th>{t('adm.int.col.events')}</th>
                <th>{t('field.status')}</th>
                <th>{t('adm.int.col.lastResult')}</th>
                {canManage && <th>{t('field.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {hooksRes.docs.map((h) => (
                <tr key={h.id}>
                  <td>{h.name}</td>
                  <td>
                    <code>{h.url}</code>
                  </td>
                  <td>
                    <code>{Array.isArray(h.events) ? h.events.join(', ') : ''}</code>
                  </td>
                  <td>{h.isActive ? t('adm.int.enabled') : t('adm.int.disabled')}</td>
                  <td>{h.lastStatus || t('adm.int.notDelivered')}</td>
                  {canManage && <td><TestWebhookButton id={String(h.id)} /></td>}
                </tr>
              ))}
              {hooksRes.docs.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 6 : 5}>{t('adm.int.noWebhooks')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <section className="ab__section">
        <h2>{t('adm.int.connectionsTitle', { n: connectionsRes.totalDocs })}</h2>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.connections">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.name')}</th>
                <th>{t('field.type')}</th>
                <th>{t('adm.int.col.mode')}</th>
                <th>{t('adm.int.col.baseUrl')}</th>
                <th>{t('adm.int.col.autoSync')}</th>
                <th>{t('adm.int.col.lastCheck')}</th>
                {canManage && <th>{t('field.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {connectionsRes.docs.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>
                    <code>{c.type}</code>
                  </td>
                  <td>{c.mode}</td>
                  <td>
                    <code>{c.baseUrl}</code>
                  </td>
                  <td>{c.autoSyncOnComplete ? t('adm.int.on') : t('adm.int.off')}</td>
                  <td>{c.lastStatus || t('adm.int.notTested')}</td>
                  {canManage && <td><TestConnectionButton id={String(c.id)} /></td>}
                </tr>
              ))}
              {connectionsRes.docs.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 7 : 6}>{t('adm.int.noConnections')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <section className="ab__section">
        <h2>{t('adm.int.linksTitle', { n: linksRes.totalDocs })}</h2>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.links">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.system')}</th>
                <th>{t('field.type')}</th>
                <th>{t('adm.int.col.externalKey')}</th>
                <th>{t('adm.int.col.localEntity')}</th>
                <th>{t('adm.int.col.trigger')}</th>
                <th>{t('field.status')}</th>
                <th>{t('adm.int.col.lastSync')}</th>
              </tr>
            </thead>
            <tbody>
              {linksRes.docs.map((l) => {
                const trigger =
                  l.metadata && typeof l.metadata === 'object' && (l.metadata as { trigger?: unknown }).trigger === 'auto'
                    ? t('adm.int.triggerAuto')
                    : t('adm.int.triggerManual')
                return (
                  <tr key={l.id}>
                    <td>
                      <code>{l.provider}</code>
                    </td>
                    <td>
                      <code>{l.externalType}</code>
                    </td>
                    <td>
                      {l.externalUrl ? (
                        <a href={l.externalUrl} rel="noreferrer" target="_blank">
                          <code>{l.externalKey}</code>
                        </a>
                      ) : (
                        <code>{l.externalKey}</code>
                      )}
                    </td>
                    <td>
                      <code>
                        {l.localCollection}:{l.localId}
                      </code>
                    </td>
                    <td>{trigger}</td>
                    <td>{l.syncStatus}</td>
                    <td>{formatDateTime(l.lastSyncedAt, language)}</td>
                  </tr>
                )
              })}
              {linksRes.docs.length === 0 && (
                <tr>
                  <td colSpan={7}>{t('adm.int.noLinks')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <section className="ab__section">
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>{t('adm.int.deliveriesTitle', { n: deliveriesRes.totalDocs })}</h2>
          {canManage && <ReplayFailedDeliveriesButton failedCount={retryableDeliveries} />}
        </div>
        <ResizableTable className="ab__table-wrap" storageKey="admin.integrations.deliveries">
          <table className="ab__table">
            <thead>
              <tr>
                <th>{t('adm.int.col.event')}</th>
                <th>{t('adm.int.col.targetUrl')}</th>
                <th>{t('field.status')}</th>
                <th>HTTP</th>
                <th>{t('adm.int.col.attempts')}</th>
                <th>{t('field.duration')}</th>
                <th>{t('field.time')}</th>
                {canManage && <th>{t('field.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {deliveriesRes.docs.map((d) => (
                <tr key={d.id}>
                  <td>
                    <code>{d.event}</code>
                  </td>
                  <td>
                    <code>{d.targetUrl}</code>
                  </td>
                  <td>{d.status}</td>
                  <td>{d.httpStatus ?? '—'}</td>
                  <td>{d.attempts}</td>
                  <td>{d.durationMs !== null && d.durationMs !== undefined ? `${d.durationMs}ms` : '—'}</td>
                  <td>{formatDateTime(d.createdAt, language)}</td>
                  {canManage && <td><RetryDeliveryButton id={String(d.id)} /></td>}
                </tr>
              ))}
              {deliveriesRes.docs.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 8 : 7}>{t('adm.int.noDeliveries')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>
    </div>
  )
}
