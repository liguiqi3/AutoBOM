'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import type { Quotation } from '@/payload-types'
import { ExportLanguageSelect } from '@/components/ExportLanguageSelect'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { LOCALE_META, type Locale } from '@/i18n/config'
import { formatMoney, hierarchicalNumbers, levelOf, type DfmReviewRecord, type QuotationCompare } from '@/modules/quotation/client'
import { FEE_RESOLUTION_KEYS } from '@/modules/processingFee/client'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { translatorFor } from '@/i18n/language'
import { formatDateTime } from '@/lib/utils/datetime'

import { QuotationComparePanel } from './QuotationCompare'

type LogEntry = { id: string; action: string; actorName: string; createdAt: string; afterData: Record<string, unknown> | null }
type TabKey = 'items' | 'summary' | 'gaps' | 'rates' | 'compare' | 'history'
type Item = NonNullable<Quotation['items']>[number]
type Translate = (key: string) => string

const tabs: TabKey[] = ['items', 'summary', 'gaps', 'rates', 'compare', 'history']

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const number = (value: unknown) => (typeof value === 'number' ? value : null)
const records = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [])
const summaryOf = (quotation: Quotation) => (quotation.summary && typeof quotation.summary === 'object' ? (quotation.summary as Record<string, unknown>) : {})
// 可制造性评审结果（清单第 197 节）：报价单上整份存着；加上评审之前的报价单没有这个字段
const dfmReviewOf = (quotation: Quotation): DfmReviewRecord | null => {
  const review = quotation.dfmReview
  return review !== null && typeof review === 'object' && !Array.isArray(review) ? (review as unknown as DfmReviewRecord) : null
}
const ratesOf = (quotation: Quotation) =>
  (quotation.exchangeRates && typeof quotation.exchangeRates === 'object' ? quotation.exchangeRates : {}) as Record<string, { rate?: number | null; effectiveOn?: string | null }>
const relationId = (value: unknown) => (typeof value === 'object' && value !== null ? String((value as { id: unknown }).id) : String(value || ''))
// 历次导出里某一份的语言，用它自己的名字显示；没有值（加这个字段之前导出的）不显示
const languageOf = (value: unknown) => (typeof value === 'string' && value in LOCALE_META ? LOCALE_META[value as Locale].label : '')

