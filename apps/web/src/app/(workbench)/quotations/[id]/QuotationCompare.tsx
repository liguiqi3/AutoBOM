'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { translatorFor } from '@/i18n/language'
import type { QuotationCompare, QuotationDiffRow, RevisionChange, RevisionItem, RevisionRowKind } from '@/modules/quotation/client'
import { formatMoney, hierarchicalNumbers, levelOf } from '@/modules/quotation/client'
import { formatDateTime } from '@/lib/utils/datetime'

// 报价单详情的「计价记录」页签（清单第 163 节）：历次计价一张表；选定的两次计价之间的合计的差与逐行差异。
// 数据由页面在服务端读好传进来；换对比的两端走地址栏上的 from / to（页面重新读），导出走操作栏那条导出任务的路。这里只管显示

const KIND_LABEL: Record<RevisionRowKind, string> = {
  added: 'qd.diff.kind.added',
  removed: 'qd.diff.kind.removed',
  changed: 'qd.diff.kind.changed',
  unchanged: 'qd.diff.kind.unchanged',
}
const CHANGE_LABEL: Record<RevisionChange, string> = {
  material: 'qd.diff.change.material',
  qty: 'qd.diff.change.qty',
  status: 'qd.diff.change.status',
  source: 'qd.diff.change.source',
  cost: 'qd.diff.change.cost',
  price: 'qd.diff.change.price',
  amount: 'qd.diff.change.amount',
  fee: 'qd.diff.change.fee',
  subBom: 'qd.diff.change.subBom',
}
// 怎么来的：没有登记的写法（以后的取值）按「重新计价」显示
const ORIGIN_LABEL: Record<string, string> = {
  create: 'qd.rev.origin.create',
  reprice: 'qd.rev.origin.reprice',
  baseline: 'qd.rev.origin.baseline',
}

const text = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : String(value))
// 差额带着正负号；没有差额（两版币种不同、或没有上一次）是破折号
const deltaText = (cents: number | null) => (cents === null ? '—' : `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${formatMoney(Math.abs(cents) / 100)}`)

// 没变的字段只写一个值；变了的原先划掉、后面是现在的
const Changed = ({ after, before, changed, decimals = 0 }: { after: number | string | null | undefined; before: number | string | null | undefined; changed: boolean; decimals?: number }) => {
  const show = (value: number | string | null | undefined) => (typeof value === 'number' ? formatMoney(value, decimals) : text(value))
  if (!changed) return <>{show(after ?? before)}</>
  return (
    <>
      <span className="muted" style={{ textDecoration: 'line-through' }}>{show(before)}</span>
      {' → '}
      {show(after)}
    </>
  )
}

// 序号：多级 BOM 里子 BOM 的行写成层级序号（2.1），第一层就是序号本身
const lineText = (numbers: Map<number, string>, lineNo: number): number | string => {
  const value = numbers.get(lineNo) ?? String(lineNo)
  return value.includes('.') ? value : Number(value)
}

