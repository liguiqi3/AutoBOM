import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { DownloadButton } from '@/components/DownloadButton'
import { StatusBadge } from '@/components/StatusBadge'
import { ADMIN_ROUTES, adminDocumentRoute } from '@/lib/adminRoutes'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'
import { loadImportJobDetail } from '@/modules/conversion'
import { formatDateTime } from '@/lib/utils/datetime'
import { AutoSyncRetryButton } from './AutoSyncRetryButton'
import { ImportJobRetryButton } from './ImportJobRetryButton'

export const dynamic = 'force-dynamic'

// 导入任务详情（工作台页面）。触发任务的普通用户也要能回来看自己任务的状态，
// 读取范围由 import-jobs 的访问控制把关（普通用户只能读自己触发的 BOM 转化任务）。重试限管理人员，回滚在后台

// JSON 面板：有内容时纵向全宽堆叠，不换行、可横向滚动（沿用详情页 JSON 面板口径）；
// 空对象直接给出说明（如规则导入任务没有暂存统计），不展示一个孤零零的 {}
const JsonPanel = ({ title, value, emptyText }: { title: string; value: Record<string, unknown>; emptyText: string }) => (
  <section className="panel" style={{ marginTop: 12 }}>
    <h3>{title}</h3>
    {value && Object.keys(value).length > 0 ? (
      <pre className="json-block wide" style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre' }}>{JSON.stringify(value, null, 2)}</pre>
    ) : (
      <p className="muted">{emptyText}</p>
    )}
  </section>
)

const jobTypeKeys: Record<string, string> = {
  bom_import: 'dash.jobType.bom_import',
  rule_import: 'dash.jobType.rule_import',
  material_import: 'dash.jobType.material_import',
  truth_import: 'dash.jobType.truth_import',
  price_import: 'dash.jobType.price_import',
  customer_import: 'dash.jobType.customer_import',
}

const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' } as const