// 报价单详情：表头（客户、来源、条款；右侧是合计）、操作栏与六个页签。动作都走 /api/quotations/<id>/…，成功后刷新页面读到新的数据。
// 操作栏按权限点给（接口上各自再核对一次）：重新计价要「创建与计价」，发布与结论要「发布」；导出只要能看这份报价单。
// 「计价记录」页签的数据（历次计价、选定的两次之间的差异）由页面在服务端读好传进来，只有停在这个页签上时才读；
// 对比的两端记在地址栏上，换一对就是一次导航
export const QuotationDetail = ({
  quotation,
  logs,
  compare,
  initialTab,
  canCreate,
  canIssue,
}: {
  quotation: Quotation
  logs: LogEntry[]
  compare: QuotationCompare | null
  // 地址栏上要打开的页签；不是这六个之一时打开明细
  initialTab: string
  canCreate: boolean
  canIssue: boolean
}) => {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const [tab, setTab] = useState<TabKey>(() => (tabs.includes(initialTab as TabKey) ? (initialTab as TabKey) : 'items'))
  // 多级 BOM（清单第 164 节）：默认看全部层级；单层 BOM 没有这个开关
  const [topOnly, setTopOnly] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  // 导出语言：空串表示跟随界面
  const [exportLocale, setExportLocale] = useState('')
  const say = translatorFor(locale)
  const summary = summaryOf(quotation)
  const items = quotation.items || []
  // 多级 BOM：明细按先父后子排着，序号写成层级序号（2.1）；单层 BOM 就是序号本身（数字）
  const lineNumbers = hierarchicalNumbers(items)
  const lineLabel = (item: Item) => {
    const value = lineNumbers.get(item.lineNo) ?? String(item.lineNo)
    return value.includes('.') ? value : Number(value)
  }
  const multiLevel = items.some((item) => levelOf(item) > 1 || relationId(item.subBom) !== '')
  const shownItems = multiLevel && topOnly ? items.filter((item) => levelOf(item) === 1) : items
  const draft = quotation.status === 'draft'
  const issued = quotation.status === 'issued'
  const currency = quotation.currency || 'CNY'
  const money = (amount: unknown) => `${currency} ${formatMoney(number(amount))}`
  const noPrice = Number(quotation.noPriceCount ?? 0)
  const openRows = Number(quotation.openRows ?? 0)
  const unmatched = Number(quotation.unmatchedCount ?? 0)
  const savings = Number(summary.potentialSavings ?? 0)
  const gapCount = noPrice + unmatched + Number(summary.substitutesCount ?? 0)
  // 加工费与可制造性评审（清单第 197 节）：两个合计在表头补两行；评审块在明细页签下面
  const feeTotal = Number(quotation.processingFeeTotal ?? 0)
  const dfmTotal = Number(quotation.dfmAdjustmentTotal ?? 0)
  const feeUnresolved = Number(summary.feeUnresolvedCount ?? 0)
  const dfmReview = dfmReviewOf(quotation)
  const exportFileId = relationId(quotation.exportFile)
  const createdBy = quotation.createdBy as { id?: string; username?: string; email?: string } | null | undefined

  const post = async (path: string, key: string, body?: Record<string, unknown>) => {
    setBusy(key)
    setError('')
    try {
      const response = await fetch(`/api/quotations/${quotation.id}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; exportJobId?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('qd.actionFailed'))
      return result
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('qd.actionFailed'))
      return null
    } finally {
      setBusy('')
    }
  }

  const reprice = async () => {
    if (!window.confirm(t('qd.confirm.reprice'))) return
    if (await post('/reprice', 'reprice')) router.refresh()
  }

  const issue = async () => {
    // 缺价的行要显式确认才带着发
    const confirmMessage = noPrice > 0 ? countText(locale, 'qd.confirm.issueUnpriced', noPrice) : t('qd.confirm.issue')
    if (!window.confirm(confirmMessage)) return
    if (await post('/issue', 'issue', { allowUnpriced: noPrice > 0 })) router.refresh()
  }

  const decide = async (status: 'accepted' | 'rejected' | 'voided') => {
    const message = status === 'accepted' ? t('qd.confirm.accept') : status === 'rejected' ? t('qd.confirm.reject') : t('qd.confirm.void')
    if (!window.confirm(message)) return
    if (await post('/status', status, { status })) router.refresh()
  }

  // 导出：入队后轮询任务状态，完成后刷新页面（下载入口来自服务端的 exportFile）。
  // 内部版只有 Excel；客户版另有 PDF（发给客户看的）。compare 是两次计价之间的差异（只有内部版的 Excel）
  const exportFile = async (audience: 'internal' | 'customer', format: 'xlsx' | 'pdf' = 'xlsx', compare?: { from: number; to: number }) => {
    const key = compare ? 'export-diff' : format === 'pdf' ? 'export-pdf' : `export-${audience}`
    const queued = await post('/export', key, {
      audience,
      format,
      ...(compare ? { compare } : {}),
      ...(exportLocale ? { locale: exportLocale } : {}),
    })
    if (!queued?.exportJobId) return
    setBusy(key)
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      try {
        const response = await fetch(`/api/quotations/${quotation.id}/export/status?jobId=${encodeURIComponent(queued.exportJobId)}`)
        const result = (await response.json().catch(() => ({}))) as { success?: boolean; state?: string; failedReason?: string; message?: string }
        if (!response.ok || !result.success) throw new Error(result.message || t('qd.actionFailed'))
        if (result.state === 'completed') {
          setBusy('')
          router.refresh()
          return
        }
        if (result.state === 'failed') throw new Error(result.failedReason || t('qd.actionFailed'))
      } catch (caught) {
        setBusy('')
        setError(caught instanceof Error ? caught.message : t('qd.actionFailed'))
        return
      }
    }
    setBusy('')
    setError(t('qd.exportTimeout'))
  }

  const blocked = openRows > 0 || unmatched > 0
  const blockedReason = countText(locale, 'qd.issue.blockedOpen', Math.max(openRows, unmatched))
  const disabled = busy !== ''

  return (
    <>
      {/* ── 表头：客户、来源、条款；右侧是合计 ── */}
      <section className="card qd-header">
        <div className="qd-header-main">
          <div style={{ alignItems: 'center', display: 'flex', gap: 10, marginBottom: 8 }}>
            <h2 style={{ fontSize: 16, margin: 0 }}>{quotation.quoteNo}</h2>
            <StatusBadge value={quotation.status} />
            {quotation.project ? <span className="muted">· {quotation.project}</span> : null}
          </div>
          <dl className="qd-facts">
            <dt>{t('field.customer')}</dt>
            <dd>{text((quotation.customer as { name?: string } | undefined)?.name) || '—'}</dd>
            <dt>{t('qd.info.bom')}</dt>
            <dd>
              <Link href={`/bom/${relationId(quotation.bomFile)}`}>{text((quotation.bomFile as { versionLabel?: string } | undefined)?.versionLabel)}</Link>
            </dd>
            <dt>{t('qd.info.markup')}</dt>
            <dd className="mono-num">{formatMoney(quotation.markupPct)}%</dd>
            <dt>{t('qd.info.tax')}</dt>
            <dd className="mono-num">{formatMoney(quotation.taxRatePct)}%</dd>
            <dt>{t('qd.info.rateDate')}</dt>
            <dd className="mono-num">{text(quotation.rateDate).slice(0, 10) || '—'}</dd>
            <dt>{t('qd.info.validUntil')}</dt>
            <dd className="mono-num">{text(quotation.validUntil).slice(0, 10) || '—'}</dd>
            {quotation.incoterm ? (
              <>
                <dt>{t('qd.info.incoterm')}</dt>
                <dd>{quotation.incoterm}</dd>
              </>
            ) : null}
            {quotation.paymentTerms ? (
              <>
                <dt>{t('qd.info.payment')}</dt>
                <dd>{quotation.paymentTerms}</dd>
              </>
            ) : null}
            <dt>{t('qd.info.createdAt')}</dt>
            <dd className="mono-num">
              {formatDateTime(quotation.createdAt, locale)}
              {createdBy?.username || createdBy?.email ? ` · ${createdBy.username || createdBy.email}` : ''}
            </dd>
            {quotation.issuedAt ? (
              <>
                <dt>{t('qd.info.issuedAt')}</dt>
                <dd className="mono-num">{formatDateTime(quotation.issuedAt, locale)}</dd>
              </>
            ) : null}
          </dl>
          {quotation.notes ? <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>{quotation.notes}</p> : null}
        </div>
        <div className="qd-totals">
          <div><span>{t('qd.total.materialCost')}</span><b>{money(quotation.materialCost)}</b></div>
          {feeTotal > 0 && <div><span>{t('qd.total.feeTotal')}</span><b>{money(feeTotal)}</b></div>}
          {dfmTotal > 0 && <div><span>{t('qd.total.dfmTotal')}</span><b>{money(dfmTotal)}</b></div>}
          <div><span>{t('qd.total.subtotal')}</span><b>{money(quotation.subtotal)}</b></div>
          <div><span>{t('qd.total.tax')}</span><b>{money(quotation.taxAmount)}</b></div>
          <div className="is-total"><span>{t('qd.total.total')}</span><b>{money(quotation.totalAmount)}</b></div>
          <div><span>{t('qd.total.margin')}</span><b>{formatMoney(quotation.marginPct)}%</b></div>
          {savings > 0 ? (
            <div className="is-saving"><span>{t('qd.total.savings')}</span><b>{money(savings)}</b></div>
          ) : null}
        </div>
      </section>

      {/* ── 操作栏 ── */}
      <section className="card qd-actions">
        {draft && canCreate && (
          <button className="button" disabled={disabled} onClick={reprice} type="button">
            {busy === 'reprice' ? t('common.busy') : t('qd.action.reprice')}
          </button>
        )}
        {draft && canIssue && (
          <button className="button primary" disabled={disabled || blocked} onClick={issue} title={blocked ? blockedReason : undefined} type="button">
            {busy === 'issue' ? t('common.busy') : t('qd.action.issue')}
          </button>
        )}
        {issued && canIssue && (
          <>
            <button className="button" disabled={disabled} onClick={() => decide('accepted')} type="button">{t('qd.action.accept')}</button>
            <button className="button" disabled={disabled} onClick={() => decide('rejected')} type="button">{t('qd.action.reject')}</button>
          </>
        )}
        {(draft || issued) && canIssue && (
          <button className="button" disabled={disabled} onClick={() => decide('voided')} type="button">{t('qd.action.void')}</button>
        )}
        {/* 导出语言：默认跟随界面；发给别的语言的客户时可以指定另一种 */}
        <ExportLanguageSelect disabled={disabled} onChange={setExportLocale} testId="quotation-export-language" value={exportLocale} />
        <button className="button" disabled={disabled} onClick={() => exportFile('internal')} type="button">
          {busy === 'export-internal' ? t('qd.action.exporting') : t('qd.action.export')}
        </button>
        <button className="button" disabled={disabled} onClick={() => exportFile('customer')} type="button">
          {busy === 'export-customer' ? t('qd.action.exporting') : t('qd.action.exportCustomer')}
        </button>
        <button className="button" disabled={disabled} onClick={() => exportFile('customer', 'pdf')} type="button">
          {busy === 'export-pdf' ? t('qd.action.exporting') : t('qd.action.exportPdf')}
        </button>
        {exportFileId && (
          <a className="button primary" download href={`/api/stored-files/${exportFileId}/download`}>
            ↓ {t('qd.action.download')}
          </a>
        )}
        <Link className="button" href="/quotations">{t('qt.backToList')}</Link>
        {draft && blocked && <span className="muted" style={{ fontSize: 12 }}>{blockedReason}</span>}
        {error && <span role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</span>}
      </section>

      {/* ── 历次导出：每一份都留得下、对得上（最近的一次在最上面，与操作栏的下载是同一份） ── */}
      {(quotation.exportHistory?.length ?? 0) > 1 && (
        <section className="card qd-exports">
          <h3>{t('qd.exports.title')}</h3>
          <ul>
            {[...(quotation.exportHistory || [])].reverse().map((entry, index) => (
              <li key={entry.id || `${entry.exportedAt}-${index}`}>
                <a download href={`/api/stored-files/${relationId(entry.file)}/download`}>↓ {t('qd.action.download')}</a>
                <span>{entry.audience === 'customer' ? t('qd.exports.customer') : t('qd.exports.internal')}</span>
                {/* 计价差异：写明对比的是哪两次（第 163 节之前导出的没有这两个字段） */}
                {typeof entry.compareFrom === 'number' && typeof entry.compareTo === 'number' && (
                  <span className="mono-num">{say('qd.exports.compareEntry', { from: entry.compareFrom, to: entry.compareTo })}</span>
                )}
                {/* 没有格式的是 Excel（加这个字段之前导出的） */}
                <span>{t(entry.format === 'pdf' ? 'qd.exports.format.pdf' : 'qd.exports.format.excel')}</span>
                {languageOf(entry.exportLocale) && <span>{languageOf(entry.exportLocale)}</span>}
                <span className="mono-num">{formatDateTime(entry.exportedAt, locale)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ── 页签 ── */}
      <div className="tabs" role="tablist" style={{ marginBottom: 8 }}>
        {tabs.map((key) => (
          <button
            aria-selected={tab === key}
            className={`tab ${tab === key ? 'active' : ''}`}
            key={key}
            // 「计价记录」的数据在服务端读：点它的时候顺带把地址栏换成这个页签，页面跟着把数据读出来；其余的只改本地的状态
            onClick={() => {
              setTab(key)
              if (key === 'compare') router.push(`/quotations/${quotation.id}?tab=compare`, { scroll: false })
            }}
            role="tab"
            type="button"
          >
            {t(`qd.tabs.${key}`)}
            {key === 'gaps' && gapCount > 0 && <span className="muted" style={{ fontSize: 11, marginLeft: 5 }}>{gapCount}</span>}
          </button>
        ))}
      </div>

      {tab === 'items' && (
        <section className="card">
          <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('qd.pricing.note')}</p>
          {multiLevel && (
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 10, margin: '0 0 8px' }}>
              <span className="muted">{t('qd.items.multiLevel').replace('{levels}', String(summary.levelCount ?? 1)).replace('{subs}', String(summary.subBomCount ?? 0))}</span>
              <button className="button" data-testid="quotation-items-levels" onClick={() => setTopOnly(!topOnly)} type="button">{t(topOnly ? 'qd.items.allLevels' : 'qd.items.topOnly')}</button>
            </div>
          )}
          <ResizableTable storageKey="quotations.detail.items">
            <table className="qd-items">
              <thead>
                <tr>
                  <th>{t('qd.col.line')}</th>
                  <th>{t('field.refdes')}</th>
                  <th>{t('field.description')}</th>
                  <th>{t('qd.col.customerPN')}</th>
                  <th>{t('field.materialCode')}</th>
                  <th>{t('field.manufacturerPN')}</th>
                  <th>{t('field.qty')}</th>
                  {multiLevel && <th title={t('qd.col.totalQtyHint')}>{t('qd.col.totalQty')}</th>}
                  <th>{t('qd.col.ps')}</th>
                  <th>{t('qd.col.source')}</th>
                  <th title={t('qd.col.sourcePriceHint')}>{t('qd.col.sourcePrice')}</th>
                  <th>{t('qd.col.tier')}</th>
                  <th>{t('qd.col.unitCost')}</th>
                  <th>{t('qd.col.unitPrice')}</th>
                  <th title={t('qd.col.feeUnitHint')}>{t('qd.col.feeUnit')}</th>
                  <th>{t('qd.col.extPrice')}</th>
                  <th>{t('qd.col.flags')}</th>
                </tr>
              </thead>
              <tbody>
                {shownItems.map((item) => (
                  <ItemRow item={item} key={item.id} lineLabel={lineLabel(item)} multiLevel={multiLevel} />
                ))}
              </tbody>
            </table>
          </ResizableTable>
          {feeUnresolved > 0 && (
            <p style={{ color: 'var(--warn, #b45309)', fontSize: 12, margin: '8px 0 0' }}>{countText(locale, 'qd.fee.unresolved', feeUnresolved)}</p>
          )}
          {dfmReview && <DfmReviewCard lineLabelOf={rowLabelOf(items, lineLabel)} review={dfmReview} total={dfmTotal} />}
        </section>
      )}

      {tab === 'summary' && <SummaryTab currency={currency} items={items} summary={summary} />}

      {tab === 'gaps' && (
        <section className="card">
          <Gaps items={items} lineLabel={lineLabel} money={money} multiLevel={multiLevel} />
        </section>
      )}

      {tab === 'rates' && (
        <section className="card">
          <h3>{t('qd.rates.title')}</h3>
          <ResizableTable storageKey="quotations.detail.rates">
            <table>
              <thead>
                <tr><th>{t('qd.rates.currency')}</th><th>{t('qd.rates.rate')}</th><th>{t('qd.rates.effectiveOn')}</th></tr>
              </thead>
              <tbody>
                {Object.entries(ratesOf(quotation)).map(([name, entry]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className="mono-num">{formatMoney(entry.rate, 4)}</td>
                    <td className="mono-num">{text(entry.effectiveOn).slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
          <h3 style={{ marginTop: 16 }}>{t('qd.sources.title')}</h3>
          <ResizableTable storageKey="quotations.detail.sources">
            <table>
              <thead>
                <tr><th>{t('qd.col.line')}</th><th>{t('field.materialCode')}</th><th>{t('qd.col.source')}</th><th>{t('qd.col.ps')}</th><th>{t('qd.col.sourcePrice')}</th><th>{t('qd.col.tier')}</th><th>{t('qd.sources.converted')}</th></tr>
              </thead>
              <tbody>
                {items.flatMap((item) =>
                  records(item.alternatives).map((alternative, index) => (
                    <tr key={`${item.id}-${index}`}>
                      <td className="mono-num">{lineLabel(item)}</td>
                      <td className="mono">{item.materialCode}</td>
                      <td>{text(alternative.priceListName)} <span className="muted">({text(alternative.priceListCode)})</span></td>
                      <td><StatusBadge value={text(alternative.kind)} /></td>
                      <td className="mono-num">{text(alternative.sourceCurrency)} {formatMoney(number(alternative.sourceUnitPrice), 4)}</td>
                      <td className="mono-num">{text(alternative.tierQty)}</td>
                      <td className="mono-num">{formatMoney(number(alternative.unitPriceQuoted), 4)}</td>
                    </tr>
                  )),
                )}
                {items.every((item) => records(item.alternatives).length === 0) && (
                  <tr><td className="muted" colSpan={7} style={{ padding: 16, textAlign: 'center' }}>{t('qd.sources.none')}</td></tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </section>
      )}

      {tab === 'compare' && compare && (
        <QuotationComparePanel
          compare={compare ?? { revisions: [], from: null, to: null, diff: null }}
          exporting={busy === 'export-diff'}
          onExport={(from, to) => exportFile('internal', 'xlsx', { from, to })}
          quotationId={quotation.id}
        />
      )}

      {tab === 'history' && (
        <section className="card">
          <ResizableTable storageKey="quotations.detail.history">
            <table>
              <thead>
                <tr><th>{t('qd.history.col.time')}</th><th>{t('field.action')}</th><th>{t('field.actor')}</th><th>{t('field.detail')}</th></tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="mono-num">{formatDateTime(log.createdAt, locale)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{t(`audit.action.${log.action}`)}</td>
                    <td>{log.actorName || '—'}</td>
                    <td className="muted" style={{ fontSize: 12 }}>{describeLog(log.afterData, t, money)}</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr><td className="muted" colSpan={4} style={{ padding: 16, textAlign: 'center' }}>{t('qd.history.empty')}</td></tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </section>
      )}
    </>
  )
}

// BOM 行的键 → 明细序号（评审结果里记的是 BOM 行的键，页面上按序号显示）
const rowLabelOf = (items: Item[], lineLabel: (item: Item) => number | string): Map<string, number | string> => {
  const labels = new Map<string, number | string>()
  for (const item of items) {
    const key = relationId(item.bomRow)
    if (key && !labels.has(key)) labels.set(key, lineLabel(item))
  }
  return labels
}

// 可制造性评审块（清单第 197 节）：命中的检查项按风险从高到低分组，每组列检查项、提示、涉及的行与数量、每件调整额与调整小计
const RISK_ORDER: Array<'high' | 'medium' | 'low'> = ['high', 'medium', 'low']

const DfmReviewCard = ({ review, lineLabelOf, total }: { review: DfmReviewRecord; lineLabelOf: Map<string, number | string>; total: number }) => {
  const t = useT()
  const byRisk = (risk: 'high' | 'medium' | 'low') => review.findings.filter((finding) => finding.risk === risk)
  return (
    <div style={{ marginTop: 14 }} data-testid="quotation-dfm">
      <h3 style={{ fontSize: 13, margin: '0 0 4px' }}>{t('qd.fee.title')}</h3>
      <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
        {t('qd.fee.reviewedBy').replace('{version}', review.feeVersion || '—')}
        {' · '}
        {t('qd.fee.total').replace('{n}', formatMoney(total))}
      </p>
      <ResizableTable storageKey="quotations.detail.dfm">
        <table>
          <thead>
            <tr>
              <th>{t('dfm.col.risk')}</th>
              <th>{t('dfm.col.check')}</th>
              <th>{t('dfm.col.message')}</th>
              <th>{t('dfm.col.lines')}</th>
              <th>{t('dfm.col.qty')}</th>
              <th>{t('dfm.col.adj')}</th>
              <th>{t('dfm.col.adjTotal')}</th>
            </tr>
          </thead>
          <tbody>
            {RISK_ORDER.flatMap((risk) =>
              byRisk(risk).map((finding) => (
                <tr key={finding.checkId}>
                  <td><span className={`status ${risk === 'high' ? 'danger' : risk === 'medium' ? 'warn' : 'ok'}`}>{t(`dfm.risk.${risk}`)}</span></td>
                  <td>{finding.title}</td>
                  <td className="muted" style={{ fontSize: 12 }}>{finding.message}</td>
                  <td className="mono" style={{ fontSize: 12 }} title={finding.lineKeys.map((key) => String(lineLabelOf.get(key) ?? key)).join(', ')}>
                    {finding.lineKeys.map((key) => lineLabelOf.get(key) ?? key).join(', ')}
                  </td>
                  <td className="mono-num">{finding.quantity}</td>
                  <td className="mono-num">{formatMoney(finding.adjustmentPerPieceCNY, 2)}</td>
                  <td className="mono-num">{formatMoney(finding.adjustmentCNY, 2)}</td>
                </tr>
              )),
            )}
            {review.findings.length === 0 && (
              <tr><td className="muted" colSpan={7} style={{ padding: 12, textAlign: 'center' }}>{t('qd.fee.none')}</td></tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
    </div>
  )
}

const ItemRow = ({ item, lineLabel, multiLevel }: { item: Item; lineLabel: number | string; multiLevel: boolean }) => {
  const t = useT()
  const currency = item.sourceCurrency || ''
  // 引用子 BOM 的那一行（多级 BOM）：描述里写着是哪一份，可以点过去
  const subBomId = relationId(item.subBom)
  const subBomLabel = item.subBom && typeof item.subBom === 'object' ? text(item.subBom.versionLabel) : ''
  // 子 BOM 里的行往里缩一格，看得出它属于哪个子装配
  const indent = (levelOf(item) - 1) * 14
  // 标记的文案在 qd.flag.<标记> 里；没有登记的标记原样显示
  const flagText = records(item.flags)
    .map((flag) => {
      const label = t(`qd.flag.${text(flag)}`)
      return label === `qd.flag.${text(flag)}` ? text(flag) : label
    })
    .join('；')
  return (
    <tr>
      <td className="mono-num" style={indent ? { paddingLeft: indent } : undefined}>{lineLabel}</td>
      <td className="mono" style={{ whiteSpace: 'nowrap' }} title={item.refdes || undefined}>{item.refdes || '—'}</td>
      <td style={{ maxWidth: 340 }} title={item.description || undefined}>
        {subBomId ? (
          <>
            <span className="badge">{t('qd.col.subBom')}</span>{' '}
            <Link href={`/bom/${subBomId}`}>{subBomLabel || subBomId}</Link>
            {item.description ? <span className="muted"> · {item.description}</span> : null}
          </>
        ) : (
          item.description || <span className="muted">—</span>
        )}
      </td>
      <td className="mono">{item.customerPartNumber || '—'}</td>
      <td className="mono">{item.materialCode || '—'}</td>
      <td className="mono">{item.manufacturerPN || '—'}</td>
      <td className="mono-num">{item.qty}</td>
      {multiLevel && <td className="mono-num">{item.totalQty ?? item.qty}</td>}
      <td><StatusBadge value={item.pricingStatus} /></td>
      <td style={{ maxWidth: 200 }} title={item.priceListName || item.priceListCode || undefined}>{item.priceListCode || '—'}</td>
      <td className="mono-num">{item.sourceUnitPrice === null || item.sourceUnitPrice === undefined ? '—' : `${currency} ${formatMoney(item.sourceUnitPrice, 4)}`}</td>
      <td className="mono-num">{item.tierQty ?? '—'}</td>
      <td className="mono-num">{formatMoney(item.unitCost, 4)}</td>
      <td className="mono-num">{formatMoney(item.unitPrice, 4)}</td>
      {/* 加工费（清单第 197 节）：解析不出（人工确认对不上 / 自动解析对不上）的行是空格子，并标出原因 */}
      <td className="mono-num">
        {item.processingFeePerPiece === null || item.processingFeePerPiece === undefined ? (
          item.feeStatus === 'unmapped' || item.feeStatus === 'no-rule' ? (
            <span className="muted" title={t(FEE_RESOLUTION_KEYS[item.feeStatus] ?? 'fee.resolution.noRule')}>{t('qd.fee.unresolvedCell')}</span>
          ) : (
            '—'
          )
        ) : (
          formatMoney(item.processingFeePerPiece, 4)
        )}
      </td>
      <td className="mono-num" style={{ fontWeight: 600, textAlign: 'right' }}>{formatMoney(item.extendedPrice)}</td>
      <td className="muted" style={{ fontSize: 12 }}>{flagText}</td>
    </tr>
  )
}

const SummaryTab = ({ currency, items, summary }: { currency: string; items: Item[]; summary: Record<string, unknown> }) => {
  const t = useT()
  const locale = useLocale()
  const say = translatorFor(locale)
  const block = (title: string, columns: string[], rows: Array<Array<string | number>>) => (
    <div style={{ marginBottom: 14 }}>
      <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>{title}</h3>
      <div className="table-wrap">
        <table>
          <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, cellIndex) => (
                  <td className={typeof cell === 'number' ? 'mono-num' : undefined} key={cellIndex}>
                    {typeof cell === 'number' ? formatMoney(cell, 2) : cell}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (<tr><td className="muted" colSpan={columns.length} style={{ padding: 12, textAlign: 'center' }}>—</td></tr>)}
          </tbody>
        </table>
      </div>
    </div>
  )
  return (
    <section className="card">
      <p className="muted" style={{ fontSize: 12, margin: '0 0 12px' }}>
        {t('qd.summary.counts')
          .replace('{items}', String(summary.itemCount ?? items.length))
          .replace('{priced}', String(summary.pricedCount ?? 0))
          .replace('{customer}', String(summary.customerPricedCount ?? 0))
          .replace('{noPrice}', String(summary.noPriceCount ?? 0))
          .replace('{unmatched}', String(summary.unmatchedCount ?? 0))
          .replace('{open}', String(summary.openRows ?? 0))
          .replace('{excluded}', String(summary.excludedCount ?? 0))}
      </p>
      {block(t('qd.summary.byCategory'), [t('qd.col.category'), `${t('qd.total.materialCost')} (${currency})`, t('qd.summary.share')], records(summary.costByCategory).map((entry) => [text(entry.category), Number(entry.cost), `${formatMoney(number(entry.pct))}%`]))}
      {block(t('qd.summary.bySupplier'), [t('qd.col.source'), `${t('qd.total.materialCost')} (${currency})`, t('qd.summary.share')], records(summary.costBySupplier).map((entry) => [text(entry.priceListName) || text(entry.priceListCode), Number(entry.cost), `${formatMoney(number(entry.pct))}%`]))}
      {block(t('qd.summary.byCurrency'), [t('qd.rates.currency'), t('qd.summary.originalCost')], records(summary.costByCurrency).map((entry) => [text(entry.currency), Number(entry.cost)]))}
      {/* 多级 BOM：各层加起来就是材料成本（子装配的成本算在它展开出来的行上） */}
      {Number(summary.levelCount ?? 1) > 1 &&
        block(
          t('qd.summary.byLevel'),
          [t('qd.col.level'), t('qt.col.items'), `${t('qd.total.materialCost')} (${currency})`, t('qd.summary.share')],
          records(summary.costByLevel).map((entry) => [
            say('qd.col.levelNo', { n: Number(entry.level) }),
            text(entry.itemCount),
            Number(entry.cost),
            `${formatMoney(number(entry.pct))}%`,
          ]),
        )}
      <p style={{ margin: 0 }}>
        <span className="muted">{t('qd.total.savings')}</span>{' '}
        <b>{currency} {formatMoney(Number(summary.potentialSavings ?? 0))}</b>{' '}
        <span className="muted" style={{ fontSize: 12 }}>{t('qd.gaps.savingDesc')}</span>
      </p>
    </section>
  )
}

const Gaps = ({ items, lineLabel, money, multiLevel }: { items: Item[]; lineLabel: (item: Item) => number | string; money: (amount: unknown) => string; multiLevel: boolean }) => {
  const t = useT()
  // 多级 BOM 里按每份顶层 BOM 的累计数量看；单层就是这一行自己的数量
  const qtyOf = (item: Item) => (multiLevel ? item.totalQty ?? item.qty : item.qty)
  const noPrice = items.filter((item) => item.pricingStatus === 'no_price')
  const unmatched = items.filter((item) => item.pricingStatus === 'unmatched')
  const withSubstitutes = items.filter((item) => records(item.substitutes).length > 0)
  if (noPrice.length === 0 && unmatched.length === 0 && withSubstitutes.length === 0) {
    return <p className="muted" style={{ margin: 0 }}>{t('qd.gaps.none')}</p>
  }
  const gapTable = (title: string, rows: Item[], reason: string) => (
    <div style={{ marginBottom: 14 }}>
      <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>{title}（{rows.length}）</h3>
      <ResizableTable storageKey="quotations.detail.gaps">
        <table>
          <thead><tr><th>{t('qd.col.line')}</th><th>{t('field.refdes')}</th><th>{t('field.description')}</th><th>{t('field.materialCode')}</th><th>{t('field.manufacturerPN')}</th><th>{t('field.qty')}</th><th>{t('qd.gaps.reason')}</th></tr></thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.id}>
                <td className="mono-num">{lineLabel(item)}</td>
                <td className="mono">{item.refdes || '—'}</td>
                <td style={{ maxWidth: 300 }}>{item.description || '—'}</td>
                <td className="mono">{item.materialCode || '—'}</td>
                <td className="mono">{item.manufacturerPN || '—'}</td>
                <td className="mono-num">{qtyOf(item)}</td>
                <td className="muted" style={{ fontSize: 12 }}>{reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ResizableTable>
    </div>
  )
  return (
    <>
      {unmatched.length > 0 && gapTable(t('qd.gaps.unmatched'), unmatched, t('qd.gaps.unmatchedReason'))}
      {noPrice.length > 0 && gapTable(t('qd.gaps.noPrice'), noPrice, t('qd.gaps.noPriceReason'))}
      {withSubstitutes.length > 0 && (
        <div>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>{t('qd.gaps.savings')}</h3>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('qd.gaps.savingDesc')}</p>
          <ResizableTable storageKey="quotations.detail.savings">
            <table>
              <thead><tr><th>{t('qd.col.line')}</th><th>{t('field.refdes')}</th><th>{t('qd.gaps.savingCol.current')}</th><th>{t('qd.gaps.savingCol.substitute')}</th><th>{t('qd.gaps.savingCol.unitCost')}</th><th>{t('field.qty')}</th><th>{t('qd.gaps.savingCol.saving')}</th></tr></thead>
              <tbody>
                {withSubstitutes.map((item) => {
                  // 每行列最省的那一个候选
                  const best = records(item.substitutes)[0]
                  return (
                    <tr key={item.id}>
                      <td className="mono-num">{lineLabel(item)}</td>
                      <td className="mono">{item.refdes || '—'}</td>
                      <td className="mono">{item.materialCode} <span className="muted">{formatMoney(item.unitCost, 4)}</span></td>
                      <td className="mono">
                        {typeof best.materialId === 'string' ? <Link href={`/materials/${best.materialId}`}>{text(best.materialCode)}</Link> : text(best.materialCode)}{' '}
                        <span className="muted">{text(best.manufacturerPN)}</span>
                      </td>
                      <td className="mono-num">{formatMoney(number(best.unitCost), 4)}</td>
                      <td className="mono-num">{qtyOf(item)}</td>
                      <td className="mono-num" style={{ color: 'var(--ok)', fontWeight: 600 }}>{money(best.saving)}（{formatMoney(number(best.savingPct))}%）</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        </div>
      )}
    </>
  )
}

// 操作记录里的一行说明：按动作挑几个要紧的字段
const describeLog = (data: Record<string, unknown> | null, t: Translate, money: (amount: unknown) => string) => {
  if (!data) return ''
  const parts: string[] = []
  if (typeof data.previousTotal === 'number' && typeof data.total === 'number' && data.previousTotal !== data.total) {
    parts.push(`${t('qd.history.previous')} ${money(data.previousTotal)} → ${money(data.total)}`)
  } else if (typeof data.total === 'number') {
    parts.push(`${t('qd.total.total')} ${money(data.total)}`)
  }
  if (typeof data.items === 'number') parts.push(`${t('qt.col.items')} ${data.items}`)
  if (typeof data.rateDate === 'string') parts.push(`${t('qd.info.rateDate')} ${data.rateDate.slice(0, 10)}`)
  if (typeof data.validUntil === 'string') parts.push(`${t('qd.info.validUntil')} ${data.validUntil.slice(0, 10)}`)
  if (data.allowUnpriced === true) parts.push(t('qd.history.withUnpriced'))
  if (typeof data.previousStatus === 'string') parts.push(`${t(`status.${data.previousStatus}`)} → ${t(`status.${data.status}`)}`)
  if (typeof data.filename === 'string') parts.push(data.filename)
  return parts.join(' · ')
}
