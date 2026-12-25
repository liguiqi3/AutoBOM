import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { can } from '@/lib/access/policy'
import { formatDateTime } from '@/lib/utils/datetime'
import { labelColon, listSeparator, sentenceEnd } from '@/i18n/format'
import { localeOf, translatorOf } from '@/i18n/language'
import { loadMaintenanceDesk, type MaintenanceRunRow } from '@/modules/platform'
import type { User } from '@/payload-types'

import { MaintenanceRefresher, MaintenanceRunButton, MaintenanceSweepButton } from './MaintenanceActions'

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

// 维护记录的类型与状态：叫法在词典里（adm.maint.kind.* / adm.maint.status.*），随后台语言取
const KIND_KEYS: Record<MaintenanceRunRow['kind'], string> = {
  storage_scan: 'adm.maint.kind.storage_scan',
  storage_sweep: 'adm.maint.kind.storage_sweep',
  retention: 'adm.maint.kind.retention',
  scheduled: 'adm.maint.kind.scheduled',
}

const STATUS_KEYS: Record<MaintenanceRunRow['status'], string> = {
  queued: 'adm.maint.status.queued',
  running: 'adm.maint.status.running',
  completed: 'adm.maint.status.completed',
  failed: 'adm.maint.status.failed',
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const number = (value: unknown) => (typeof value === 'number' ? value : 0)

// 一条维护记录的结果，压成一句话
const outcomeOf = (run: MaintenanceRunRow, t: ReturnType<typeof translatorOf>) => {
  if (run.status === 'queued') return t(STATUS_KEYS.queued)
  if (run.status === 'running') return t(STATUS_KEYS.running)
  const summary = asRecord(run.summary)
  const parts: string[] = []
  const storage = asRecord(summary.storage)
  if (storage) parts.push(t('adm.maint.outcome.storage', { orphans: number(storage.orphanObjects), reclaimable: number(storage.reclaimableObjects) }))
  const sweep = asRecord(summary.sweep)
  if (sweep) parts.push(t('adm.maint.outcome.swept', { n: number(sweep.deleted) }))
  const retention = asRecord(summary.retention)
  if (retention) {
    const outbox = number(asRecord(retention.jobOutbox).deleted)
    const deliveries = number(asRecord(retention.webhookDeliveries).deleted)
    const runs = number(asRecord(retention.maintenanceRuns).deleted)
    const requestErrors = number(asRecord(retention.requestErrors).deleted)
    const sessions = number(asRecord(retention.expiredSessions).deleted)
    parts.push(t('adm.maint.outcome.pruned', { outbox, deliveries, runs, requestErrors, sessions }))
  }
  if (run.status === 'failed') parts.push(run.error || t('adm.maint.outcome.failed'))
  return parts.join(' · ') || '—'
}

// Payload 后台「数据维护」自定义视图（/admin/maintenance，蓝图 4.10，v0.43.0）：存储对账与孤儿对象回收、运行记录的保留期、维护记录。
// 进入后台的权限点由后台布局的门禁把关；数据与操作都要「数据维护」权限点（样例里带着存储键），没有时只显示说明。
// 扫描、回收与清理都在 Worker 里执行：页面上的按钮只是发起，之后靠自动刷新跟进度。
// 界面文字走应用词典、随后台语言取（六种语言）
export const MaintenanceView = async ({ initPageResult }: AdminViewServerProps) => {
  const { req } = initPageResult
  const user = req.user as User | undefined
  const locale = localeOf(req.i18n?.language)
  const t = translatorOf(req)
  const when = (value: string | null | undefined) => (value ? formatDateTime(value, locale) : '—')

  const canMaintain = can(user, 'data.maintain')
  const canEditSettings = can(user, 'roles.manage')
  const desk = canMaintain ? await loadMaintenanceDesk(req.payload) : null

  return (
    <div className="ab" data-testid="admin-maintenance-view">
      <header className="ab__head">
        <div>
          <h1>{t('adm.link.maintenance')}</h1>
          <p>
            {t('adm.maint.desc')}
          </p>
        </div>
        <div className="ab__actions">
          <Link className="ab__link" href="/admin/ops">
            {t('adm.maint.operations')}
          </Link>
          {canEditSettings && (
            <Link className="ab__link" data-testid="maintenance-settings-link" href="/admin/globals/system-settings">
              {t('adm.ops.linkSettings')}
            </Link>
          )}
          <Link className="ab__link" href="/admin">
            {t('adm.maint.dashboard')}
          </Link>
        </div>
      </header>

      {!canMaintain && (
        <section className="ab__panel" data-testid="maintenance-denied">
          <p className="ab__muted">{t('adm.maint.denied')}</p>
        </section>
      )}

      {desk && (
        <>
          <MaintenanceRefresher active={desk.active.queued + desk.active.running > 0} />

          <section className="ab__kpis" aria-label={t('adm.maint.storageOverview')} data-testid="maintenance-kpis">
            <div className="ab__kpi">
              <span className="ab__kpi-label">{t('adm.maint.storage')}</span>
              <span className="ab__kpi-value mono">
                {desk.storage.backend.toUpperCase()} · {desk.storage.bucket}
              </span>
            </div>
            <div className="ab__kpi">
              <span className="ab__kpi-label">{t('adm.maint.objects')}</span>
              <span className="ab__kpi-value mono">{desk.lastStorage ? `${formatBytes(desk.lastStorage.scan.objectBytes)} (${desk.lastStorage.scan.objects})` : '—'}</span>
            </div>
            <div className="ab__kpi">
              <span className="ab__kpi-label">{t('adm.maint.registryRows')}</span>
              <span className="ab__kpi-value mono">{desk.lastStorage ? `${formatBytes(desk.lastStorage.scan.recordBytes)} (${desk.lastStorage.scan.records})` : '—'}</span>
            </div>
            <div className={`ab__kpi${desk.lastStorage && desk.lastStorage.scan.orphanObjects > 0 ? ' ab__kpi--danger' : ''}`}>
              <span className="ab__kpi-label">{t('adm.maint.orphanObjects')}</span>
              <span className="ab__kpi-value mono" data-testid="maintenance-kpi-orphans">
                {desk.lastStorage ? `${formatBytes(desk.lastStorage.scan.orphanBytes)} (${desk.lastStorage.scan.orphanObjects})` : '—'}
              </span>
            </div>
            <div className={`ab__kpi${desk.lastStorage && desk.lastStorage.scan.missingObjects > 0 ? ' ab__kpi--danger' : ''}`}>
              <span className="ab__kpi-label">{t('adm.maint.missingObjects')}</span>
              <span className="ab__kpi-value mono" data-testid="maintenance-kpi-missing">
                {desk.lastStorage ? desk.lastStorage.scan.missingObjects : '—'}
              </span>
            </div>
          </section>

          {/* 存储对账 */}
          <section className="ab__panel" data-testid="maintenance-storage-section" style={{ marginTop: 18 }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>{t('adm.maint.storageReconciliation')}</h2>
              <span style={{ display: 'inline-flex', gap: 8 }}>
                <MaintenanceRunButton busyLabel={t('common.submitting')} failedLabel={t('adm.maint.failedStart')} kind="storage_scan" label={t('adm.maint.scanNow')} />
                {desk.lastStorage && desk.lastStorage.scan.reclaimableObjects > 0 ? (
                  <MaintenanceSweepButton
                    labels={{
                      submit: t('adm.maint.reclaimOrphans'),
                      submitting: t('common.submitting'),
                      heading: t('adm.maint.reclaimOrphanObjects'),
                      body: t('adm.maint.sweepBody', {
                        count: desk.lastStorage.scan.reclaimableObjects,
                        days: desk.lastStorage.scan.graceDays,
                        size: formatBytes(desk.lastStorage.scan.reclaimableBytes),
                      }),
                      confirm: t('adm.maint.reclaim'),
                      cancel: t('common.cancel'),
                      success: t('adm.maint.reclaimStarted'),
                    }}
                  />
                ) : (
                  <button className="ab__link" data-testid="maintenance-run-storage_sweep" disabled type="button">
                    {t('adm.maint.reclaimOrphans')}
                  </button>
                )}
              </span>
            </div>
            {!desk.lastStorage ? (
              <p className="ab__muted" data-testid="maintenance-storage-empty" style={{ marginTop: 10 }}>
                {t('adm.maint.noScanYet')}
              </p>
            ) : (
              <>
                <p className="ab__muted" style={{ marginTop: 8 }}>
                  {t('adm.maint.lastScan')} {when(desk.lastStorage.finishedAt)}
                  {desk.lastStorage.scan.truncated &&
                    ` · ${t('adm.maint.truncated', { n: desk.lastStorage.scan.maxObjects })}`}
                  {desk.lastStorage.scan.otherBucketRecords > 0 &&
                    ` · ${t('adm.maint.otherBucket', { n: desk.lastStorage.scan.otherBucketRecords })}`}
                  {` · ${t('adm.maint.gracePeriod', { n: desk.lastStorage.scan.graceDays })}${
                    desk.settings.autoReclaimOrphanObjects ? ` · ${t('adm.maint.autoreclaimDailyRun')}` : ` · ${t('adm.maint.dailyRunScansOnly')}`
                  }`}
                </p>
                <ResizableTable
                  className="ab__table-wrap"
                  storageKey="admin.maintenance.storage"
                  style={{ marginTop: 10 }}
                >
                  <table className="ab__table">
                    <thead>
                      <tr>
                        <th>{t('adm.maint.type')}</th>
                        <th>{t('adm.maint.objects')}</th>
                        <th>{t('adm.maint.size')}</th>
                        <th>{t('adm.maint.orphans')}</th>
                        <th>{t('adm.maint.orphanSize')}</th>
                      </tr>
                    </thead>
                    <tbody data-testid="maintenance-by-type">
                      {desk.lastStorage.scan.byType.map((row) => (
                        <tr key={row.type}>
                          <td className="mono">{row.type}</td>
                          <td className="mono">{row.objects}</td>
                          <td className="mono">{formatBytes(row.bytes)}</td>
                          <td className="mono" style={row.orphanObjects > 0 ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                            {row.orphanObjects}
                          </td>
                          <td className="mono">{formatBytes(row.orphanBytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResizableTable>
                <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', marginTop: 14 }}>
                  <div>
                    <h3>{t('adm.maint.largestOrphanObjects')}</h3>
                    {desk.samples && desk.samples.orphans.length > 0 ? (
                      <ul className="ab__list" data-testid="maintenance-orphan-samples">
                        {desk.samples.orphans.map((sample) => (
                          <li className="ab__row" key={sample.key}>
                            <span className="ab__row-main">
                              <span className="mono" title={sample.key}>
                                {sample.key}
                              </span>
                              <span className="ab__row-note">
                                {formatBytes(sample.size)} · {when(sample.lastModified)}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ab__muted">{t('adm.maint.noOrphans')}</p>
                    )}
                  </div>
                  <div>
                    <h3>{t('adm.maint.missingRows')}</h3>
                    {desk.samples && desk.samples.missing.length > 0 ? (
                      <ul className="ab__list" data-testid="maintenance-missing-samples">
                        {desk.samples.missing.map((sample) => (
                          <li className="ab__row" key={sample.id}>
                            <span className="ab__row-main">
                              <Link className="ab__row-title" href={`/admin/collections/stored-files/${sample.id}`}>
                                {sample.originalFilename || sample.id}
                              </Link>
                              <span className="ab__row-note mono" title={sample.storageKey}>
                                {sample.storageKey}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ab__muted">{t('adm.maint.noMissing')}</p>
                    )}
                    <h3 style={{ marginTop: 14 }}>{t('adm.maint.sizeMismatches')}</h3>
                    {desk.samples && desk.samples.sizeMismatch.length > 0 ? (
                      <ul className="ab__list" data-testid="maintenance-mismatch-samples">
                        {desk.samples.sizeMismatch.map((sample) => (
                          <li className="ab__row" key={sample.id}>
                            <span className="ab__row-main">
                              <Link className="ab__row-title" href={`/admin/collections/stored-files/${sample.id}`}>
                                {sample.originalFilename || sample.id}
                              </Link>
                              <span className="ab__row-note">
                                {t('adm.maint.record')} {formatBytes(sample.recordSize)} · {t('adm.maint.object')} {formatBytes(sample.objectSize)}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ab__muted">{t('adm.maint.noSizeMismatch')}</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>

          {/* 保留期 */}
          <section className="ab__panel" data-testid="maintenance-retention-section" style={{ marginTop: 18 }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>{t('adm.maint.retention')}</h2>
              <MaintenanceRunButton busyLabel={t('common.submitting')} failedLabel={t('adm.maint.failedStart')} kind="retention" label={t('adm.maint.pruneNow')} />
            </div>
            <p className="ab__muted" style={{ marginTop: 8 }}>
              {t('adm.maint.retentionDesc')}
              {/* 拼出来的半句：冒号、并列的分隔符与句号按后台语言取 */}
              {desk.lastRetention &&
                ` ${t('adm.maint.lastPrune')} ${when(desk.lastRetention.finishedAt)}${labelColon(locale)}${[
                  `${t('adm.maint.outbox')} ${desk.lastRetention.report.jobOutbox.deleted}`,
                  `${t('adm.maint.deliveryLogs')} ${desk.lastRetention.report.webhookDeliveries.deleted}`,
                  `${t('adm.maint.maintenanceRuns')} ${desk.lastRetention.report.maintenanceRuns.deleted}`,
                  // 升级前跑的那一轮没有这两类：按 0 显示
                  `${t('adm.maint.requestErrors')} ${desk.lastRetention.report.requestErrors?.deleted ?? 0}`,
                  `${t('adm.maint.expiredSessions')} ${desk.lastRetention.report.expiredSessions?.deleted ?? 0}`,
                ].join(listSeparator(locale))}${sentenceEnd(locale)}`}
            </p>
            <ResizableTable
              className="ab__table-wrap"
              storageKey="admin.maintenance.retention"
              style={{ marginTop: 10 }}
            >
              <table className="ab__table">
                <thead>
                  <tr>
                    <th>{t('mat.category')}</th>
                    <th>{t('adm.maint.retentionDays')}</th>
                    <th>{t('adm.maint.prunableNow')}</th>
                    <th>{t('adm.maint.notes')}</th>
                  </tr>
                </thead>
                <tbody data-testid="maintenance-retention-rows">
                  <tr>
                    <td>{t('adm.maint.outboxDispatched')}</td>
                    <td className="mono">{desk.settings.jobOutboxRetentionDays === 0 ? t('adm.maint.forever') : desk.settings.jobOutboxRetentionDays}</td>
                    <td className="mono">{desk.retentionCandidates.jobOutbox}</td>
                    <td className="ab__muted">{t('adm.maint.pendingFailedRowsStay')}</td>
                  </tr>
                  <tr>
                    <td>{t('adm.maint.webhookDelivered')}</td>
                    <td className="mono">{desk.settings.webhookDeliveryRetentionDays === 0 ? t('adm.maint.forever') : desk.settings.webhookDeliveryRetentionDays}</td>
                    <td className="mono">{desk.retentionCandidates.webhookDeliveries}</td>
                    <td className="ab__muted">{t('adm.maint.failedPendingLogsStay')}</td>
                  </tr>
                  <tr>
                    <td>{t('adm.maint.runsFinished')}</td>
                    <td className="mono">90</td>
                    <td className="mono">{desk.retentionCandidates.maintenanceRuns}</td>
                    <td className="ab__muted">{t('adm.maint.fixedDays')}</td>
                  </tr>
                  <tr data-testid="maintenance-retention-request-errors">
                    <td>{t('adm.maint.requestErrors')}</td>
                    <td className="mono">90</td>
                    <td className="mono">{desk.retentionCandidates.requestErrors}</td>
                    <td className="ab__muted">{t('adm.maint.requestErrorsNote')}</td>
                  </tr>
                  <tr data-testid="maintenance-retention-expired-sessions">
                    <td>{t('adm.maint.expiredSessions')}</td>
                    <td className="mono">{t('adm.maint.expiredImmediately')}</td>
                    <td className="mono">{desk.retentionCandidates.expiredSessions}</td>
                    <td className="ab__muted">{t('adm.maint.expiredSessionsNote')}</td>
                  </tr>
                </tbody>
              </table>
            </ResizableTable>
            <p className="ab__muted" style={{ marginTop: 8 }}>
              {t('adm.maint.neverPruned')}
            </p>
          </section>

          {/* 维护记录 */}
          <section className="ab__panel" data-testid="maintenance-runs-section" style={{ marginTop: 18 }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>{t('adm.maint.runsTitle')}</h2>
              <Link className="ab__link" href="/admin/collections/maintenance-runs">
                {t('adm.maint.allRuns')}
              </Link>
            </div>
            {desk.runs.length === 0 ? (
              <p className="ab__muted" style={{ marginTop: 10 }}>
                {t('adm.maint.noRunsYet')}
              </p>
            ) : (
              <ResizableTable className="ab__table-wrap" storageKey="admin.maintenance.runs" style={{ marginTop: 10 }}>
                <table className="ab__table">
                  <thead>
                    <tr>
                      <th>{t('adm.maint.kind')}</th>
                      <th>{t('adm.maint.origin')}</th>
                      <th>{t('run.col.status')}</th>
                      <th>{t('adm.maint.started')}</th>
                      <th>{t('adm.maint.finished')}</th>
                      <th>{t('adm.maint.outcome')}</th>
                    </tr>
                  </thead>
                  <tbody data-testid="maintenance-run-rows">
                    {desk.runs.map((run) => (
                      <tr data-run-id={run.id} data-run-status={run.status} key={run.id}>
                        <td>{t(KIND_KEYS[run.kind])}</td>
                        <td>{run.origin === 'scheduled' ? t('adm.maint.scheduled') : t('adm.maint.manual')}</td>
                        <td>
                          <span className={`ab-pill${run.status === 'failed' ? ' ab-pill--danger' : run.status === 'completed' ? ' ab-pill--ok' : ''}`}>{t(STATUS_KEYS[run.status])}</span>
                        </td>
                        <td className="mono">{when(run.startedAt)}</td>
                        <td className="mono">{when(run.finishedAt)}</td>
                        <td>{outcomeOf(run, t)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResizableTable>
            )}
          </section>
        </>
      )}
    </div>
  )
}
