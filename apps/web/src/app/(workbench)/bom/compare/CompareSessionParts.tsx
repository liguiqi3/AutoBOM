'use client'

import Link from 'next/link'

import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import type { CompareSessionView } from '@/modules/bom/client'
import { formatDateTime } from '@/lib/utils/datetime'

// 对比记录在三个对比页上共用的两块（清单第 191 节）：上面的一条状态栏（进度、没定的处数、定稿）与下面的取舍记录。
// 记录里的取舍只追加：状态栏按每一行最新的一条算进度，取舍记录列出全部历史

// 一处差异的行标识：与核心包的 diffEntryKey 同一个算法（新版有的按新版行，被删除的行按旧版行）
export const rowKeyOf = (row: { base?: { rowId: string } | null; target?: { rowId: string } | null }): string => row.target?.rowId || row.base?.rowId || ''

const DIFF_KINDS = new Set(['unchanged', 'refdes_moved', 'changed', 'added', 'removed'])
const choiceKey = (choice: string) => (choice === 'keep' ? 'cs.keep' : choice === 'accept' ? 'cs.accept' : 'cs.revert')
// 取舍记的那一行的类型：换版对比是差异的类型，转换对比是行的状态
const rowKindKey = (kind: string) => (DIFF_KINDS.has(kind) ? `cmp.kind.${kind}` : `cvd.state.${kind}`)

export const CompareSessionBar = ({
  session,
  openRows,
  busy,
  onFinalize,
  restartHref,
  onRestart,
  children,
}: {
  session: CompareSessionView | null
  // 转换对比：这份 BOM 此刻还待定的行数；换版对比不用
  openRows?: number | null
  busy: boolean
  onFinalize: () => void
  // 记录定稿之后只读：再记一份回到同一对输入的起点（不带记录）；不给就没有这个入口
  restartHref?: string
  // 点「再记一份」时先把页面上的记录放掉（同一个页面组件不会重新挂载，不放的话旧记录还留着）
  onRestart?: () => void
  children?: React.ReactNode
}) => {
  const t = useT()
  const locale = useLocale()
  if (!session) {
    return (
      <div className="filter-bar" data-testid="cs-bar" style={{ marginBottom: 12 }}>
        <span className="muted">{t('cs.recordHint')}</span>
        <Link className="button sm" href="/bom/compare/sessions" style={{ marginLeft: 'auto' }}>
          {t('cs.list.title')}
        </Link>
      </div>
    )
  }
  const undecided = Math.max(0, session.toDecide - session.decided)
  // 转换对比看这份 BOM 此刻还有没有待定的行；另两种看应定的处数
  const byOpenRows = openRows !== undefined && openRows !== null
  const complete = byOpenRows ? openRows === 0 : undecided === 0
  return (
    <div className="filter-bar" data-testid="cs-bar" style={{ marginBottom: 12 }}>
      <span className={`status ${session.status === 'finalized' ? 'ok' : 'info'}`} data-testid="cs-status">
        {t(session.status === 'finalized' ? 'cs.finalized' : 'cs.open')}
      </span>
      <span data-testid="cs-progress" style={{ whiteSpace: 'nowrap' }}>
        {t('cs.doneLabel')} <span className="mono-num">{session.decided}</span> / {t('cs.toDecideLabel')} <span className="mono-num">{session.toDecide}</span>
      </span>
      {byOpenRows && (
        <span className={openRows > 0 ? 'status warn' : 'status ok'} data-testid="cs-open-rows">
          {countText(locale, 'cs.rows.open', openRows)}
        </span>
      )}
      {!byOpenRows && undecided > 0 && (
        <span className="muted" data-testid="cs-undecided">
          {countText(locale, 'cs.undecided', undecided)}
        </span>
      )}
      {complete && session.status === 'open' && (
        <span className="status ok" data-testid="cs-all-decided">
          {t('cs.allDecided')}
        </span>
      )}
      {session.stale && <span className="status warn">{t('cs.stale')}</span>}
      {session.canDecide && session.status === 'open' && (
        <button className="primary" data-testid="cs-finalize" disabled={busy || !complete} onClick={onFinalize} title={complete ? undefined : t('cs.finalizeBlocked')} type="button">
          {t('cs.finalize')}
        </button>
      )}
      {session.status === 'finalized' && restartHref && (
        <Link className="button sm" data-testid="cs-new-record" href={restartHref} onClick={onRestart} title={t('cs.newRecordTitle')}>
          {t('cs.newRecord')}
        </Link>
      )}
      {children}
      <Link className="button sm" data-testid="cs-history-link" href="/bom/compare/sessions" style={{ marginLeft: 'auto' }}>
        {t('cs.list.title')}
      </Link>
    </div>
  )
}

export const CompareSessionHistory = ({
  session,
  busy,
  onRevert,
  rowLabel,
}: {
  session: CompareSessionView | null
  busy: boolean
  onRevert: (decisionId: string) => void
  // 行标识是人看不懂的（BOM 行的编号）：页面按自己的数据给出这一行叫什么（位号与料号）；不给就只显示行标识
  rowLabel?: (rowKey: string) => string
}) => {
  const t = useT()
  const locale = useLocale()
  if (!session || session.history.length === 0) return null
  const shown = session.history.slice(0, 50)
  return (
    <details className="panel" data-testid="cs-history" style={{ marginTop: 12 }}>
      <summary>
        {t('cs.history')}
        <span className="muted"> · {session.history.length}</span>
      </summary>
      <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
        {shown.map((item) => {
          const current = session.decisions[item.rowKey]?.id === item.id
          const label = rowLabel?.(item.rowKey) ?? ''
          return (
            <li data-testid="cs-history-item" key={item.id} style={{ alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <span className={`status ${item.choice === 'revert' ? 'warn' : item.choice === 'keep' ? 'info' : 'ok'}`}>{t(choiceKey(item.choice))}</span>
              {item.rowKind && (
                <span className="muted" title={item.rowKind}>
                  {t(rowKindKey(item.rowKind))}
                </span>
              )}
              <span className="mono" data-testid="cs-history-row" title={item.rowKey}>
                {label || item.rowKey}
              </span>
              {item.reviewAction && <span className="muted">{t(`status.${item.reviewAction}`)}</span>}
              <span className="muted">
                {item.createdByName}
                {item.createdAt ? ` · ${formatDateTime(item.createdAt, locale)}` : ''}
              </span>
              {item.comment && <span className="muted">{item.comment}</span>}
              {current && item.choice !== 'revert' && item.origin === 'manual' && session.status === 'open' && session.canDecide && (
                <button className="button sm" data-testid="cs-history-revert" disabled={busy} onClick={() => onRevert(item.id)} title={t('cs.revert')} type="button">
                  ↺
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
        {t('cs.historyNote')}
      </p>
    </details>
  )
}