const DiffRow = ({ row, numbers }: { row: QuotationDiffRow; numbers: Map<number, string> }) => {
  const t = useT()
  const before = row.before
  const after = row.after
  const has = (change: RevisionChange) => row.changes.includes(change)
  const status = after?.pricingStatus ?? before?.pricingStatus
  // 子 BOM 里的行往里缩一格
  const indent = (levelOf(after ?? before) - 1) * 14
  return (
    <tr>
      <td className="mono-num" style={indent ? { paddingLeft: indent } : undefined}>{lineText(numbers, row.lineNo)}</td>
      <td className="mono" style={{ whiteSpace: 'nowrap' }} title={text(after?.refdes ?? before?.refdes)}>{text(after?.refdes ?? before?.refdes)}</td>
      <td style={{ maxWidth: 280 }} title={text(after?.description ?? before?.description)}>{text(after?.description ?? before?.description)}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <span className={`status ${row.kind === 'unchanged' ? 'ok' : row.kind === 'removed' ? 'danger' : 'warn'}`}>{t(KIND_LABEL[row.kind])}</span>
        {row.changes.map((change) => (
          <span className="muted" key={change} style={{ fontSize: 11, marginLeft: 4 }}>{t(CHANGE_LABEL[change])}</span>
        ))}
      </td>
      <td className="mono"><Changed after={after?.materialCode} before={before?.materialCode} changed={has('material')} /></td>
      <td className="mono-num"><Changed after={after?.qty} before={before?.qty} changed={has('qty')} /></td>
      <td style={{ whiteSpace: 'nowrap' }}>
        {has('status') ? (<><StatusBadge value={before?.pricingStatus} />{' → '}<StatusBadge value={after?.pricingStatus} /></>) : <StatusBadge value={status} />}
      </td>
      <td className="mono" style={{ maxWidth: 160 }} title={text(after?.priceListName ?? before?.priceListName)}><Changed after={after?.priceListCode} before={before?.priceListCode} changed={has('source')} /></td>
      <td className="mono-num"><Changed after={after?.unitPrice} before={before?.unitPrice} changed={has('price')} decimals={4} /></td>
      <td className="mono-num"><Changed after={after?.unitCost} before={before?.unitCost} changed={has('cost')} decimals={4} /></td>
      {/* 加工费（清单第 197 节）：两次计价之间的变化；加上之前算的快照里没有，按「—」处理 */}
      <td className="mono-num"><Changed after={after?.processingFeeExtended ?? null} before={before?.processingFeeExtended ?? null} changed={has('fee')} decimals={2} /></td>
      <td className="mono-num" style={{ fontWeight: 600 }}><Changed after={after?.extendedPrice} before={before?.extendedPrice} changed={has('amount')} decimals={2} /></td>
      <td className="mono-num">{deltaText(row.amountDelta)}</td>
    </tr>
  )
}