export default async function ImportJobDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthenticatedUser()
  const job = await loadImportJobDetail(id, user).catch(() => null)
  if (!job) notFound()
  const { locale, t } = await getT()
  // 能进后台看任务的人：任务列表、重试与回滚都在后台的那条任务上；普通用户与只读审计员在这里看详情、下载结果
  const seesAdmin = can(user, 'admin.access') && can(user, 'jobs.read')
  // 重试是管理人员的操作；普通用户与只读审计员不显示重试
  const canManage = can(user, 'jobs.retry')
  const canExport = can(user, 'bom.export')
  const canRetry = canManage && job.jobType === 'bom_import' && ['failed', 'cancelled'].includes(job.status)
  const conversionFileId = typeof job.finalStats.conversionFile === 'string' ? job.finalStats.conversionFile : ''
  const conversionFilename = typeof job.finalStats.conversionFilename === 'string' ? job.finalStats.conversionFilename : null
  const importProfile = job.finalStats.importProfile as { name?: string; source?: string } | null
  // 转化方案（v0.20.0）：这次转化实际用的方案链
  const conversionChain = job.finalStats.conversionChain as {
    conversionProfileName?: string | null
    importProfileId?: string | null
    matchingProfileName?: string | null
    exportTemplateName?: string | null
  } | null
  // 转化完成后的外部系统自动联动摘要（v0.36.0）
  const autoSync = job.finalStats.autoSync as {
    status?: 'queued' | 'completed' | 'partial' | 'failed'
    total?: number
    succeeded?: number
    failed?: number
    finishedAt?: string
    results?: Array<{
      connectionId?: string
      connectionName?: string
      provider?: string
      source?: string
      ok?: boolean
      externalKey?: string
      externalUrl?: string
      error?: string
    }>
  } | null
  const sourceHash = job.sourceHash || job.sourceFile?.sha256 || ''
  const storageLabel = job.sourceFile ? `${job.sourceFile.bucket}/…` : ''

  return (
    <>
      <PageTitle
        action={
          // 任务列表在 Payload 后台里：能进后台的人返回那里的任务列表；普通用户返回 BOM 转化页（那里有他的「最近任务」）
          <Link className="button" href={seesAdmin ? ADMIN_ROUTES.importJobs : '/bom-import'}>
            {seesAdmin ? t('job.d.back') : `← ${t('nav.bomImport')}`}
          </Link>
        }
        description={t('page.importJobDetail.desc')}
        title={t('page.importJobDetail.title')}
      />

      <div className="metric-grid">
        <div className="card">
          <span className="muted">{t('job.d.status')}</span>
          <p style={{ margin: '4px 0 0' }}><StatusBadge value={job.status} /></p>
        </div>
        <div className="card">
          <span className="muted">{t('job.d.type')}</span>
          <div className="metric-value compact">{t(jobTypeKeys[job.jobType] || '')}</div>
        </div>
        <div className="card">
          <span className="muted">{t('job.d.retryCount')}</span>
          <div className="metric-value">{job.retryCount}</div>
        </div>
        <div className="card">
          <span className="muted">{t('field.trigger')}</span>
          <div className="metric-value compact" style={{ fontSize: 13 }}>{job.triggeredBy || '—'}</div>
        </div>
      </div>

      {/* 失败原因：失败任务最需要被看到的信息，置于信息区之前；调用栈默认折叠 */}
      {job.errors.length > 0 && (
        <div
          className="panel"
          role={job.status === 'failed' ? 'alert' : undefined}
          style={{ borderColor: job.status === 'failed' ? 'var(--danger)' : undefined, marginBottom: 12 }}
        >
          <h3 style={{ color: job.status === 'failed' ? 'var(--danger)' : undefined }}>{t('job.d.errors')}</h3>
          <ul style={{ display: 'grid', gap: 10, margin: '8px 0 0', paddingLeft: 18 }}>
            {job.errors.map((error, index) => (
              <li key={index}>
                <span className="muted" style={{ fontSize: 11, marginRight: 8 }}>{formatDateTime(error.at, locale)}</span>
                <strong style={{ fontWeight: 550 }}>{error.message || error.name}</strong>
                {error.attempt ? (
                  <span className="muted" style={{ fontSize: 11, marginLeft: 8 }}>{t('job.d.attempt').replace('{n}', String(error.attempt))}</span>
                ) : null}
                {error.stack && (
                  <details style={{ marginTop: 4 }}>
                    <summary className="muted" style={{ cursor: 'pointer', fontSize: 11 }}>{t('job.d.stack')}</summary>
                    <pre className="json-block wide" style={{ maxHeight: 220, overflow: 'auto', whiteSpace: 'pre', fontSize: 11 }}>{error.stack}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <section className="job-detail">
        <div>
          <span className="muted">{t('field.jobId')}</span>
          <code title={job.id}>{job.id}</code>
        </div>
        <div>
          <span className="muted">{t('job.d.sourceFile')}</span>
          <strong style={ellipsis} title={job.sourceFile?.originalFilename || undefined}>{job.sourceFile?.originalFilename || '—'}</strong>
        </div>
        <div>
          <span className="muted">SHA-256</span>
          <code title={sourceHash || undefined}>{sourceHash ? `${sourceHash.slice(0, 20)}…` : '—'}</code>
        </div>
        <div>
          <span className="muted">{t('job.d.storage')}</span>
          <code title={storageLabel || undefined}>{storageLabel || '—'}</code>
        </div>
        <div>
          <span className="muted">{t('field.createdAt')}</span>
          <strong>{formatDateTime(job.createdAt, locale)}</strong>
        </div>
        <div>
          <span className="muted">{t('field.updatedAt')}</span>
          <strong>{formatDateTime(job.updatedAt, locale)}</strong>
        </div>
        {importProfile && (
          <div>
            <span className="muted">{t('import.profile')}</span>
            <strong>
              {`${importProfile.name || ''}（${t(importProfile.source === 'customer-default' ? 'job.d.profileSource.customer-default' : 'job.d.profileSource.manual')}）`}
            </strong>
          </div>
        )}
        {conversionChain?.conversionProfileName && (
          <div data-testid="job-conversion-chain">
            <span className="muted">{t('import.conversionProfile')}</span>
            <strong>{conversionChain.conversionProfileName}</strong>
            <span className="muted" style={{ fontSize: 12 }}>
              {' '}
              {t('cp.field.importProfile')} {conversionChain.importProfileId ? importProfile?.name || conversionChain.importProfileId.slice(0, 8) : t('cp.fallback')} →{' '}
              {t('cp.field.matchingProfile')} {conversionChain.matchingProfileName || t('cp.fallback')} → {t('cp.field.exportTemplate')}{' '}
              {conversionChain.exportTemplateName || t('cp.fallback')}
            </span>
          </div>
        )}
      </section>

      {job.bomFile && (
        <section className="related-record">
          <div>
            <span className="muted">{t('job.d.generatedBom')}</span>
            <Link href={`/bom/${job.bomFile.id}`}>{job.bomFile.versionLabel}</Link>
          </div>
          <div>
            <span className="muted">{t('job.d.bomStatus')}</span>
            <StatusBadge value={job.bomFile.parseStatus} />
          </div>
          <div>
            <span className="muted">{t('job.d.formalRows')}</span>
            <strong className="mono-num">{job.bomFile.rowCount}</strong>
          </div>
        </section>
      )}

      {/* 带了子 BOM 引用的任务（重新解析、上传时沿用结论）：基准 BOM 行上的引用带到了新 BOM 的哪些行、哪些没带过来及原因（数字在服务端取好整句） */}
      {job.subBomCarryOver && (
        <section className="panel" data-testid="job-sub-bom-carry-panel" style={{ marginTop: 12 }}>
          <h3>{t('job.d.subBomCarry.title')}</h3>
          {job.subBomCarryOver.failed ? (
            <p style={{ margin: '8px 0 0' }}>{t('job.d.subBomCarry.failed')}</p>
          ) : job.subBomCarryOver.carried.length === 0 && job.subBomCarryOver.notCarried.length === 0 ? (
            <p className="muted" style={{ margin: '8px 0 0' }}>
              {t('job.d.subBomCarry.none')}
            </p>
          ) : (
            <>
              <p style={{ margin: '8px 0 0' }}>
                {countText(locale, 'job.d.subBomCarry.carried', job.subBomCarryOver.carried.length)}
                {job.subBomCarryOver.baseBom && (
                  <>
                    {' · '}
                    {t('job.d.subBomCarry.from')}
                    {' '}
                    <Link href={`/bom/${job.subBomCarryOver.baseBom.id}`}>{job.subBomCarryOver.baseBom.versionLabel}</Link>
                  </>
                )}
              </p>
              {job.subBomCarryOver.notCarried.length > 0 && (
                <>
                  <p style={{ margin: '8px 0 0' }}>{countText(locale, 'job.d.subBomCarry.notCarried', job.subBomCarryOver.notCarried.length)}</p>
                  <ul style={{ display: 'grid', gap: 6, margin: '8px 0 0', paddingLeft: 18 }}>
                    {job.subBomCarryOver.notCarried.map((item, index) => (
                      <li key={`${item.rowId}-${index}`} style={{ fontSize: 13 }}>
                        <strong>{countText(locale, item.sheet ? 'job.d.subBomCarry.sheetRow' : 'job.d.subBomCarry.row', item.rowNo, { sheet: item.sheet })}</strong>
                        {` · ${t(`job.d.subBomCarry.reason.${item.reason}`)}`}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </section>
      )}

      {conversionFileId && (
        <section className="related-record">
          <div>
            <span className="muted">{t('field.conversion')}</span>
            <DownloadButton filename={conversionFilename} href={`/api/stored-files/${conversionFileId}/download`} label={t('bom.download')} />
          </div>
          <div>
            <span className="muted">{t('job.d.outputFileId')}</span>
            <code>{conversionFileId.slice(0, 12)}…</code>
          </div>
        </section>
      )}

      {autoSync && (
        <section className="panel" data-testid="job-auto-sync-panel" style={{ marginTop: 12 }}>
          <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <h3 style={{ margin: 0 }}>{t('job.d.autoSync')}</h3>
              <span className="badge">
                {t(`job.d.autoSyncStatus.${autoSync.status || 'queued'}`)}
                {typeof autoSync.total === 'number' && autoSync.status !== 'queued'
                  ? ` (${autoSync.succeeded ?? 0}/${autoSync.total})`
                  : typeof autoSync.total === 'number'
                    ? ` (${autoSync.total})`
                    : ''}
              </span>
            </div>
            {canExport && Number(autoSync.failed || 0) > 0 && (
              <AutoSyncRetryButton
                busyLabel={t('job.d.autoSyncRetrying')}
                jobId={job.id}
                label={t('job.d.autoSyncRetry')}
              />
            )}
          </div>
          {Array.isArray(autoSync.results) && autoSync.results.length > 0 && (
            <ul style={{ display: 'grid', gap: 6, margin: '10px 0 0', paddingLeft: 18 }}>
              {autoSync.results.map((item, idx) => (
                <li key={item.connectionId || idx} style={{ fontSize: 13 }}>
                  <strong>{item.connectionName || item.provider || '—'}</strong>
                  {' · '}
                  <span className="muted">{item.provider}</span>
                  {item.ok ? (
                    <>
                      {' · '}
                      {item.externalUrl ? (
                        <a href={item.externalUrl} rel="noreferrer" target="_blank">
                          {item.externalKey || 'OK'}
                        </a>
                      ) : (
                        <span>{item.externalKey || 'OK'}</span>
                      )}
                    </>
                  ) : (
                    <span style={{ color: 'var(--danger)' }}>{` · ${item.error || t('status.failed')}`}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(seesAdmin || canManage) && (
        <section className="panel">
          <h3>{t('job.d.actions')}</h3>
          <div className="inline-action">
            {canManage && <ImportJobRetryButton disabled={!canRetry} jobId={job.id} />}
            {/* 重试与回滚的完整操作在后台的那条任务上 */}
            {seesAdmin && <Link className="button" href={adminDocumentRoute(ADMIN_ROUTES.importJobs, job.id)}>{t('job.d.openInAdmin')}</Link>}
          </div>
          {canManage && !canRetry && <p className="muted" style={{ margin: '6px 0 0' }}>{t('job.d.retryHint')}</p>}
        </section>
      )}

      <JsonPanel emptyText={t('job.d.noStats')} title={t('job.d.stagingStats')} value={job.stagingStats} />
      <JsonPanel emptyText={t('job.d.noStats')} title={t('job.d.finalStats')} value={job.finalStats} />
    </>
  )
}
