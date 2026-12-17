'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react'

import { DiffSplitTable, type DiffColumn, type DiffRow, type DiffTone } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { ListPager } from '@/components/ListPager'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import type { ConversionCandidateView, ConversionDiffData, ConversionDiffRow } from '@/modules/bom/client'
import { formatDateTime } from '@/lib/utils/datetime'


// 转换对比（清单第 188 节）的页面：左边是客户文件里的原始行，右边是转换后的物料（公司物料库里匹配到的），
// 换了料的格子高亮。每一行由人定：「采用」= 确认候选（替代），「保留原厂」= 驳回全部候选、沿用客户原来的料号；
// 没有人工结论时右边显示建议采用的物料。写结论走复核模块现有的逐行与批量接口，写完让服务端重新出数
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const STATES = ['pending', 'unmatched', 'substituted', 'kept', 'ignored', 'waiting'] as const
const MATERIAL_KEYS = ['materialCode', 'normalizedName', 'manufacturer', 'manufacturerPN', 'defaultPackage'] as const
const STATUS_CLASS: Record<(typeof STATES)[number], string> = {
  pending: 'warn',
  unmatched: 'danger',
  substituted: 'ok',
  kept: 'info',
  ignored: '',
  waiting: '',
}
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback)

// 弹窗：开着的时候用 showModal（有遮罩、按 Esc 关得上），关上的时候 close
const Modal = ({ open, onClose, children, testId }: { open: boolean; onClose: () => void; children: ReactNode; testId?: string }) => {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (open && !element.open) element.showModal()
    else if (!open && element.open) element.close()
  }, [open])
  return (
    <dialog
      className="rw-dialog"
      data-testid={testId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      ref={ref}
    >
      {children}
    </dialog>
  )
}

type BatchOutcome = { batchId?: string; changed?: string[]; skipped?: string[]; needsReason?: string[]; needsChoice?: string[] }

