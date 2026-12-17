import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { can } from '@/lib/access/policy'
import { adminListRoute } from '@/lib/adminRoutes'
import { countText, translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { formatDateTime } from '@/lib/utils/datetime'
import { dataImportPermission, loadImportJobDetail } from '@/modules/conversion'
import { statusTone } from '@/lib/statusTone'
import type { User } from '@/payload-types'

import { dictionaryLabel } from './DictionaryCell'
import { RetryJobButton } from './RetryJobButton'
import { RollbackJobButton } from './RollbackJobButton'

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

// 价格数据导入的结果（任务结果 JSON 里的一块，见 modules/conversion/services/imports/prices.ts 的 PriceImportSummary）
const PRICE_SHEETS = ['priceLists', 'priceItems', 'exchangeRates'] as const
type PriceSheetCounts = { rows: number; committed: number; skipped: number; invalid: number }
type PriceResult = {
  sheets: Record<(typeof PRICE_SHEETS)[number], PriceSheetCounts>
  totals: { committed: number; skipped: number; invalid: number }
  issues: { rowNo: number; field: string; message: string }[]
  warnings: { rowNo: number; message: string }[]
}
// 详情页上最多列多少条问题：全部的逐行结果在暂存记录里
const PRICE_ISSUE_LIMIT = 30

const readPriceResult = (value: Record<string, unknown>): PriceResult | null => {
  const sheets = isRecord(value.sheets) ? value.sheets : null
  if (!sheets) return null
  const count = (sheet: unknown, key: keyof PriceSheetCounts) => {
    const number = Number(isRecord(sheet) ? sheet[key] : 0)
    return Number.isFinite(number) ? number : 0
  }
  const countable = (list: unknown) => (Array.isArray(list) ? list.filter(isRecord) : [])
  const rowNoOf = (entry: Record<string, unknown>) => {
    const number = Number(entry.rowNo)
    return Number.isFinite(number) ? number : 0
  }
  const sum = (key: keyof PriceSheetCounts) => PRICE_SHEETS.reduce((total, sheet) => total + count(sheets[sheet], key), 0)
  return {
    sheets: Object.fromEntries(PRICE_SHEETS.map((sheet) => [sheet, { rows: count(sheets[sheet], 'rows'), committed: count(sheets[sheet], 'committed'), skipped: count(sheets[sheet], 'skipped'), invalid: count(sheets[sheet], 'invalid') }])) as PriceResult['sheets'],
    totals: { committed: sum('committed'), skipped: sum('skipped'), invalid: sum('invalid') },
    issues: countable(value.issues).map((issue) => ({ rowNo: rowNoOf(issue), field: typeof issue.field === 'string' ? issue.field : '', message: String(issue.message ?? '') })),
    warnings: countable(value.warnings).map((warning) => ({ rowNo: rowNoOf(warning), message: String(warning.message ?? '') })),
  }
}

// 导入任务的详情页（Payload 编辑视图的 root 自定义组件）：状态、失败原因、来源文件、生成的 BOM、
// 重试，以及暂存统计与正式写入统计。读取范围沿用任务集合的访问控制——普通用户只能打开自己触发的 BOM 转化任务
export const ImportJobDetail = async ({ initPageResult, docID, params }: AdminViewServerProps) => {
  const { req } = initPageResult
  const user = (req.user ?? undefined) as User | undefined
  const locale = localeOf(req.i18n?.language)
  const t = (key: string) => translate(locale, key)
  const segments = (params?.segments as string[] | undefined) ?? []
  const id = docID ?? (segments[0] === 'collections' ? segments[2] : undefined)

  const job = id ? await loadImportJobDetail(String(id), user) : null
  const adminRoute = req.payload.config.routes?.admin || '/admin'
  const listHref = `${adminRoute}/collections/import-jobs`

  const back = (
    <div className="ab__actions">
      <Link className="ab__link" href={listHref}>
        ← {t('job.d.back')}
      </Link>
    </div>
  )
  // 打不开（不存在或不在自己的读取范围内）时与工作台的 404 口径一致，不区分这两种情况
  if (!job) {
    return (
      <div className="ab">
        <header className="ab__head">
          <div>
            <h1>{t('page.importJobDetail.title')}</h1>
            <p>{t('notFound.title')}</p>
          </div>
          {back}
        </header>
      </div>
    )
  }

  const typeLabel = dictionaryLabel('dash.jobType', job.jobType, req.i18n?.language)

  const staff = can(user, 'jobs.retry')
  // 重试是管理人员的操作，且只对失败或被取消的任务有意义。后台数据导入（规则 / 真值 / 物料 / 价格）也能重试——
  // 与接口层同一个口径；价格导入还要「价格：维护」
  const retryPermission = dataImportPermission(job.jobType)
  const canRetry = Boolean(staff && ['failed', 'cancelled'].includes(job.status) && (!retryPermission || can(user, retryPermission)))
  // 回滚：有回滚权限的人才看得到这一节，且只在这类任务支持回滚（或已经回滚过）时显示
  const showRollback = can(user, 'jobs.rollback') && (job.rollbackable || Boolean(job.rollback.status))
  const rollback = job.rollback
  const rollbackTone = rollback.status === 'failed' ? 'danger' : rollback.status === 'rolling_back' ? 'warn' : 'neutral'
  const rollbackSettled = rollback.status === 'rolling_back' || rollback.status === 'rolled_back'
  // 被挡住的原因里有两句带数量（已有评论、已有报价单）：经 countText 取，数量是 1 时英文、法文、德文用单数
  const rollbackReason = rollback.blockedReason ? countText(locale, `job.rollback.block.${rollback.blockedReason}`, rollback.blockedCount) : ''
  const rollbackLabels = {
    submit: t('job.rollback.submit'),
    submitting: t('common.submitting'),
    heading: t('job.rollback.heading'),
    body: t(rollback.kind === 'bom' ? 'job.rollback.body.bom' : 'job.rollback.body.rule'),
    confirm: t('job.rollback.confirm'),
    cancel: t('common.cancel'),
    success: t('job.rollback.success'),
    failed: t('job.rollback.failed'),
  }
  const conversionFileId = typeof job.finalStats.conversionFile === 'string' ? job.finalStats.conversionFile : ''
  const conversionFilename = typeof job.finalStats.conversionFilename === 'string' ? job.finalStats.conversionFilename : null
  // 转化结果文件随回滚一起删除：已回滚的任务不再给下载入口
  const showConversion = Boolean(conversionFileId) && rollback.status !== 'rolled_back'
  const profile = isRecord(job.finalStats.importProfile) ? job.finalStats.importProfile : null
  const sourceHash = job.sourceHash || job.sourceFile?.sha256 || ''
  const failed = job.status === 'failed'

  const cards = [
    {
      label: t('job.d.status'),
      value: (
        // 任务状态后面跟一枚回滚标记（回滚中 / 已回滚 / 回滚失败），与列表里的状态列一致
        <span className="ab-status-with-note">
          <span className={`ab-pill ab-pill--${statusTone(job.status) || 'warn'}`}>{t(`status.${job.status}`)}</span>
          {rollback.status && <span className={`ab-pill ab-pill--${rollbackTone}`}>{t(`job.rollback.status.${rollback.status}`)}</span>}
        </span>
      ),
    },
    { label: t('job.d.type'), value: typeLabel },
    { label: t('job.d.retryCount'), value: String(job.retryCount) },
    { label: t('field.trigger'), value: job.triggeredBy || '—' },
  ]
  const facts = [
    { label: t('field.jobId'), value: job.id, mono: true },
    { label: t('job.d.sourceFile'), value: job.sourceFile?.originalFilename || '—' },
    { label: 'SHA-256', value: sourceHash ? `${sourceHash.slice(0, 20)}…` : '—', title: sourceHash, mono: true },
    { label: t('job.d.storage'), value: job.sourceFile ? `${job.sourceFile.bucket}/…` : '—', mono: true },
    { label: t('field.createdAt'), value: formatDateTime(job.createdAt, locale) },
    { label: t('field.updatedAt'), value: formatDateTime(job.updatedAt, locale) },
  ]
  if (profile) {
    const source = profile.source === 'customer-default' ? 'job.d.profileSource.customer-default' : 'job.d.profileSource.manual'
    facts.push({ label: t('import.profile'), value: `${String(profile.name || '')}（${t(source)}）` })
  }

  const jsonPanel = (title: string, value: Record<string, unknown>) => (
    <section className="ab__card">
      <div className="ab__card-head">
        <h2>{title}</h2>
      </div>
      {Object.keys(value).length > 0 ? <pre className="ab__code">{JSON.stringify(value, null, 2)}</pre> : <p className="ab__empty">{t('job.d.noStats')}</p>}
    </section>
  )

  // 价格数据导入：结果画成表与清单，不让人读 JSON（原始 JSON 面板不再重复显示）
  const priceResult = job.jobType === 'price_import' ? readPriceResult(job.finalStats) : null
  // 逐行结果在暂存记录里（后台导航里不显示这个集合，按地址能打开）
  const priceRowsHref = adminListRoute(`${adminRoute}/collections/staging-price-records`, { importJob: { equals: job.id } })
  const countCell = (value: number, alert = false) => <td className="mono" style={alert && value > 0 ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>{value}</td>

  return (
    <div className="ab">
      <header className="ab__head">
        <div>
          <h1>{typeLabel}</h1>
          <p title={job.id}>
            {job.sourceFile?.originalFilename || '—'} · {job.id.slice(0, 12)}…
          </p>
        </div>
        {back}
      </header>

      <section className="ab__kpis" aria-label={t('page.importJobDetail.title')}>
        {cards.map((card) => (
          <div className="ab__kpi" key={card.label}>
            <span className="ab__kpi-label">{card.label}</span>
            <span className="ab__kpi-value ab__kpi-value--text">{card.value}</span>
          </div>
        ))}
      </section>

      {/* 失败原因：失败任务最需要被看到的信息，放在最前面；调用栈默认折叠 */}
      {job.errors.length > 0 && (
        <section className={`ab__card${failed ? ' ab__card--danger' : ''}`} role={failed ? 'alert' : undefined}>
          <div className="ab__card-head">
            <h2>{t('job.d.errors')}</h2>
          </div>
          <ul className="ab__list">
            {job.errors.map((error, index) => (
              <li className="ab__error" key={`${error.at}-${index}`}>
                <div className="ab__row">
                  <span className="ab__row-main">
                    <span className="ab__row-title">{error.message || error.name}</span>
                    <span className="ab__row-note">
                      {formatDateTime(error.at, locale)}
                      {error.attempt ? ` · ${t('job.d.attempt').replace('{n}', String(error.attempt))}` : ''}
                    </span>
                  </span>
                </div>
                {error.stack && (
                  <details>
                    <summary>{t('job.d.stack')}</summary>
                    <pre className="ab__code">{error.stack}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <dl className="ab__facts">
        {facts.map((fact) => (
          <div className="ab__fact" key={fact.label}>
            <dt>{fact.label}</dt>
            <dd className={fact.mono ? 'mono' : undefined} title={fact.title ?? (fact.value.length > 48 ? fact.value : undefined)}>
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>

      {(job.bomFile || conversionFileId || staff || showRollback) && (
        <div className="ab__grid">
          {job.bomFile && (
            <section className="ab__card">
              <div className="ab__card-head">
                <h2>{t('job.d.generatedBom')}</h2>
              </div>
              <ul className="ab__list">
                <li className="ab__row">
                  <span className="ab__row-main">
                    <Link className="ab__row-title" href={`/bom/${job.bomFile.id}`}>
                      {job.bomFile.versionLabel}
                    </Link>
                  </span>
                  <span className={`ab-pill ab-pill--${statusTone(job.bomFile.parseStatus) || 'warn'}`}>{t(`status.${job.bomFile.parseStatus}`)}</span>
                </li>
                <li className="ab__row">
                  <span className="ab__row-main">
                    <span className="ab__row-title">{t('job.d.formalRows')}</span>
                  </span>
                  <span className="ab__row-side">{job.bomFile.rowCount}</span>
                </li>
              </ul>
            </section>
          )}

          {showConversion && (
            <section className="ab__card">
              <div className="ab__card-head">
                <h2>{t('field.conversion')}</h2>
              </div>
              <ul className="ab__list">
                <li className="ab__row">
                  <span className="ab__row-main">
                    <a className="ab__row-title" download={conversionFilename || undefined} href={`/api/stored-files/${conversionFileId}/download`}>
                      {t('bom.download')}
                    </a>
                  </span>
                  <span className="ab__row-side" title={conversionFileId}>
                    {conversionFileId.slice(0, 12)}…
                  </span>
                </li>
              </ul>
            </section>
          )}

          {/* 任务操作：重试与回滚各成一节，哪一节显示取决于各自的权限点。页面是两列网格，分成两张卡会多出一张挤到下一行 */}
          {(staff || showRollback) && (
            <section className="ab__card">
              <div className="ab__card-head">
                <h2>{t('job.d.actions')}</h2>
              </div>
              {staff && (
                <>
                  <RetryJobButton disabled={!canRetry} jobId={job.id} labels={{ submit: t('job.retry.submit'), submitting: t('common.submitting'), queued: t('job.retry.queued'), failed: t('job.retry.failed') }} />
                  {!canRetry && <p className="ab__empty">{t('job.d.retryHint')}</p>}
                </>
              )}
              {showRollback && (
                <div className={`ab__section${rollback.status === 'failed' ? ' ab__section--danger' : ''}`}>
                  <h3 className="ab__section-title">{t('job.d.rollback')}</h3>
                  {rollback.status && (
                    <ul className="ab__list">
                      <li className="ab__row">
                        <span className="ab__row-main">
                          <span className="ab__row-title">{t('job.d.rollbackStatus')}</span>
                        </span>
                        <span className={`ab-pill ab-pill--${rollbackTone}`}>{t(`job.rollback.status.${rollback.status}`)}</span>
                      </li>
                      {rollback.status === 'rolled_back' && (
                        <li className="ab__row">
                          <span className="ab__row-main">
                            <span className="ab__row-title">{t('job.d.rolledBackAt')}</span>
                          </span>
                          <span className="ab__row-side">{formatDateTime(job.rolledBackAt, locale)}</span>
                        </li>
                      )}
                      {/* 回滚在事务里执行：失败时一条都不会删。原因直接显示，处理之后可以重新发起 */}
                      {rollback.status === 'failed' && rollback.error && (
                        <li className="ab__error" role="alert">
                          {rollback.error}
                        </li>
                      )}
                    </ul>
                  )}
                  {rollback.canRequest ? (
                    <RollbackJobButton jobId={job.id} labels={rollbackLabels} />
                  ) : (
                    !rollbackSettled && rollbackReason && <p className="ab__empty">{rollbackReason}</p>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {priceResult && (
        <section className="ab__card" data-testid="job-price-result">
          <div className="ab__card-head">
            <h2>{t('job.price.result')}</h2>
          </div>
          <ResizableTable className="ab__table-wrap" storageKey="admin.import-job.price-sheets">
            <table className="ab__table">
              <thead>
                <tr>
                  <th>{t('job.price.sheet')}</th>
                  <th>{t('job.price.rows')}</th>
                  <th>{t('job.price.committed')}</th>
                  <th>{t('job.price.skipped')}</th>
                  <th>{t('job.price.invalid')}</th>
                </tr>
              </thead>
              <tbody data-testid="job-price-sheets">
                {PRICE_SHEETS.map((sheet) => {
                  const counts = priceResult.sheets[sheet]
                  return (
                    <tr key={sheet}>
                      <td>{t(`job.price.sheet.${sheet}`)}</td>
                      <td className="mono">{counts.rows}</td>
                      {countCell(counts.committed)}
                      {countCell(counts.skipped)}
                      {countCell(counts.invalid, true)}
                    </tr>
                  )
                })}
                <tr>
                  <th scope="row">{t('job.price.total')}</th>
                  <td className="mono">—</td>
                  {countCell(priceResult.totals.committed)}
                  {countCell(priceResult.totals.skipped)}
                  {countCell(priceResult.totals.invalid, true)}
                </tr>
              </tbody>
            </table>
          </ResizableTable>
          <p className="ab__empty">{t('job.price.note')}</p>
          {priceResult.issues.length > 0 && (
            <div className="ab__section ab__section--danger">
              <h3 className="ab__section-title">{t('job.price.issues')}</h3>
              <ul className="ab__list" data-testid="job-price-issues">
                {priceResult.issues.slice(0, PRICE_ISSUE_LIMIT).map((issue, index) => (
                  <li className="ab__row" key={`${issue.rowNo}-${index}`}>
                    <span className="ab__row-main">
                      {issue.field && <span className="ab__row-note">{issue.field}</span>}
                      <span className="ab__row-title">
                        {t('job.price.row').replace('{n}', String(issue.rowNo))} · {issue.message}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              {priceResult.issues.length > PRICE_ISSUE_LIMIT && <p className="ab__empty">{t('job.price.more').replace('{n}', String(priceResult.issues.length - PRICE_ISSUE_LIMIT))}</p>}
              <p className="ab__empty">
                <a href={priceRowsHref}>{t('job.price.all')}</a>
              </p>
            </div>
          )}
          {priceResult.warnings.length > 0 && (
            <div className="ab__section">
              <h3 className="ab__section-title">{t('job.price.warnings')}</h3>
              <ul className="ab__list" data-testid="job-price-warnings">
                {priceResult.warnings.map((warning, index) => (
                  <li className="ab__row" key={`${warning.rowNo}-${index}`}>
                    <span className="ab__row-main">
                      <span className="ab__row-title">
                        {t('job.price.row').replace('{n}', String(warning.rowNo))} · {warning.message}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {jsonPanel(t('job.d.stagingStats'), job.stagingStats)}
      {!priceResult && jsonPanel(t('job.d.finalStats'), job.finalStats)}
    </div>
  )
}
