import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { listDeliveryLedger, loadAnalyticsReport } from '@/modules/conversion'
import {
  TRUTH_CHECK_KINDS,
  TRUTH_CHECK_MAX_BOMS,
  TRUTH_CHECK_MAX_ROWS,
  TRUTH_RECORDS_PER_CUSTOMER,
  loadTruthCheckReport,
  unmatchedReasonText,
} from '@/modules/matching'
import { UNMATCHED_REASON_META, type UnmatchedReason } from '@autobom/core/matching'

import { RunScheduledReportButton } from './ReportActions'

export const dynamic = 'force-dynamic'

// 报表洞察与交付台账（平台蓝图 4.7 / 4.8 / N7-03 + N7-04）：
// 运营指标、质量与补库建议、人员复核绩效、交付台账与定时报表；第 140 节起另有「真值表核对」（拿真值表核对匹配结果）。
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const params = await searchParams
  const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '')
  const rawTab = text(params.tab) || 'operations'
  const tab = ['operations', 'quality', 'reviewers', 'deliveries', 'truth'].includes(rawTab) ? rawTab : 'operations'
  const rawDays = Number(typeof params.days === 'string' ? params.days : 30)
  const windowDays = [7, 30, 90, 365].includes(rawDays) ? rawDays : 30

  if (!can(user, 'bom.read')) {
    return (
      <div className="card" style={{ padding: 24 }}>
        <h2>{t('rpt.deniedTitle')}</h2>
        <p className="muted">{t('rpt.deniedDesc')}</p>
      </div>
    )
  }

  const payload = await getPayloadClient()
  const isAdmin = can(user, 'admin.access')
  const [report, ledger, schedulesRes, truthReport] = await Promise.all([
    loadAnalyticsReport(payload, { user, windowDays }),
    listDeliveryLedger(payload, { user, limit: 50 }),
    isAdmin
      ? payload.find({ collection: 'scheduled-reports', sort: '-createdAt', limit: 30, user, overrideAccess: false })
      : Promise.resolve({ docs: [], totalDocs: 0 }),
    // 真值表核对要把所选客户的 BOM 整份读一遍：只在这个页签下算
    tab === 'truth'
      ? loadTruthCheckReport(payload, {
          user,
          customerId: text(params.customer) || undefined,
          bomFileId: text(params.bom) || undefined,
          kind: text(params.kind) || undefined,
          page: Number(text(params.page)) || 1,
          limit: Number(text(params.limit)) || undefined,
        })
      : Promise.resolve(null),
  ])

  const relationLabel = (val: unknown, key: string): string => {
    if (!val) return '—'
    if (typeof val === 'object' && key in (val as object)) return String((val as Record<string, unknown>)[key] || '—')
    return String(val)
  }
  // 枚举代码的叫法按「前缀.代码」取词；词典里没有这个代码的叫法时原样显示代码
  const codeLabel = (prefix: string, code: string): string => {
    const label = t(`${prefix}.${code}`)
    return label === `${prefix}.${code}` ? code : label
  }
  const days = String(windowDays)
  const fillIn = (template: string, values: Record<string, string | number>) =>
    Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), template)
  const truthBadge = (kind: string) => (kind === 'expected_mismatch' ? 'badge-danger' : 'badge-warning')
  // 真值表核对的筛选链接：带着当前的客户与 BOM，只换类型；不带当前页
  const truthHref = (next: { kind?: string }) => {
    const search = new URLSearchParams({ tab: 'truth' })
    if (truthReport?.customerId) search.set('customer', truthReport.customerId)
    if (truthReport?.bomFileId) search.set('bom', truthReport.bomFileId)
    const kind = next.kind ?? truthReport?.kind ?? ''
    if (kind) search.set('kind', kind)
    return `/reports?${search.toString()}`
  }

  return (
    <div data-testid="reports-page">
      <PageTitle
        action={
          <div style={{ display: 'flex', gap: 6 }}>
            {[7, 30, 90].map((d) => (
              <Link
                className={`button sm${windowDays === d ? ' primary' : ''}`}
                href={`/reports?tab=${tab}&days=${d}`}
                key={d}
              >
                {t('rpt.lastDays').replace('{days}', String(d))}
              </Link>
            ))}
          </div>
        }
        description={t('page.reports.desc')}
        title={t('page.reports.title')}
      />

      <div className="kpi-grid" style={{ marginBottom: 16 }}>
        <div className="card kpi-card">
          <div className="kpi-label">{t('rpt.kpi.boms')}</div>
          <div className="kpi-value mono">
            {report.operations.totalBoms} / {report.operations.deliveredBoms}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('rpt.kpi.matchRate')}</div>
          <div className="kpi-value mono">{report.operations.averageMatchRatePct}%</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('rpt.kpi.cycle')}</div>
          <div className="kpi-value mono">
            {report.operations.averageCycleHours !== null ? `${report.operations.averageCycleHours}h` : '—'} /{' '}
            {report.operations.slaOnTimeRatePct !== null ? `${report.operations.slaOnTimeRatePct}%` : '—'}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('rpt.kpi.deliveries')}</div>
          <div className="kpi-value mono">{ledger.totalDocs}</div>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        <Link className={`tab${tab === 'operations' ? ' active' : ''}`} href={`/reports?tab=operations&days=${windowDays}`}>
          {t('rpt.tab.operations')}
        </Link>
        <Link className={`tab${tab === 'quality' ? ' active' : ''}`} href={`/reports?tab=quality&days=${windowDays}`}>
          {t('rpt.tab.quality')}
        </Link>
        <Link className={`tab${tab === 'reviewers' ? ' active' : ''}`} href={`/reports?tab=reviewers&days=${windowDays}`}>
          {t('rpt.tab.reviewers').replace('{n}', String(report.reviewers.length))}
        </Link>
        <Link className={`tab${tab === 'deliveries' ? ' active' : ''}`} href={`/reports?tab=deliveries&days=${windowDays}`}>
          {t('rpt.tab.deliveries').replace('{n}', String(ledger.totalDocs))}
        </Link>
        <Link className={`tab${tab === 'truth' ? ' active' : ''}`} href="/reports?tab=truth">
          {t('rpt.tab.truth')}
        </Link>
      </div>

      {tab === 'operations' && (
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ marginBottom: 10 }}>{t('rpt.trendTitle').replace('{days}', days)}</h3>
          <ResizableTable storageKey="reports.trend">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('rpt.col.date')}</th>
                  <th>{t('rpt.col.boms')}</th>
                  <th>{t('rpt.col.rows')}</th>
                  <th>{t('rpt.col.matched')}</th>
                  <th>{t('rpt.col.matchRate')}</th>
                </tr>
              </thead>
              <tbody>
                {report.operations.dailyTrend.map((pt) => (
                  <tr key={pt.date}>
                    <td className="mono">{pt.date}</td>
                    <td className="mono">{pt.boms}</td>
                    <td className="mono">{pt.rows}</td>
                    <td className="mono">{pt.matchedRows}</td>
                    <td className="mono">{pt.matchRatePct}%</td>
                  </tr>
                ))}
                {report.operations.dailyTrend.length === 0 && (
                  <tr>
                    <td className="muted" colSpan={5}>
                      {t('rpt.trendEmpty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </div>
      )}

      {tab === 'quality' && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('rpt.confidenceTitle')}</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <span className="badge badge-success">{t('rpt.confidenceHigh').replace('{n}', String(report.quality.confidenceBreakdown.high))}</span>
              <span className="badge badge-warning">{t('rpt.confidenceMedium').replace('{n}', String(report.quality.confidenceBreakdown.medium))}</span>
              <span className="badge badge-danger">{t('rpt.confidenceLow').replace('{n}', String(report.quality.confidenceBreakdown.low))}</span>
              <span className="badge">
                {t('rpt.manualOverride')
                  .replace('{pct}', String(report.quality.manualOverrideRatePct))
                  .replace('{count}', String(report.quality.manualOverrideCount))
                  .replace('{total}', String(report.quality.totalReviewedRows))}
              </span>
            </div>
            <p className="muted" data-testid="reports-unmatched-basis" style={{ marginTop: 10 }}>
              {t('rpt.unmatchedBasis').replace('{n}', String(report.quality.unmatchedRows))}
            </p>
            {report.quality.unmatchedReasons.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {report.quality.unmatchedReasons.map((r) => {
                  // 原因代码认得才显示叫法（取法与匹配运行详情页一致），认不出的原样显示代码
                  const code = r.reason as UnmatchedReason
                  return (
                    <span className="badge" key={r.reason}>
                      {UNMATCHED_REASON_META[code] ? unmatchedReasonText(code, locale) : r.reason}: <strong className="mono">{r.count}</strong>
                    </span>
                  )
                })}
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 16 }} data-testid="reports-quality-trend">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <h3 style={{ marginBottom: 10 }}>{t('rpt.trend.daily.title')}</h3>
              <div style={{ display: 'flex', gap: 6 }}>
                <a className="button sm" data-testid="reports-export-trend" href={`/api/reports/quality-export?kind=trend&windowDays=${windowDays}`}>
                  {t('rpt.export.trend')}
                </a>
                <a className="button sm" data-testid="reports-export-replenishment" href={`/api/reports/quality-export?kind=replenishment&windowDays=${windowDays}`}>
                  {t('rpt.export.replenishment')}
                </a>
              </div>
            </div>
            <ResizableTable storageKey="reports.quality-trend">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('rpt.trend.daily.date')}</th>
                    <th>{t('rpt.trend.daily.boms')}</th>
                    <th>{t('rpt.trend.daily.rows')}</th>
                    <th>{t('rpt.trend.daily.matched')}</th>
                    <th>{t('rpt.trend.daily.needsReview')}</th>
                    <th>{t('rpt.trend.daily.manual')}</th>
                    <th>{t('rpt.trend.daily.matchRate')}</th>
                  </tr>
                </thead>
                <tbody data-testid="reports-quality-trend-rows">
                  {report.quality.dailyTrend.map((pt) => (
                    <tr key={pt.date}>
                      <td className="mono">{pt.date}</td>
                      <td className="mono">{pt.boms}</td>
                      <td className="mono">{pt.rows}</td>
                      <td className="mono">{pt.matchedRows}</td>
                      <td className="mono">{pt.needsReviewRows}</td>
                      <td className="mono">{pt.manualOverrideCount}</td>
                      <td className="mono">{pt.matchRatePct}%</td>
                    </tr>
                  ))}
                  {report.quality.dailyTrend.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={7}>
                        {t('rpt.trend.daily.empty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>

          <div className="card" style={{ padding: 16 }} data-testid="reports-quality-breakdown">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <h3 style={{ marginBottom: 10 }}>{t('rpt.breakdown.title')}</h3>
              <div style={{ display: 'flex', gap: 6 }}>
                <a className="button sm" data-testid="reports-export-by-customer" href={`/api/reports/quality-export?kind=by-customer&windowDays=${windowDays}`}>
                  {t('rpt.export.byCustomer')}
                </a>
                <a className="button sm" data-testid="reports-export-by-rule-version" href={`/api/reports/quality-export?kind=by-rule-version&windowDays=${windowDays}`}>
                  {t('rpt.export.byRuleVersion')}
                </a>
              </div>
            </div>
            <h4 style={{ marginBottom: 6 }}>{t('rpt.breakdown.byCustomer')}</h4>
            <ResizableTable storageKey="reports.quality-by-customer">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('rpt.breakdown.name')}</th>
                    <th>{t('rpt.trend.daily.boms')}</th>
                    <th>{t('rpt.trend.daily.rows')}</th>
                    <th>{t('rpt.trend.daily.matched')}</th>
                    <th>{t('rpt.trend.daily.matchRate')}</th>
                  </tr>
                </thead>
                <tbody data-testid="reports-breakdown-customer-rows">
                  {report.quality.breakdown.byCustomer.map((row) => (
                    <tr key={`c-${row.key}`}>
                      <td>{row.name || '—'}</td>
                      <td className="mono">{row.boms}</td>
                      <td className="mono">{row.rows}</td>
                      <td className="mono">{row.matchedRows}</td>
                      <td className="mono">{row.matchRatePct}%</td>
                    </tr>
                  ))}
                  {report.quality.breakdown.byCustomer.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={5}>
                        {t('rpt.trend.daily.empty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
            <h4 style={{ marginBottom: 6, marginTop: 12 }}>{t('rpt.breakdown.byRuleVersion')}</h4>
            <ResizableTable storageKey="reports.quality-by-rule-version">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('rpt.breakdown.name')}</th>
                    <th>{t('rpt.trend.daily.boms')}</th>
                    <th>{t('rpt.trend.daily.rows')}</th>
                    <th>{t('rpt.trend.daily.matched')}</th>
                    <th>{t('rpt.trend.daily.matchRate')}</th>
                  </tr>
                </thead>
                <tbody data-testid="reports-breakdown-rule-version-rows">
                  {report.quality.breakdown.byRuleVersion.map((row) => (
                    <tr key={`r-${row.key}`}>
                      <td className="mono">{row.name || '—'}</td>
                      <td className="mono">{row.boms}</td>
                      <td className="mono">{row.rows}</td>
                      <td className="mono">{row.matchedRows}</td>
                      <td className="mono">{row.matchRatePct}%</td>
                    </tr>
                  ))}
                  {report.quality.breakdown.byRuleVersion.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={5}>
                        {t('rpt.trend.daily.empty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('rpt.unmatchedTitle')}</h3>
            <p className="muted" style={{ marginBottom: 8 }}>
              {t('rpt.unmatchedNote')}
            </p>
            <ResizableTable storageKey="reports.unmatched">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('rpt.col.signature')}</th>
                    <th>{t('rpt.col.sampleDesc')}</th>
                    <th>{t('rpt.col.samplePackage')}</th>
                    <th>{t('rpt.col.occurrences')}</th>
                    <th>{t('rpt.col.bomCount')}</th>
                    <th>{t('rpt.col.reason')}</th>
                    <th>{t('rpt.col.action')}</th>
                  </tr>
                </thead>
                <tbody data-testid="reports-unmatched-rows">
                  {report.quality.topUnmatchedItems.map((item) => {
                    const reasonCode = (item.reason || '') as UnmatchedReason
                    const reasonLabel = item.reason
                      ? UNMATCHED_REASON_META[reasonCode]
                        ? unmatchedReasonText(reasonCode, locale)
                        : item.reason
                      : '—'
                    return (
                      <tr key={item.signature}>
                        <td className="mono">{item.signature}</td>
                        <td>{item.sampleDescription || '—'}</td>
                        <td className="mono">{item.samplePackage || '—'}</td>
                        <td className="mono">{item.occurrences}</td>
                        <td className="mono">{item.bomCount}</td>
                        <td>{reasonLabel}</td>
                        <td>
                          <Link className="button sm" href={`/materials?q=${encodeURIComponent(item.signature)}`}>
                            {t('rpt.findMaterial')}
                          </Link>
                        </td>
                      </tr>
                    )
                  })}
                  {report.quality.topUnmatchedItems.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={7}>
                        {t('rpt.unmatchedEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>
        </div>
      )}

      {tab === 'reviewers' && (
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ marginBottom: 10 }}>{t('rpt.reviewersTitle')}</h3>
          <ResizableTable storageKey="reports.reviewers">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('rpt.col.reviewer')}</th>
                  <th>{t('rpt.col.reviewedRows')}</th>
                  <th>{t('rpt.col.confirmed')}</th>
                  <th>{t('rpt.col.manualBind')}</th>
                  <th>{t('rpt.col.rejected')}</th>
                  <th>{t('rpt.col.overturned')}</th>
                  <th>{t('rpt.col.overturnRate')}</th>
                </tr>
              </thead>
              <tbody>
                {report.reviewers.map((r) => (
                  <tr key={r.userId}>
                    <td className="mono">{r.email}</td>
                    <td className="mono">{r.reviewedRows}</td>
                    <td className="mono">{r.confirmedCount}</td>
                    <td className="mono">{r.manualBindCount}</td>
                    <td className="mono">{r.rejectedCount}</td>
                    <td className="mono">{r.overturnedCount}</td>
                    <td className="mono">{r.overturnRatePct}%</td>
                  </tr>
                ))}
                {report.reviewers.length === 0 && (
                  <tr>
                    <td className="muted" colSpan={7}>
                      {t('rpt.reviewersEmpty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </div>
      )}

      {tab === 'deliveries' && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('rpt.ledgerTitle').replace('{n}', String(ledger.totalDocs))}</h3>
            <ResizableTable storageKey="reports.ledger">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('rpt.col.deliveryNo')}</th>
                    <th>BOM</th>
                    <th>{t('rpt.col.customer')}</th>
                    <th>{t('rpt.col.status')}</th>
                    <th>{t('rpt.col.recipient')}</th>
                    <th>{t('rpt.col.deliveredAt')}</th>
                    <th>{t('rpt.col.package')}</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.docs.map((rec) => {
                    const pkgId =
                      rec.packageFile && typeof rec.packageFile === 'object' && 'id' in rec.packageFile
                        ? String(rec.packageFile.id)
                        : String(rec.packageFile || '')
                    return (
                      <tr key={rec.id}>
                        <td className="mono">{rec.deliveryNo}</td>
                        <td>{relationLabel(rec.bomFile, 'versionLabel')}</td>
                        <td>{relationLabel(rec.customer, 'name')}</td>
                        <td>{codeLabel('rpt.status', rec.status)}</td>
                        <td>{rec.recipient || '—'}</td>
                        <td className="mono">{formatDateTime(rec.deliveredAt, locale)}</td>
                        <td>
                          {pkgId ? (
                            <a className="button sm" href={`/api/stored-files/${pkgId}/download`}>
                              {t('rpt.downloadPackage')}
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {ledger.docs.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={7}>
                        {t('rpt.ledgerEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>

          {isAdmin && (
            <div className="card" style={{ padding: 16 }}>
              <div style={{ alignItems: 'center', display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <h3>{t('rpt.schedulesTitle').replace('{n}', String(schedulesRes.totalDocs))}</h3>
                <Link className="button sm" href="/admin/collections/scheduled-reports">
                  {t('rpt.configureSchedules')}
                </Link>
              </div>
              <ResizableTable storageKey="reports.schedules">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('rpt.col.name')}</th>
                      <th>{t('rpt.col.type')}</th>
                      <th>Cron</th>
                      <th>{t('rpt.col.windowDays')}</th>
                      <th>{t('rpt.col.status')}</th>
                      <th>{t('rpt.col.lastRun')}</th>
                      <th>{t('rpt.col.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedulesRes.docs.map((s) => (
                      <tr key={s.id}>
                        <td>{s.name}</td>
                        <td className="mono">{codeLabel('rpt.reportType', s.reportType)}</td>
                        <td className="mono">{s.cronExpression}</td>
                        <td className="mono">{s.windowDays}</td>
                        <td>{s.isActive ? t('rpt.enabled') : t('rpt.disabled')}</td>
                        <td className="mono">{s.lastRunAt ? formatDateTime(s.lastRunAt, locale) : t('rpt.neverRun')}</td>
                        <td>
                          <RunScheduledReportButton reportId={String(s.id)} />
                        </td>
                      </tr>
                    ))}
                    {schedulesRes.docs.length === 0 && (
                      <tr>
                        <td className="muted" colSpan={7}>
                          {t('rpt.schedulesEmpty')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </ResizableTable>
            </div>
          )}
        </div>
      )}

      {/* ── 真值表核对（清单第 140 节）：真值表对得上位号的行里，首选候选与真值表说的对不上的行 ── */}
      {tab === 'truth' && truthReport && (
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ marginBottom: 6 }}>{t('rpt.truth.title')}</h3>
          <p className="muted" style={{ marginBottom: 12 }}>
            {t('rpt.truth.desc')}
          </p>
          <form className="filter-bar" method="get">
            <input name="tab" type="hidden" value="truth" />
            {/* 三个下拉是只设默认值的不受控组件：带上以当前值为准的 key，点指标上的链接换筛选（客户端跳转）之后下拉才跟着变 */}
            <div className="field">
              <label htmlFor="truth-filter-customer">{t('rpt.col.customer')}</label>
              <select defaultValue={truthReport.customerId ?? ''} id="truth-filter-customer" key={`customer:${truthReport.customerId ?? ''}`} name="customer">
                {truthReport.customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>{`${customer.name} · ${customer.truthRecords}`}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="truth-filter-bom">BOM</label>
              <select
                defaultValue={truthReport.bomFileId ?? ''}
                disabled={truthReport.boms.length === 0}
                id="truth-filter-bom"
                key={`bom:${truthReport.bomFileId ?? ''}`}
                name="bom"
              >
                <option value="">{t('rpt.truth.allBoms')}</option>
                {truthReport.boms.map((bom) => (
                  <option key={bom.id} value={bom.id}>{`${bom.versionLabel} · ${bom.rowCount}`}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="truth-filter-kind">{t('rpt.truth.filter.kind')}</label>
              <select defaultValue={truthReport.kind} id="truth-filter-kind" key={`kind:${truthReport.kind}`} name="kind">
                <option value="">{t('rpt.truth.allKinds')}</option>
                {TRUTH_CHECK_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`rpt.truth.kind.${kind}`)}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit">{t('common.filter')}</button>
            <Link className="button" href="/reports?tab=truth">
              {t('common.reset')}
            </Link>
          </form>

          {truthReport.customers.length === 0 ? (
            <p className="muted" data-testid="truth-empty" style={{ padding: 24, textAlign: 'center' }}>
              {t('rpt.truth.empty.customers')}
            </p>
          ) : (
            <>
              <p className="muted" data-testid="truth-summary" style={{ margin: '12px 0 6px' }}>
                {fillIn(t('rpt.truth.summary'), { expected: truthReport.expected, hits: truthReport.hits })}
                {truthReport.uncheckable > 0 && ` ${countText(locale, 'rpt.truth.note.uncheckable', truthReport.uncheckable)}`}
              </p>
              {truthReport.limitReached && (
                <p className="muted" style={{ margin: '0 0 6px' }}>
                  {countText(locale, 'rpt.truth.note.limit', truthReport.bomsChecked, { maxBoms: TRUTH_CHECK_MAX_BOMS, maxRows: TRUTH_CHECK_MAX_ROWS })}
                </p>
              )}
              {truthReport.truthTruncated && (
                <p className="muted" style={{ margin: '0 0 6px' }}>
                  {fillIn(t('rpt.truth.note.truthLimit'), { limit: TRUTH_RECORDS_PER_CUSTOMER })}
                </p>
              )}
              {/* 指标名单独包一层（.rpt-truth-label）：英文走查按它采集界面文字，不碰单元格里的数据 */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '8px 0' }}>
                <span className="badge">
                  <span className="rpt-truth-label">{`${t('rpt.truth.kpi.boms')}: `}</span>
                  <strong className="mono">{truthReport.bomsChecked}</strong>
                </span>
                <span className="badge">
                  <span className="rpt-truth-label">{`${t('rpt.truth.kpi.consistent')}: `}</span>
                  <strong className="mono">{truthReport.consistent}</strong>
                </span>
                {TRUTH_CHECK_KINDS.map((kind) => (
                  <Link className={`badge ${truthBadge(kind)}`} href={truthHref({ kind })} key={kind}>
                    <span className="rpt-truth-label">{`${t(`rpt.truth.kind.${kind}`)}: `}</span>
                    <strong className="mono">{truthReport.counts[kind]}</strong>
                  </Link>
                ))}
                <span className="badge">
                  <span className="rpt-truth-label">{`${t('rpt.truth.kpi.uncertain')}: `}</span>
                  <strong className="mono">{truthReport.uncertain}</strong>
                </span>
              </div>
              <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
                {t('rpt.truth.legend')}
              </p>

              <ResizableTable storageKey="reports.truth">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('rpt.truth.filter.kind')}</th>
                      <th>BOM</th>
                      <th>{t('field.rowNo')}</th>
                      <th>{t('field.refdes')}</th>
                      <th>{t('field.description')}</th>
                      <th>{t('rpt.truth.col.truth')}</th>
                      <th>{t('rpt.truth.col.top')}</th>
                      <th>{t('field.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {truthReport.rows.map((row) => (
                      <tr key={`${row.bomFileId}:${row.bomRowId}`}>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span className={`badge ${truthBadge(row.kind)}`}>{t(`rpt.truth.kind.${row.kind}`)}</span>
                        </td>
                        <td style={{ maxWidth: 220, whiteSpace: 'nowrap' }} title={row.versionLabel}>
                          <Link href={`/bom/${row.bomFileId}`}>{row.versionLabel}</Link>
                        </td>
                        <td className="mono">{row.rowNo}</td>
                        <td className="mono">{row.refdes || '—'}</td>
                        <td style={{ maxWidth: 280 }} title={row.description}>
                          {row.description || '—'}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {row.truthCategory && <span className="badge">{`${t('adm.benchmark.colCategory')} ${row.truthCategory}`}</span>}{' '}
                          {row.expectedMaterial && (
                            <span className="badge" title={row.expectedMaterial.name}>
                              {`${t('feat.truth-tables.s3.title')} ${row.expectedMaterial.code}`}
                            </span>
                          )}
                          {!row.truthCategory && !row.expectedMaterial && '—'}
                        </td>
                        <td title={row.top?.name || undefined}>
                          {row.top ? (
                            <>
                              <span className="mono" style={{ fontWeight: 600 }}>{row.top.code || row.top.materialId}</span>
                              {row.top.category && ` · ${row.top.category}`}
                              {row.top.source && ` · ${codeLabel('source', row.top.source)}`}
                              {row.top.score !== null && ` · ${row.top.score}`}
                            </>
                          ) : (
                            <span className="muted">{t('rpt.truth.kind.no_candidate')}</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <Link className="button sm" href={`/bom/${row.bomFileId}?row=${row.bomRowId}`}>
                            {t('rpt.truth.openRow')}
                          </Link>
                        </td>
                      </tr>
                    ))}
                    {truthReport.rows.length === 0 && (
                      <tr>
                        <td className="muted" colSpan={8} style={{ padding: 24, textAlign: 'center' }}>
                          {t('rpt.truth.empty.rows')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </ResizableTable>
              <ListPager
                basePath="/reports"
                limit={truthReport.limit}
                page={truthReport.page}
                // 翻页的链接带着当前的客户、BOM 与类型：不带的话翻到第二页就回到了默认的客户
                params={{
                  bom: truthReport.bomFileId ?? undefined,
                  customer: truthReport.customerId ?? undefined,
                  kind: truthReport.kind || undefined,
                  tab: 'truth',
                }}
                totalDocs={truthReport.totalRows}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
}
