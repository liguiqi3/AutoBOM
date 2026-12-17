import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { formatDateTime } from '@/lib/utils/datetime'
import { getOwnedApiKeysUsage } from '@/modules/platform'

export const dynamic = 'force-dynamic'

// 我的 API 用量（v0.42.0）：密钥的主人不调接口也能看到自己名下全部密钥的用量——
// 每日转化额度、今天用了多少、近 7 天逐日的数，以及 CSV 导出（口径与 GET /api/v1/usage 一致）。别人的密钥不会出现在这里。
// 额度提醒的通知也指向这一页
const WINDOW_DAYS = 7

// 今日转化占额度的比例：到了提醒阈值（80%）用警告色，用完了用危险色，与 Worker 发提醒的口径一致
const quotaTone = (used: number, quota: number): '' | 'warn' | 'danger' => {
  if (used >= quota) return 'danger'
  if (used >= Math.max(1, Math.ceil((quota * 80) / 100))) return 'warn'
  return ''
}

export default async function AccountApiUsagePage() {
  const user = await requireAuthenticatedUser()
  const report = await getOwnedApiKeysUsage(String(user.id), { days: WINDOW_DAYS })
  const { locale, t } = await getT()
  const orderedDays = [...report.history].reverse()
  const limited = report.keys.filter((key) => key.dailyConversionQuota !== null)
  // 有限额的密钥里用得最满的那一把：一眼看到「哪把快用完了」
  const fullest = limited
    .map((key) => ({ key, ratio: key.todayUsage.conversions / (key.dailyConversionQuota as number) }))
    .sort((a, b) => b.ratio - a.ratio)[0]
  const days = String(report.days)

  return (
    <div data-testid="account-api-usage-page">
      <PageTitle
        description={t('page.apiUsage.desc')}
        title={t('page.apiUsage.title')}
        action={
          <div className="inline-action" style={{ gap: 6 }}>
            {[7, 30, 90].map((span) => (
              <a
                className={`button${span === WINDOW_DAYS ? ' primary' : ''}`}
                data-testid={`api-usage-export-${span}`}
                download
                href={`/api/v1/usage/export?days=${span}`}
                key={span}
              >
                {t('usage.exportDays').replace('{days}', String(span))}
              </a>
            ))}
          </div>
        }
      />

      <p className="muted" data-testid="api-usage-window" style={{ marginTop: 0 }}>
        {t('usage.window')
          .replace('{tz}', report.timeZone)
          .replace('{days}', days)
          .replace('{today}', report.today)
          .replace('{time}', formatDateTime(report.quotaResetsAt, locale))}
      </p>

      <div className="metric-grid">
        <div className="card">
          <span className="muted">{t('usage.todayRequests')}</span>
          <div className="metric-value" data-testid="api-usage-today-requests">
            {report.history[report.history.length - 1]?.requests ?? 0}
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('usage.todayConversions')}</span>
          <div className="metric-value" data-testid="api-usage-today-conversions">
            {report.history[report.history.length - 1]?.conversions ?? 0}
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('usage.todayRows')}</span>
          <div className="metric-value">{report.history[report.history.length - 1]?.convertedRows ?? 0}</div>
        </div>
        <div className="card">
          <span className="muted">{t('usage.todayLimitedDenied')}</span>
          <div className="metric-value">
            {report.history[report.history.length - 1]?.rateLimited ?? 0} / {report.history[report.history.length - 1]?.denied ?? 0}
          </div>
        </div>
      </div>

      {report.keys.length === 0 ? (
        <div className="card" data-testid="api-usage-empty" style={{ marginTop: 12 }}>
          <h3>{t('usage.emptyTitle')}</h3>
          <p className="muted">{t('usage.emptyDesc')}</p>
        </div>
      ) : (
        <>
          {fullest && (
            <p className="muted" data-testid="api-usage-fullest" style={{ marginTop: 12 }}>
              {t('usage.fullest')
                .replace('{name}', fullest.key.name)
                .replace('{used}', String(fullest.key.todayUsage.conversions))
                .replace('{quota}', String(fullest.key.dailyConversionQuota))
                .replace('{percent}', String(Math.min(100, Math.round(fullest.ratio * 100))))}
            </p>
          )}

          <ResizableTable storageKey="api-usage.keys" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>{t('usage.col.key')}</th>
                  <th>{t('usage.col.status')}</th>
                  <th>{t('usage.col.quota')}</th>
                  <th>{t('usage.col.today')}</th>
                  <th>{t('usage.col.requests').replace('{days}', days)}</th>
                  <th>{t('usage.col.conversions').replace('{days}', days)}</th>
                </tr>
              </thead>
              <tbody>
                {report.keys.map((key) => {
                  const quota = key.dailyConversionQuota
                  const percent = quota === null ? 0 : Math.min(100, Math.round((key.todayUsage.conversions / quota) * 100))
                  return (
                    <tr data-testid={`api-usage-key-${key.keyPrefix}`} key={key.keyId}>
                      <td>
                        <div>{key.name}</div>
                        <code className="muted">{key.keyPrefix}</code>
                      </td>
                      <td>
                        <span className={`status ${key.isActive ? 'ok' : ''}`}>{key.isActive ? t('usage.enabled') : t('usage.disabled')}</span>
                      </td>
                      <td>{quota === null ? t('usage.unlimited') : quota}</td>
                      <td>
                        {quota === null ? (
                          key.todayUsage.conversions
                        ) : (
                          <>
                            <span data-testid={`api-usage-quota-${key.keyPrefix}`}>{`${key.todayUsage.conversions} / ${quota}`}</span>
                            <div
                              aria-hidden="true"
                              style={{
                                background: 'var(--panel-soft)',
                                borderRadius: 3,
                                height: 6,
                                marginTop: 6,
                                overflow: 'hidden',
                                width: 160,
                              }}
                            >
                              <div
                                style={{
                                  background:
                                    quotaTone(key.todayUsage.conversions, quota) === 'danger'
                                      ? 'var(--danger)'
                                      : quotaTone(key.todayUsage.conversions, quota) === 'warn'
                                        ? 'var(--warn)'
                                        : 'var(--info)',
                                  height: '100%',
                                  width: `${percent}%`,
                                }}
                              />
                            </div>
                            {key.quotaAlerts.length > 0 && (
                              // 今天已经提醒过主人（站内通知与邮件）的阈值：额度调整之后同一档会再提醒一次。每一档后面带百分号，档与档之间的分隔按语言
                              <div className="muted" data-testid={`api-usage-alerts-${key.keyPrefix}`} style={{ marginTop: 4 }}>
                                {t('usage.alertedToday').replace('{levels}', key.quotaAlerts.join(locale === 'zh' || locale === 'ja' ? '%、' : '%, '))}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td>{key.totals.requests}</td>
                      <td>{key.totals.conversions}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        </>
      )}

      <h3 style={{ fontSize: 15, margin: '16px 0 8px' }}>{t('usage.recentDays').replace('{days}', days)}</h3>
      <ResizableTable storageKey="api-usage.daily">
        <table>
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
          <tbody data-testid="api-usage-days">
            {orderedDays.map((day) => (
              <tr key={day.day}>
                <td>
                  <code>{day.day}</code>
                  {day.day === report.today && t('usage.today')}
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
      <p className="muted">
        {t('usage.accountHintPrefix')}
        <Link href="/account/security">{t('page.accountSecurity.title')}</Link>
        {t('usage.accountHintSuffix')}
      </p>
    </div>
  )
}
