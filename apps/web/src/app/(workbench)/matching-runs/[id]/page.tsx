import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { DownloadButton } from '@/components/DownloadButton'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { confidenceText, loadMatchingRunDetail, unmatchedHintText, unmatchedReasonText } from '@/modules/matching'
import { formatDateTime } from '@/lib/utils/datetime'
import { SUBSTITUTE_SOURCES, UNMATCHED_REASON_META, type ConfidenceLevel, type UnmatchedReason } from '@autobom/core/matching'

export const dynamic = 'force-dynamic'

const sourceLabels: Record<string, string> = {
  pn: 'PN',
  precise: 'PARAM',
  gear: 'GEAR',
  rule: 'RULE',
  truth: 'TRUTH',
}

const confidenceTone: Record<ConfidenceLevel, string> = { high: 'ok', medium: 'warn', low: 'danger' }

const formatPercent = (value: number) => `${Math.round(value * 100)}%`

export default async function MatchingRunDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthenticatedUser()
  const detail = await loadMatchingRunDetail(id, user).catch(() => null)
  if (!detail) notFound()
  const { locale, t } = await getT()
  const { run, bomFile, ruleVersion, materialLibrary, stats, conversion, top1 } = detail

  return (
    <>
      <PageTitle
        title={t('run.d.title').replace('{id}', run.id.slice(0, 8))}
        description={t('run.d.desc')}
        action={<Link className="button" href="/matching-runs">{t('run.d.back')}</Link>}
      />

      <div className="metric-grid">
        <div className="card">
          <span className="muted">{t('field.status')}</span>
          <p>
            <StatusBadge value={run.status} />
          </p>
        </div>
        <div className="card">
          <span className="muted">{t('field.rate')}</span>
          <div className="metric-value">{formatPercent(stats.successRate)}</div>
        </div>
        <div className="card">
          <span className="muted">{t('field.matchedPending')}</span>
          <div className="metric-value compact">
            {stats.matchedRows} / {stats.pendingRows}
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('field.totalCandidates')}</span>
          <div className="metric-value">{stats.totalCandidates}</div>
        </div>
      </div>

      <section className="panel job-detail">
        <div>
          <span className="muted">{t('field.bomFile')}</span>
          {bomFile ? <Link href={`/bom/${bomFile.id}`}>{bomFile.versionLabel}</Link> : <strong>—</strong>}
        </div>
        <div>
          <span className="muted">{t('field.customer')}</span>
          <strong>{bomFile?.customerName || '—'}</strong>
        </div>
        <div title={ruleVersion?.versionCode || undefined}>
          <span className="muted">{t('field.ruleVersion')}</span>
          <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
            {ruleVersion?.versionCode || '—'}
          </strong>
        </div>
        {/* 物料库（清单第 205 节）：这次匹配对着哪个库的第几版；系统库的名字按界面语言取词 */}
        <div data-testid="run-material-library">
          <span className="muted">{t('field.materialLibrary')}</span>
          <strong>
            {materialLibrary
              ? `${materialLibrary.kind === 'system' ? t('lib.systemName') : materialLibrary.name} (${t('lib.revisionShort')} ${materialLibrary.revision})`
              : t('lib.systemName')}
          </strong>
        </div>
        <div>
          <span className="muted">{t('field.duration')}</span>
          <strong>{run.durationMs ? `${run.durationMs} ms` : '—'}</strong>
        </div>
        <div>
          <span className="muted">{t('field.trigger')}</span>
          <strong>{run.triggeredBy || '—'}</strong>
        </div>
        <div>
          <span className="muted">{t('field.range')}</span>
          <strong style={{ whiteSpace: 'nowrap' }}>
            {formatDateTime(run.startedAt, locale)} → {formatDateTime(run.finishedAt, locale)}
          </strong>
        </div>
        {conversion.conversionFileId && (
          <div>
            <span className="muted">{t('field.conversion')}</span>
            <DownloadButton
              filename={conversion.conversionFilename}
              href={`/api/stored-files/${conversion.conversionFileId}/download`}
              label={t('bom.download')}
            />
          </div>
        )}
      </section>

      {run.errorMessage && (
        <div className="panel" role="alert" style={{ borderColor: '#dc2626', color: '#b91c1c' }}>
          {t('run.d.error')}{run.errorMessage}
        </div>
      )}

      <section className="panel">
        <h3>{t('run.d.top1Source')}</h3>
        <ResizableTable storageKey="matching-runs.detail.sources">
          <table>
            <thead>
              <tr>
                <th>{t('field.source')}</th>
                <th>{t('field.rows')}</th>
                <th>{t('field.share')}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(stats.top1BySource).map(([source, count]) => (
                <tr key={source}>
                  <td>{sourceLabels[source] || source}</td>
                  <td>{count}</td>
                  <td>{top1.length > 0 ? formatPercent(count / top1.length) : '—'}</td>
                </tr>
              ))}
              {Object.keys(stats.top1BySource).length === 0 && (
                <tr>
                  <td colSpan={3}>{t('run.d.noTop1')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <section className="panel" data-testid="run-confidence-panel">
        <h3>{t('run.d.confidenceTitle')}</h3>
        <div className="metric-grid" style={{ marginBottom: 12 }}>
          {(['high', 'medium', 'low'] as ConfidenceLevel[]).map((level) => (
            <div className="card" key={level}>
              <span className="muted">{confidenceText(level, locale)}</span>
              <div className="metric-value">{stats.confidenceCounts[level] || 0}</div>
            </div>
          ))}
          {/* 首选并列的行（同分的候选规格不同，置信降了一级）。升级之前完成的运行没有记录，显示成「—」，不显示成 0 行 */}
          <div className="card" data-testid="run-tied-rows" title={t('run.d.tiedHint')}>
            <span className="muted">{t('run.d.tiedRows')}</span>
            <div className="metric-value">{stats.tiedRows === null ? '—' : stats.tiedRows}</div>
          </div>
        </div>
        {Object.keys(stats.unmatchedReasonCounts).length > 0 && (
          <>
            <h4 className="muted" style={{ margin: '4px 0 6px', fontSize: 13 }}>{t('run.d.unmatchedTitle')}</h4>
            <ResizableTable storageKey="matching-runs.detail.unmatched">
              <table>
                <thead>
                  <tr>
                    <th>{t('run.d.unmatchedReason')}</th>
                    <th>{t('field.rows')}</th>
                    <th>{t('run.d.unmatchedHint')}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(stats.unmatchedReasonCounts)
                    .sort((a, b) => b[1] - a[1])
                    .map(([reason, count]) => {
                      // 原因代码认得才显示叫法与提示，认不出的（历史数据里的旧代码）原样显示代码
                      const code = reason as UnmatchedReason
                      return (
                        <tr key={reason}>
                          <td data-testid="unmatched-reason-row">{UNMATCHED_REASON_META[code] ? unmatchedReasonText(code, locale) : reason}</td>
                          <td>{count}</td>
                          <td className="muted" style={{ fontSize: 12 }}>{UNMATCHED_REASON_META[code] ? unmatchedHintText(code, locale) : ''}</td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </ResizableTable>
          </>
        )}
        {/* 替代料行（客户偏好「替代料策略」）：首选是替代料的行数、各替代来源的行数，以及这次运行采用的客户策略。
            升级之前完成的运行没有记录，如实说明，不显示成 0 行 */}
        <h4 className="muted" data-testid="run-substitute-title" style={{ margin: '12px 0 6px', fontSize: 13 }}>{t('run.d.substituteTitle')}</h4>
        {stats.substituteStatsRecorded ? (
          <>
            <div className="metric-grid" style={{ marginBottom: 12 }}>
              <div className="card" data-testid="run-substitute-rows">
                <span className="muted">{t('run.d.substituteRows')}</span>
                <div className="metric-value">{stats.substituteRows}</div>
              </div>
              <div className="card">
                <span className="muted">{t('run.d.substitutePolicy')}</span>
                <div className="metric-value compact">{t(`prj.pref.sub.${stats.substitutePolicy}`)}</div>
              </div>
            </div>
            {SUBSTITUTE_SOURCES.filter((source) => (stats.substituteSourceCounts[source] || 0) > 0).map((source) => (
              <div key={source} style={{ display: 'flex', fontSize: 12.5, gap: 8, justifyContent: 'space-between', maxWidth: 360 }}>
                <span>{t(`rw.sub.source.${source}`)}</span>
                <span className="mono-num">{stats.substituteSourceCounts[source] || 0}</span>
              </div>
            ))}
          </>
        ) : (
          <p className="muted" data-testid="run-substitute-not-recorded" style={{ fontSize: 12.5, margin: 0 }}>
            {t('run.d.substituteNotRecorded')}
          </p>
        )}
      </section>

      <section className="panel">
        <h3>{t('run.d.top1Rows')}</h3>
        <ResizableTable storageKey="matching-runs.detail.rows">
          <table>
            <thead>
              <tr>
                <th>{t('field.rowNo')}</th>
                <th>{t('field.refdes')}</th>
                <th>{t('field.description')}</th>
                <th>{t('field.materialCode')}</th>
                <th>{t('field.materialName')}</th>
                <th>{t('field.matchPN')}</th>
                <th>{t('field.score')}</th>
                <th>{t('run.d.confidence')}</th>
                <th>{t('field.source')}</th>
                <th>{t('field.reviewStatus')}</th>
                <th>{t('field.reason')}</th>
              </tr>
            </thead>
            <tbody>
              {top1.map((candidate) => (
                <tr key={candidate.id}>
                  <td>{candidate.rowNo ?? '—'}</td>
                  {/* 位号、描述与依据是长文本列：允许截断（完整内容放悬停提示），让十列表在常见宽度下整表可见 */}
                  <td className="run-detail-refdes" title={candidate.refdes || ''}>{candidate.refdes || '—'}</td>
                  <td className="run-detail-desc" title={candidate.description || ''}>{candidate.description || '—'}</td>
                  <td>{candidate.materialCode || '—'}</td>
                  <td>{candidate.materialName || '—'}</td>
                  <td className="run-detail-pn">{candidate.manufacturerPN || '—'}</td>
                  <td>{candidate.score}</td>
                  <td>
                    {candidate.confidence && (
                      <span
                        className={`status ${confidenceTone[candidate.confidence]}`}
                        data-testid={`confidence-${candidate.confidence}`}
                        title={(candidate.evidence || []).map((item) => item.label).join(' · ')}
                      >
                        {confidenceText(candidate.confidence, locale)}
                      </span>
                    )}
                  </td>
                  <td>
                    {sourceLabels[candidate.matchSource] || candidate.matchSource}
                    {candidate.substituteSource && (
                      <span
                        className={`status ${stats.substitutePolicy === 'require_approval' ? 'warn' : 'info'}`}
                        data-testid={`run-top1-substitute-${candidate.rowNo}`}
                        style={{ marginLeft: 4 }}
                        title={t(`rw.sub.source.${candidate.substituteSource}`)}
                      >
                        {t('rw.sub.badge')}
                      </span>
                    )}
                    {candidate.tied && (
                      <span
                        className="status warn"
                        data-testid={`run-top1-tied-${candidate.rowNo}`}
                        style={{ marginLeft: 4 }}
                        title={t('rw.tied.badgeHint')}
                      >
                        {t('rw.tied.badge')}
                      </span>
                    )}
                  </td>
                  <td>
                    <StatusBadge value={candidate.reviewStatus} />
                  </td>
                  <td
                    className="run-detail-reason"
                    title={(candidate.evidence || []).map((item) => (item.detail ? `${item.label}：${item.detail}` : item.label)).join('；') || candidate.reasonSummary || ''}
                  >
                    {candidate.reasonSummary || '—'}
                  </td>
                </tr>
              ))}
              {top1.length === 0 && (
                <tr>
                  <td colSpan={11}>{t('run.d.noCandidates')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>
    </>
  )
}