// 名字带上 Panel：QuotationCompare 是模块入口上的数据类型
export const QuotationComparePanel = ({
  compare,
  quotationId,
  exporting,
  onExport,
}: {
  compare: QuotationCompare
  quotationId: string
  // 导出差异的任务在跑：按钮先禁用
  exporting: boolean
  onExport: (from: number, to: number) => void
}) => {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  // 默认只看有变化的行
  const [showAll, setShowAll] = useState(false)
  const say = translatorFor(locale)
  const { revisions, from, to, diff } = compare
  const latest = revisions[revisions.length - 1]
  const open = (next: { from?: number; to?: number }) => {
    const from = next.from ?? compare.from?.revisionNo
    const to = next.to ?? compare.to?.revisionNo
    router.push(`/quotations/${quotationId}?tab=compare${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`, { scroll: false })
  }
  const rows = diff ? (showAll ? diff.rows : diff.rows.filter((row) => row.kind !== 'unchanged')) : []
  // 多级 BOM：两版里有没有子 BOM 的行；序号各自按所在的快照算（新版有的行按新版，只剩旧版有的按旧版）
  const itemsOf = (side: 'after' | 'before') => (diff ? diff.rows.map((row) => row[side]).filter((item): item is RevisionItem => item !== null) : [])
  const afterNumbers = hierarchicalNumbers(itemsOf('after'))
  const beforeNumbers = hierarchicalNumbers(itemsOf('before'))
  const multiLevel = [...itemsOf('after'), ...itemsOf('before')].some((item) => item.subBom || levelOf(item) > 1)
  const totals = diff
    ? ([
        [t('qd.total.materialCost'), diff.summary.materialCost],
        // 加工费与可制造性调整（清单第 197 节）：加上之前算的快照里没有，两边都是 0、差也是 0
        [t('qd.total.feeTotal'), diff.summary.processingFee],
        [t('qd.total.dfmTotal'), diff.summary.dfmAdjustment],
        [t('qd.total.subtotal'), diff.summary.subtotal],
        [t('qd.total.tax'), diff.summary.taxAmount],
        [t('qd.total.total'), diff.summary.total],
      ] as Array<[string, { before: number; after: number; delta: number | null }]>)
    : []
  const amount = (value: number, currency: string) => `${currency} ${formatMoney(value)}`

  return (
    <>
      <section className="card" data-testid="quotation-compare">
        {revisions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>{t('qd.rev.empty')}</p>
        ) : diff ? (
          <>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 10, marginBottom: 10 }}>
              <span className="muted">{t('qd.diff.compare')}</span>
              <select aria-label={t('qd.diff.from')} onChange={(event) => open({ from: Number(event.target.value) })} value={from?.revisionNo ?? ''}>
                {revisions.filter((revision) => revision.revisionNo !== latest.revisionNo).map((revision) => (
                  <option key={revision.id} value={revision.revisionNo}>{say('qd.rev.no', { n: revision.revisionNo })}</option>
                ))}
              </select>
              <span aria-hidden="true">→</span>
              <select aria-label={t('qd.diff.to')} onChange={(event) => open({ to: Number(event.target.value) })} value={to?.revisionNo ?? ''}>
                {revisions.map((revision) => (
                  <option key={revision.id} value={revision.revisionNo}>{say('qd.rev.no', { n: revision.revisionNo })}</option>
                ))}
              </select>
              <button className="button" data-testid="quotation-export-diff" disabled={exporting} onClick={() => from && to && onExport(from.revisionNo, to.revisionNo)} type="button">
                {exporting ? t('qd.action.exporting') : t('qd.diff.export')}
              </button>
              <span className="mono-num muted">{from?.pricedAt ? formatDateTime(from.pricedAt, locale) : ''} → {to?.pricedAt ? formatDateTime(to.pricedAt, locale) : ''}</span>
            </div>
            {!diff.comparable && (
              <p style={{ color: 'var(--danger)', fontSize: 13, margin: '0 0 8px' }}>{t('qd.diff.currencyChanged').replace('{before}', diff.before.currency).replace('{after}', diff.after.currency)}</p>
            )}
            {/* 带数量的地方写成「叫法: 数量」，英法德不用配单数 */}
            <p style={{ fontSize: 13, margin: '0 0 6px' }}>
              {([
                [t('qd.diff.kind.changed'), diff.summary.changed],
                [t('qd.diff.kind.added'), diff.summary.added],
                [t('qd.diff.kind.removed'), diff.summary.removed],
                [t('qd.diff.kind.unchanged'), diff.summary.unchanged],
                [t('qd.diff.change.price'), diff.summary.priceChanged],
                [t('qd.diff.change.cost'), diff.summary.costChanged],
                // 加工费变了多少行（清单第 197 节）
                [t('qd.diff.change.fee'), diff.summary.feeChanged],
                [t('qd.diff.priced'), diff.summary.priced],
                [t('qd.diff.unpriced'), diff.summary.unpriced],
                // 两版里有子 BOM 的行时才列出这一项
                ...(multiLevel ? ([[t('qd.diff.change.subBom'), diff.summary.subBomChanged]] as Array<[string, number]>) : []),
              ] as Array<[string, number]>).map(([label, count]) => (
                <span key={label} style={{ marginRight: 12 }}>{label}: <b className="mono-num">{count}</b></span>
              ))}
            </p>
            {diff.summary.statusMoves.length > 0 && (
              <p style={{ fontSize: 13, margin: '0 0 10px' }}>
                {diff.summary.statusMoves.map((move) => (
                  <span key={`${move.from}>${move.to}`} style={{ marginRight: 14 }}>
                    <StatusBadge value={move.from} /> → <StatusBadge value={move.to} />: <b className="mono-num">{move.count}</b>
                  </span>
                ))}
              </p>
            )}
            <ResizableTable storageKey="quotations.compare.summary" style={{ marginBottom: 10 }}>
              <table>
                <thead>
                  <tr><th>{t('qd.diff.item')}</th><th>{say('qd.diff.ofRun', { label: t('qd.diff.from'), n: diff.before.revisionNo })}</th><th>{say('qd.diff.ofRun', { label: t('qd.diff.to'), n: diff.after.revisionNo })}</th><th>{t('qd.diff.delta')}</th></tr>
                </thead>
                <tbody>
                  {totals.map(([label, change]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td className="mono-num">{amount(change.before, diff.before.currency)}</td>
                      <td className="mono-num">{amount(change.after, diff.after.currency)}</td>
                      <td className="mono-num" style={{ fontWeight: 600 }}>{deltaText(change.delta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResizableTable>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>{t(diff.comparable ? (diff.summary.balanced ? 'qd.diff.balancedYes' : 'qd.diff.balancedNo') : 'qd.diff.balancedNa')}</p>
            <div style={{ alignItems: 'center', display: 'flex', fontSize: 13, gap: 10, marginBottom: 6 }}>
              <button className="button" onClick={() => setShowAll(!showAll)} type="button">{t(showAll ? 'qd.diff.showChanged' : 'qd.diff.showAll')}</button>
            </div>
            <ResizableTable storageKey="quotations.compare.rows">
              <table>
                <thead>
                  <tr>
                    <th>{t('qd.col.line')}</th>
                    <th>{t('field.refdes')}</th>
                    <th>{t('field.description')}</th>
                    <th>{t('qd.diff.change')}</th>
                    <th>{t('field.materialCode')}</th>
                    <th>{t('field.qty')}</th>
                    <th>{t('qd.col.ps')}</th>
                    <th>{t('qd.col.source')}</th>
                    <th>{t('qd.col.unitPrice')}</th>
                    <th>{t('qd.col.unitCost')}</th>
                    <th>{t('qd.col.feeAmount')}</th>
                    <th>{t('qd.col.extPrice')}</th>
                    <th>{t('qd.diff.delta')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => <DiffRow key={row.key} numbers={row.after ? afterNumbers : beforeNumbers} row={row} />)}
                  {rows.length === 0 && (
                    <tr><td className="muted" colSpan={13} style={{ padding: 16, textAlign: 'center' }}>{t('qd.diff.noChange')}</td></tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </>
        ) : (
          <p className="muted" style={{ margin: 0 }}>{t('qd.rev.single')}</p>
        )}
      </section>

      {revisions.length > 0 && (
        <section className="card" data-testid="quotation-runs">
          <h3>{t('qd.rev.title')}</h3>
          <ResizableTable storageKey="quotations.compare.revisions">
            <table>
              <thead>
                <tr>
                  <th>{t('qd.rev.col.no')}</th>
                  <th>{t('qd.history.col.time')}</th>
                  <th>{t('qd.rev.col.origin')}</th>
                  <th>{t('field.actor')}</th>
                  <th>{t('qd.info.rateDate')}</th>
                  <th>{t('qd.col.line')}</th>
                  <th>{t('status.no_price')}</th>
                  <th>{t('status.unmatched')}</th>
                  <th>{t('qd.total.materialCost')}</th>
                  <th>{t('qd.total.subtotal')}</th>
                  <th>{t('qd.total.total')}</th>
                  <th>{t('qd.rev.deltaPrev')}</th>
                  <th>{t('qd.diff.compare')}</th>
                </tr>
              </thead>
              <tbody>
                {revisions.map((revision, index) => {
                  const previous = revisions[index - 1]
                  // 币种换了之后两次的合计不能相减
                  const delta = previous && previous.currency === revision.currency ? Math.round(revision.totals.total * 100) - Math.round(previous.totals.total * 100) : null
                  const current = revision.revisionNo === to?.revisionNo
                  return (
                    <tr key={revision.id} style={current ? { background: 'var(--accent-soft, #eef6f8)' } : undefined}>
                      <td style={{ whiteSpace: 'nowrap' }}>{say('qd.rev.no', { n: revision.revisionNo })}</td>
                      <td className="mono-num">{formatDateTime(revision.pricedAt, locale)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{t(ORIGIN_LABEL[revision.origin] ?? ORIGIN_LABEL.reprice)}</td>
                      <td>{revision.pricedByName || '—'}</td>
                      <td className="mono-num">{revision.rateDate || '—'}</td>
                      <td className="mono-num">{revision.totals.itemCount}</td>
                      <td className="mono-num">{revision.totals.noPriceCount}</td>
                      <td className="mono-num">{revision.totals.unmatchedCount}</td>
                      <td className="mono-num">{formatMoney(revision.totals.materialCost)}</td>
                      <td className="mono-num">{formatMoney(revision.totals.subtotal)}</td>
                      <td className="mono-num" style={{ fontWeight: 600 }}>{amount(revision.totals.total, revision.currency)}</td>
                      <td className="mono-num">{deltaText(delta)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {!current ? <Link href={`/quotations/${quotationId}?tab=compare&from=${revision.revisionNo}`}>{t('qd.rev.compareWithLatest')}</Link> : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResizableTable>
        </section>
      )}
    </>
  )
}
