import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { ADMIN_ROUTES, adminListRoute, importJobRoute } from '@/lib/adminRoutes'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { emptyDashboard, jobTypeKeys, loadDashboardStats, percent } from '@/lib/dashboard/stats'
import { getT } from '@/i18n/server'
import { formatDateTime } from '@/lib/utils/datetime'
import { getPayloadClient } from '@/lib/payload'
import { listComparableBoms, listVersionPairs, type ComparableBomOption } from '@/modules/bom'
import { loadReviewKpi, type ReviewQueueKpi } from '@/modules/review'

// 复核队列的数字取不到时（查询失败）按 0 显示，与下面总览统计的容错口径一致
const emptyReviewKpi: ReviewQueueKpi = { open: 0, overdue: 0, unclaimed: 0, mine: 0, dueSoon: 0, openRows: 0, completedThisWeek: 0, pendingApproval: 0 }

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const staff = can(user, 'admin.access')
  const canReadBom = can(user, 'bom.read')
  // 复核队列的整体情况（待处理、超期）：只有看得到 BOM 的人才查、才出这张卡片——与侧边栏的入口同一个判断；
  // 查询失败时按 0 显示，不让总览整页报错
  const reviewKpi = canReadBom ? await loadReviewKpi(user).catch(() => emptyReviewKpi) : emptyReviewKpi
  const data = await loadDashboardStats(user).catch(() => emptyDashboard)
  // 类 Git Diff 的 BOM 对比（清单第 190 节）：总览上直接给入口。现成可对比的版本对取得到就列出来（查询失败按没有处理）
  const comparable: ComparableBomOption[] = canReadBom
    ? await listComparableBoms(await getPayloadClient(), user).catch(() => [])
    : []
  const versionPairs = listVersionPairs(comparable)
  const jobsHref = staff ? ADMIN_ROUTES.importJobs : '/bom-import'
  const firstReview = data.worklist[0] ? `/bom/${data.worklist[0].id}?status=needs_review` : '#worklist'
  // 匹配率取最近一次已完成的运行。还没有这样的运行时（首次匹配进行中，或上一次运行失败）显示「—」，
  // 悬停说明原因——它与左边的客户列相邻，不带说明时容易被看成客户缺失
  const matchRate = (value: number | null) =>
    value === null ? <span title={t('dash.noCompletedRun')}>—</span> : `${Math.round(value * 100)}%`

  const metrics = [
    { label: t('dash.todayImports'), value: data.todayImports, link: jobsHref, danger: false },
    { label: t('dash.pendingRows'), value: data.pendingRows, link: firstReview, danger: false },
    // 待复核的 BOM 出自复核队列（口径见 /review 页的说明）；有超期时标红
    ...(canReadBom ? [{ label: t('dash.reviewQueue'), value: reviewKpi.open, link: '/review', danger: reviewKpi.overdue > 0 }] : []),
    // 等我审批的 BOM（四眼审批，阶段 3-5）：只给有「复核：四眼审批」权限点的人看，有待办时标红
    ...(canReadBom && can(user, 'review.approve')
      ? [{ label: t('dash.approvalQueue'), value: reviewKpi.pendingApproval, link: '/review?status=approval', danger: reviewKpi.pendingApproval > 0 }]
      : []),
    { label: t('dash.weekSuccessRate'), value: percent(data.weekSuccessRate), link: '', danger: false },
    // 失败任务：直接进后台里按状态筛好的任务列表
    {
      label: t('dash.failedJobs'),
      value: data.failedJobs,
      link: staff && data.failedJobs > 0 ? adminListRoute(ADMIN_ROUTES.importJobs, { status: { equals: 'failed' } }) : jobsHref,
      danger: data.failedJobs > 0,
    },
  ]

  const rowStyle = { alignItems: 'center', display: 'flex', gap: 8, justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' } as const
  const ellipsis = { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const

  return (
    <>
      <PageTitle title={t('page.dashboard.title')} description={t('page.dashboard.desc')} />

      <div className="inline-action" style={{ marginBottom: 12, gap: 6 }}>
        <Link className="button primary" href="/bom-import">{t('dash.linkUpload')}</Link>
        <Link className="button" href="/materials">{t('dash.linkMaterials')}</Link>
        {canReadBom && <Link className="button" data-testid="dash-link-compare" href="/bom/compare">{t('nav.bomCompare')}</Link>}
        {staff && <Link className="button" href={ADMIN_ROUTES.importJobs}>{t('dash.linkJobs')}</Link>}
        {staff && <Link className="button" href={ADMIN_ROUTES.auditLogs}>{t('dash.linkAudit')}</Link>}
      </div>

      <div className="metric-grid">
        {metrics.map((metric) => (
          <div className="card" key={metric.label}>
            <span className="muted">{metric.label}</span>
            <div className="metric-value" style={metric.danger ? { color: 'var(--danger)' } : undefined}>
              {metric.link ? <Link href={metric.link}>{metric.value}</Link> : metric.value}
            </div>
          </div>
        ))}
        <div className="card">
          <span className="muted">{t('dash.latestRule')}</span>
          {/* 版本号可能很长：单行省略，完整值放 title */}
          <div className="metric-value compact mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={data.latestRuleCode || undefined}>
            {data.latestRuleCode ? (staff ? <Link href={ADMIN_ROUTES.ruleVersions}>{data.latestRuleCode}</Link> : data.latestRuleCode) : '—'}
          </div>
        </div>
      </div>

      {/* BOM 对比：三种对比的入口与现成可对比的版本对（点一下就并排看差异） */}
      {canReadBom && (
        <section className="panel" data-testid="dash-compare" id="compare" style={{ marginBottom: 14 }}>
          <div className="rq-panel-head">
            <h3 style={{ margin: 0 }}>{t('dash.compare.title')}</h3>
            <Link className="button sm" href="/bom/compare">
              {t('nav.bomCompare')} →
            </Link>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 10px' }}>{t('dash.compare.desc')}</p>
          <div className="inline-action" style={{ marginBottom: versionPairs.length > 0 ? 10 : 0 }}>
            <Link className="button sm" href="/bom/compare">{t('dash.compare.versions')}</Link>
            <Link className="button sm" href="/bom/compare?mode=files">{t('dash.compare.files')}</Link>
          </div>
          {versionPairs.length > 0 ? (
            <ul className="cmp-pair-list">
              {versionPairs.slice(0, 3).map((pair) => (
                <li className="cmp-pair-row" data-testid="dash-compare-pair" key={pair.key}>
                  <span className="cmp-pair-path">
                    <span className="mono">{pair.base.versionLabel}</span>
                    <span aria-hidden="true" className="muted"> → </span>
                    <span className="mono">{pair.target.versionLabel}</span>
                    <span className="muted cmp-pair-meta">
                      {pair.target.customerName} · {t('cmp.start.pairs.newVersion')} {formatDateTime(pair.target.createdAt, locale)}
                    </span>
                  </span>
                  <Link className="button sm primary" href={`/bom/compare?base=${encodeURIComponent(pair.base.id)}&target=${encodeURIComponent(pair.target.id)}`}>
                    {t('dash.compare.open')}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted" style={{ margin: 0 }}>{t('dash.compare.empty')}</p>
          )}
        </section>
      )}

      {/* 待办优先：仍有待确认行的 BOM 置顶，「去确认」直达已按待确认筛好的详情页；整张清单在复核队列里按负责人、截止时间推进 */}
      <section className="panel" id="worklist" style={{ marginBottom: 14 }}>
        <div className="rq-panel-head">
          <h3 style={{ margin: 0 }}>{t('dash.worklist')}</h3>
          {canReadBom && (
            <Link className="button sm" href="/review">
              {t('nav.reviewQueue')} →
            </Link>
          )}
        </div>
        <p className="muted" style={{ fontSize: 12, margin: '8px 0' }}>{t('dash.worklistDesc')}</p>
        <ResizableTable storageKey="dashboard.recent">
          <table>
            <thead>
              <tr>
                <th>{t('field.bomFile')}</th>
                <th>{t('field.customer')}</th>
                <th>{t('field.matchRate')}</th>
                <th>{t('status.needs_review')}</th>
                <th title={t('dash.unmatchedHint')}>{t('dash.col.unmatched')}</th>
                <th>{t('dash.col.reviewed')}</th>
                <th>{t('rq.col.assignee')}</th>
                <th>{t('rq.col.due')}</th>
                <th style={{ whiteSpace: 'nowrap', width: '1%' }}>{t('field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {data.worklist.map((item) => (
                <tr key={item.id}>
                  <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }} title={item.versionLabel}>
                    <Link href={`/bom/${item.id}`}>{item.versionLabel}</Link>
                  </td>
                  <td>{item.customerName}</td>
                  <td className="mono-num">{matchRate(item.successRate)}</td>
                  <td className="mono-num" style={{ color: 'var(--warn)', fontWeight: 650 }}>{item.pendingRows}</td>
                  <td className="mono-num">{item.unmatchedRows || '—'}</td>
                  <td className="mono-num">{item.reviewedRows}/{item.totalRows}</td>
                  <td>{item.assigneeName || <span className="muted">{t('rq.unclaimed')}</span>}</td>
                  <td>
                    {item.dueAt ? (
                      <>
                        {item.overdue && <strong style={{ color: 'var(--danger)' }}>{t('rq.overdue')} </strong>}
                        {formatDateTime(item.dueAt, locale)}
                      </>
                    ) : (
                      <span className="muted">{t('rq.noDue')}</span>
                    )}
                  </td>
                  <td style={{ maxWidth: 'none', overflow: 'visible', whiteSpace: 'nowrap' }}>
                    <Link className="button" href={`/bom/${item.id}?status=needs_review`}>{t('dash.reviewAction')}</Link>
                  </td>
                </tr>
              ))}
              {data.worklist.length === 0 && (
                <tr>
                  <td className="muted" colSpan={9} style={{ padding: 20, textAlign: 'center' }}>{t('dash.worklistEmpty')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <div className="split-panels">
        <section className="panel">
          <h3>{t('dash.recentJobs')}</h3>
          {data.recentJobs.length > 0 ? (
            data.recentJobs.map((job) => (
              <div key={job.id} style={rowStyle}>
                <Link href={staff ? importJobRoute(job.id) : `/bom-import`} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={job.filename || t(jobTypeKeys[job.jobType] || '') || job.jobType}>
                  {job.filename || t(jobTypeKeys[job.jobType] || '') || job.jobType}
                </Link>
                <span style={{ alignItems: 'center', display: 'flex', flexShrink: 0, gap: 6 }}>
                  <StatusBadge value={job.status} />
                  <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{formatDateTime(job.createdAt, locale)}</span>
                </span>
              </div>
            ))
          ) : (
            <p className="muted">{t('dash.recentJobsEmpty')}</p>
          )}
        </section>

        <section className="panel">
          <h3>{t('dash.recentBoms')}</h3>
          {data.recentBoms.length > 0 ? (
            data.recentBoms.map((bom) => (
              <div key={bom.id} style={rowStyle}>
                <div style={{ minWidth: 0, overflow: 'hidden' }}>
                  <Link href={`/bom/${bom.id}`} style={ellipsis} title={bom.versionLabel}>{bom.versionLabel}</Link>
                  <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {bom.customerName} · {t('field.matchRate')} {matchRate(bom.successRate)}
                    {bom.pendingRows > 0 && <> · <Link href={`/bom/${bom.id}?status=needs_review`} style={{ color: 'var(--warn)' }}>{t('status.needs_review')} {bom.pendingRows}</Link></>}
                  </div>
                  <Link className="muted" data-testid="dash-recent-conversion-diff" href={`/bom/${bom.id}/diff`} style={{ fontSize: 11 }}>
                    {t('dash.compare.conversion')} →
                  </Link>
                </div>
                <StatusBadge value={bom.parseStatus} />
              </div>
            ))
          ) : (
            <p className="muted">{t('dash.recentBomsEmpty')}</p>
          )}
        </section>
      </div>
    </>
  )
}