export const ConversionDiffWorkbench = ({ data }: { data: ConversionDiffData }) => {
  const { bomFile, pagination, rows, stats, canReview } = data
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  const [checked, setChecked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<{ row: ConversionDiffRow; candidates: ConversionCandidateView[]; chosen: string } | null>(null)
  const [reasonFor, setReasonFor] = useState<{ row: ConversionDiffRow; candidateId: string } | null>(null)
  const [reasonText, setReasonText] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [pendingBatch, setPendingBatch] = useState<{ action: 'confirm_top' | 'reject_all'; rowIds: string[] } | null>(null)
  const [batchComment, setBatchComment] = useState('')
  const [lastBatch, setLastBatch] = useState<{ batchId: string; action: string; changed: number; skipped: number } | null>(null)
  const [batchSkipped, setBatchSkipped] = useState(0)
  const [batchTied, setBatchTied] = useState(0)
  const [, startTransition] = useTransition()
  // 「只看换了料的行」走地址栏，要等服务端重新出数才回来；这里先按点下去的样子显示，免得勾选框弹回去。
  // 记下这一下点的是哪个值、点的时候页面上的值是多少：服务端把新值送回来（与记下的旧值不一样）就自然作废，不用在 effect 里清
  const [diffOverride, setDiffOverride] = useState<{ value: boolean; from: boolean } | null>(null)
  const shownOnlyDiff = diffOverride && diffOverride.from === pagination.onlyDiff ? diffOverride.value : pagination.onlyDiff

  const refresh = useCallback(() => router.refresh(), [router])
  // 客户要求替代料重点复核时，确认一只替代料要先写依据（与复核台同一口径）
  const reviewRequired = data.substitutePolicy === 'require_approval'
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])

  // 筛选与翻页都走地址栏：分享出去的链接打开是同一屏。
  // 以「上一次请求出去的参数」为底、只改这一次点的那几项：连着点两下（点了「全部」紧接着关掉「只看换了料的行」）时，
  // 页面上的参数还是上上次的，照它拼地址会把前一下冲掉（地址栏里只剩 state=kept&diff=0）。服务端的参数回来之后清掉
  const requestedRef = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    requestedRef.current = null
  }, [pagination.state, pagination.q, pagination.onlyDiff, pagination.page])
  const navigate = (next: { state?: string; q?: string; page?: number; diff?: boolean }) => {
    const search = requestedRef.current ?? new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)
    if (next.state !== undefined) {
      if (next.state) search.set('state', next.state)
      else search.delete('state')
    }
    if (next.q !== undefined) {
      if (next.q) search.set('q', next.q)
      else search.delete('q')
    }
    if (next.diff !== undefined) {
      if (next.diff) search.delete('diff')
      else search.set('diff', '0')
    }
    const page = next.page ?? 1
    if (page > 1) search.set('page', String(page))
    else search.delete('page')
    requestedRef.current = search
    setChecked([])
    const suffix = search.toString()
    startTransition(() => {
      router.push(`/bom/${bomFile.id}/diff${suffix ? `?${suffix}` : ''}`)
    })
  }

  // 逐行写结论；返回是否成功。失败时刷新一次：行的状态与客户此刻的偏好按服务端最新的来
  const decide = async (row: ConversionDiffRow, body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/bom-rows/${row.id}/review`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      setChecked((previous) => previous.filter((id) => id !== row.id))
      refresh()
      return true
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
      refresh()
      return false
    } finally {
      setBusy(false)
    }
  }

  const topOf = (row: ConversionDiffRow) => row.candidates.find((candidate) => candidate.isSelected) ?? row.candidates[0] ?? null
  // 采用：首选并列时先让人挑一只；首选是替代料且客户要求重点复核时先写依据
  const accept = (row: ConversionDiffRow) => {
    if (row.topTied && row.candidates.length > 1) {
      const topScore = row.candidates[0].score
      const tied = row.candidates.filter((candidate) => candidate.score === topScore)
      setPicker({ row, candidates: tied, chosen: '' })
      return
    }
    const top = topOf(row)
    if (!top) return
    if (reviewRequired && top.substituteSource) {
      setReasonText('')
      setReasonError('')
      setReasonFor({ row, candidateId: top.candidateId })
      return
    }
    void decide(row, { action: 'confirm_candidate', candidateId: top.candidateId })
  }
  const keep = (row: ConversionDiffRow) => void decide(row, { action: 'reject_all' })
  const ignore = (row: ConversionDiffRow) => void decide(row, { action: 'ignore_row' })
  const undo = (row: ConversionDiffRow) => void decide(row, { action: 'reopen' })

  const confirmPicked = () => {
    if (!picker || !picker.chosen || busy) return
    const candidate = picker.candidates.find((item) => item.candidateId === picker.chosen)
    if (!candidate) return
    if (reviewRequired && candidate.substituteSource) {
      const row = picker.row
      setPicker(null)
      setReasonText('')
      setReasonError('')
      setReasonFor({ row, candidateId: candidate.candidateId })
      return
    }
    setPicker(null)
    void decide(picker.row, { action: 'confirm_candidate', candidateId: picker.chosen })
  }
  // 写依据的弹窗里点「确认」：空白不算依据；提交成功才关
  const submitReason = async () => {
    if (!reasonFor || busy) return
    const comment = reasonText.trim()
    if (!comment) {
      setReasonError(t('rw.sub.reasonMissing'))
      return
    }
    const ok = await decide(reasonFor.row, { action: 'confirm_candidate', candidateId: reasonFor.candidateId, comment })
    if (ok) setReasonFor(null)
  }

  const askBatch = (action: 'confirm_top' | 'reject_all') => {
    const rowIds = checked.filter((id) => {
      const row = byId.get(id)
      return row ? row.state === 'pending' || row.state === 'unmatched' : false
    })
    if (rowIds.length === 0) return
    setError('')
    setBatchComment('')
    setPendingBatch({ action, rowIds })
  }
  const pendingSubs =
    pendingBatch?.action === 'confirm_top' && reviewRequired
      ? pendingBatch.rowIds.filter((id) => byId.get(id)?.substituteSource).length
      : 0
  const runBatch = async () => {
    if (!pendingBatch) return
    const { action, rowIds } = pendingBatch
    setPendingBatch(null)
    setBusy(true)
    setError('')
    try {
      const comment = action === 'confirm_top' ? batchComment.trim() : ''
      setBatchComment('')
      const response = await fetch(`/api/bom/${bomFile.id}/review-batch`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ rowIds, action, ...(comment ? { comment } : {}) }) })
      const result = (await response.json().catch(() => ({}))) as BatchOutcome & { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      const changed = result.changed?.length ?? 0
      setChecked([])
      setLastBatch(changed > 0 && result.batchId ? { batchId: result.batchId, action, changed, skipped: result.skipped?.length ?? 0 } : null)
      setBatchSkipped(result.needsReason?.length ?? 0)
      setBatchTied(result.needsChoice?.length ?? 0)
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }
  const undoBatch = async () => {
    if (!lastBatch) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFile.id}/review-batch`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ undo: lastBatch.batchId }) })
      const result = (await response.json().catch(() => ({}))) as BatchOutcome & { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      setLastBatch(null)
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }

  // 两侧的列：左边是原始 BOM 的字段，右边是转换后的物料
  // 左边是原始 BOM 里要对照的四个字段，右边是转换后的物料（状态放最前，一打开就看得见）；并排的两张表收得进一屏
  const leftColumns: DiffColumn[] = [
    { key: 'refdes', label: t('cmp.field.refdes') },
    { key: 'manufacturerPN', label: t('cmp.field.manufacturerPN'), mono: true },
    { key: 'description', label: t('cmp.field.description'), clamp: 180 },
    { key: 'packageRaw', label: t('cmp.field.packageRaw') },
  ]
  const rightColumns: DiffColumn[] = [
    { key: 'state', label: t('cvd.col.state') },
    { key: 'materialCode', label: t('cvd.col.materialCode'), mono: true },
    { key: 'normalizedName', label: t('cvd.col.materialName'), clamp: 140 },
    { key: 'manufacturerPN', label: t('cmp.field.manufacturerPN'), mono: true },
    { key: 'defaultPackage', label: t('cmp.field.packageRaw') },
  ]

  // 右侧的底色：建议采用（还没有人工结论、换了料）是琥珀色，采用之后是绿色，保留原厂是灰色，未匹配是红色，已忽略变淡
  const tonesOf = (row: ConversionDiffRow): Record<string, DiffTone> => {
    const tones: Record<string, DiffTone> = {}
    if (row.state === 'substituted') for (const key of MATERIAL_KEYS) tones[key] = 'added'
    else if (row.state === 'pending' && row.converted) for (const key of MATERIAL_KEYS) tones[key] = row.samePart ? 'pending' : 'changed'
    else if (row.state === 'kept') for (const key of MATERIAL_KEYS) tones[key] = 'kept'
    else if (row.state === 'unmatched') for (const key of MATERIAL_KEYS) tones[key] = 'removed'
    else for (const key of MATERIAL_KEYS) tones[key] = 'muted'
    return tones
  }

  const tableRows: DiffRow[] = rows.map((row) => {
    const converted = row.converted
    const dash = converted ? '' : '—'
    const decided = (row.state === 'substituted' || row.state === 'kept' || row.state === 'ignored') && row.decision !== null
    const reviewHref = `/review/${bomFile.id}?row=${row.id}`
    return {
      key: row.id,
      select: canReview && (row.state === 'pending' || row.state === 'unmatched') ? { checked: checked.includes(row.id), label: t('cvd.selectRow'), toggle: () => setChecked((previous) => (previous.includes(row.id) ? previous.filter((id) => id !== row.id) : [...previous, row.id])) } : null,
      left: {
        line: row.rowNo,
        cells: {
          refdes: row.refdes,
          customerPartNumber: row.customerPartNumber,
          manufacturerPN: row.manufacturerPN,
          description: row.description,
          packageRaw: row.packageRaw,
          qty: row.qty === null ? '' : row.qty,
          layer: row.layer,
        },
      },
      right: {
        line: row.rowNo,
        cells: {
          materialCode: converted?.materialCode || dash,
          normalizedName: converted?.normalizedName || dash,
          manufacturer: converted?.manufacturer || dash,
          manufacturerPN: converted?.manufacturerPN || dash,
          defaultPackage: converted?.defaultPackage || dash,
          state: (
            <>
              <span className={`status ${STATUS_CLASS[row.state]}`} title={row.decision ? `${t(`review.${row.decision.action}`)} · ${row.decision.reviewedBy} · ${formatDateTime(row.decision.reviewedAt, locale)}` : undefined}>
                {t(`cvd.state.${row.state}`)}
              </span>
              {row.state === 'pending' && converted && converted.source === 'auto' && <span className="cmp-toolbar-note"> {t('cvd.proposed')}</span>}
            </>
          ),
        },
        tones: tonesOf(row),
        empty: row.state === 'unmatched' ? 'removed' : undefined,
      },
      actions: (
        <>
          {canReview && row.state === 'pending' && (
            <>
              <button className="button sm primary" data-testid={`cvd-accept-${row.id}`} disabled={busy || row.candidateCount === 0} onClick={() => accept(row)} type="button">
                {t('cvd.act.accept')}
              </button>
              <button className="button sm" data-testid={`cvd-keep-${row.id}`} disabled={busy} onClick={() => keep(row)} type="button">
                {t('cvd.act.keep')}
              </button>
            </>
          )}
          {canReview && row.state === 'unmatched' && (
            <>
              <Link className="button sm" href={reviewHref}>
                {t('cvd.act.bind')}
              </Link>
              <button className="button sm" data-testid={`cvd-keep-${row.id}`} disabled={busy} onClick={() => keep(row)} type="button">
                {t('cvd.act.keep')}
              </button>
            </>
          )}
          {canReview && (row.state === 'pending' || row.state === 'unmatched') && (
            <button className="button sm" disabled={busy} onClick={() => ignore(row)} title={t('cvd.act.ignoreTitle')} type="button">
              {t('cvd.act.ignore')}
            </button>
          )}
          {canReview && decided && (
            <button className="button sm" data-testid={`cvd-undo-${row.id}`} disabled={busy} onClick={() => undo(row)} type="button">
              {t('cvd.act.undo')}
            </button>
          )}
        </>
      ),
    }
  })

  const batchLabel = lastBatch ? t(`review.${lastBatch.action}`) : ''
  const chips: Array<{ key: string; label: string; count: number; active: boolean }> = [
    { key: '', label: t('cvd.filter.all'), count: stats.total, active: !pagination.state },
    ...STATES.map((state) => ({ key: state, label: t(`cvd.state.${state}`), count: stats[state], active: pagination.state === state })),
  ]

  return (
    <div className="cmp-stack" data-testid="cvd">
      <div className="cmp-bar">
        <div className="cmp-chips">
          {chips.map((chip) => (
            <button
              className={`cmp-chip cmp-chip-button ${chip.active ? 'cmp-chip-active' : ''}`}
              data-testid={`cvd-filter-${chip.key || 'all'}`}
              key={chip.key || 'all'}
              onClick={() => navigate({ state: chip.key, page: 1 })}
              type="button"
            >
              {chip.label}
              <span className="cmp-count">{chip.count}</span>
            </button>
          ))}
        </div>
        <form
          className="cvd-search"
          onSubmit={(event) => {
            event.preventDefault()
            navigate({ q: new FormData(event.currentTarget).get('q') as string, page: 1 })
          }}
        >
          <input data-testid="cvd-search" defaultValue={pagination.q} name="q" placeholder={t('cvd.filter.search')} />
          <button className="button sm" type="submit">
            {t('cvd.filter.submit')}
          </button>
        </form>
        <label className="cmp-toggle">
          <input
            checked={shownOnlyDiff}
            data-testid="cvd-only-diff"
            onChange={(event) => {
              setDiffOverride({ value: event.target.checked, from: pagination.onlyDiff })
              navigate({ diff: event.target.checked, page: 1 })
            }}
            type="checkbox"
          />
          {t('cvd.filter.onlyDiff')}
        </label>
        <Link className="cmp-back" href={`/bom/${bomFile.id}`}>
          {t('cvd.back')}
        </Link>
      </div>
      <p className="cmp-hint">{t('cvd.hint')}</p>
      {!data.hasRun || bomFile.parseStatus !== 'completed' ? (
        <div className="cmp-notice" data-testid="cvd-notice">
          {data.hasRun ? t('cvd.notice.parsing') : t('cvd.notice.noRun')}
        </div>
      ) : null}
      {canReview && (
        <div className="cvd-toolbar">
          <button className="button sm" data-testid="cvd-batch-accept" disabled={busy || checked.length === 0} onClick={() => askBatch('confirm_top')} type="button">
            {countText(locale, 'cvd.bulk.top', checked.length)}
          </button>
          <button className="button sm" data-testid="cvd-batch-keep" disabled={busy || checked.length === 0} onClick={() => askBatch('reject_all')} type="button">
            {countText(locale, 'cvd.bulk.keep', checked.length)}
          </button>
          <span className="cmp-toolbar-note">{t('cvd.bulk.note')}</span>
          <Link className="button sm" data-testid="cvd-open-review" href={`/review/${bomFile.id}`}>
            {t('cmp.openTargetReview')}
          </Link>
        </div>
      )}
      {error && (
        <p className="cmp-error" data-testid="cvd-error" role="alert">
          {error}
        </p>
      )}
      {lastBatch && (
        <div className="cmp-done" data-testid="cvd-undo-bar">
          <span>{countText(locale, 'rw.undoBar', lastBatch.changed, { action: batchLabel })}</span>
          {lastBatch.skipped > 0 && <span>{countText(locale, 'rw.undoSkipped', lastBatch.skipped)}</span>}
          <button className="button sm" data-testid="cvd-undo-batch" disabled={busy} onClick={() => void undoBatch()} type="button">
            {t('cvd.undoBatch')}
          </button>
        </div>
      )}
      {batchSkipped > 0 && <div className="cmp-done">{countText(locale, 'rw.sub.batchSkipped', batchSkipped)}</div>}
      {batchTied > 0 && <div className="cmp-done">{countText(locale, 'rw.tied.batchSkipped', batchTied)}</div>}
      <ResizableTable storageKey="bom.conversion-diff" testId="cvd-table">
        <DiffSplitTable
          actionsTitle={t('cvd.col.action')}
          columns={leftColumns}
          emptyText={t('cvd.empty')}
          leftTitle={t('cvd.left.title')}
          rightColumns={rightColumns}
          rightTitle={t('cvd.right.title')}
          rows={tableRows}
          testId="cvd-table"
        />
      </ResizableTable>
      <ListPager
        basePath={`/bom/${bomFile.id}/diff`}
        limit={pagination.limit}
        page={pagination.page}
        params={{ ...(pagination.q ? { q: pagination.q } : {}), ...(pagination.state ? { state: pagination.state } : {}), ...(pagination.onlyDiff ? {} : { diff: '0' }) }}
        totalDocs={pagination.totalDocs}
      />

      {/* 首选并列：对照候选挑一只 */}
      <Modal onClose={() => setPicker(null)} open={picker !== null} testId="cvd-pick-dialog">
        {picker && (
          <form
            className="rw-dialog-form"
            onSubmit={(event) => {
              event.preventDefault()
              confirmPicked()
            }}
          >
            <h3>{t('cvd.pick.title')}</h3>
            <p className="muted">{t('cvd.pick.note')}</p>
            <div className="cvd-pick-list">
              {picker.candidates.map((candidate) => (
                <label className={`cvd-pick ${picker.chosen === candidate.candidateId ? 'cvd-pick-active' : ''}`} key={candidate.candidateId}>
                  <input checked={picker.chosen === candidate.candidateId} name="cvd-pick" onChange={() => setPicker({ ...picker, chosen: candidate.candidateId })} type="radio" />
                  <span className="cvd-pick-main">
                    {candidate.materialCode} · {candidate.manufacturerPN}
                  </span>
                  <span className="cvd-pick-note">
                    {candidate.normalizedName} · {candidate.manufacturer} · {candidate.defaultPackage} · {t('cvd.pick.score')} {candidate.score}
                  </span>
                </label>
              ))}
            </div>
            <div className="rq-dialog-actions">
              <button className="button" onClick={() => setPicker(null)} type="button">
                {t('common.cancel')}
              </button>
              <button className="button primary" data-testid="cvd-pick-confirm" disabled={busy || !picker.chosen} type="submit">
                {t('cvd.act.accept')}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* 确认替代料之前写核验依据 */}
      <Modal onClose={() => setReasonFor(null)} open={reasonFor !== null} testId="cvd-reason-dialog">
        {reasonFor && (
          <form
            className="rw-dialog-form"
            onSubmit={(event) => {
              event.preventDefault()
              void submitReason()
            }}
          >
            <h3>{t('rw.sub.reasonTitle')}</h3>
            <p className="muted">{t('rw.sub.reasonMissing')}</p>
            <textarea data-testid="cvd-reason" onChange={(event) => setReasonText(event.target.value)} placeholder={t('rw.sub.reasonPlaceholder')} value={reasonText} />
            {reasonError && (
              <p className="cmp-error" role="alert">
                {reasonError}
              </p>
            )}
            <div className="rq-dialog-actions">
              <button className="button" onClick={() => setReasonFor(null)} type="button">
                {t('common.cancel')}
              </button>
              <button className="button primary" data-testid="cvd-reason-submit" disabled={busy} type="submit">
                {t('rw.sub.reasonSubmit')}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* 批量之前先确认 */}
      <Modal onClose={() => setPendingBatch(null)} open={pendingBatch !== null} testId="cvd-batch-dialog">
        {pendingBatch && (
          <form
            className="rw-dialog-form"
            onSubmit={(event) => {
              event.preventDefault()
              void runBatch()
            }}
          >
            <h3>{countText(locale, 'rw.batchTitle', pendingBatch.rowIds.length, { action: t(`review.${pendingBatch.action === 'confirm_top' ? 'confirm_candidate' : 'reject_all'}`) })}</h3>
            <p className="muted">{t('rw.batchNote')}</p>
            {pendingSubs > 0 && (
              <label className="rw-batch-reason">
                <span>{countText(locale, 'rw.sub.batchNote', pendingSubs)}</span>
                <textarea data-testid="cvd-batch-reason" onChange={(event) => setBatchComment(event.target.value)} placeholder={t('rw.sub.reasonPlaceholder')} value={batchComment} />
              </label>
            )}
            <div className="rq-dialog-actions">
              <button className="button" onClick={() => setPendingBatch(null)} type="button">
                {t('common.cancel')}
              </button>
              <button className="button primary" data-testid="cvd-batch-run" disabled={busy} type="submit">
                {busy ? t('common.busy') : t('rw.batchRun')}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}
