'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react'

import { DiffNav, DiffSplitTable, diffCellNodes, useDiffKeys, useDiffNav, type DiffColumn, type DiffRow, type DiffTone } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { ListPager } from '@/components/ListPager'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import type { ConversionCandidateView, ConversionDiffData, ConversionDiffRow, CompareSessionView } from '@/modules/bom/client'
import { formatDateTime } from '@/lib/utils/datetime'

import { CompareSessionBar, CompareSessionHistory } from '../../compare/CompareSessionParts'


// 转换对比（清单第 188 节）的页面：左边是客户文件里的原始行，右边是转换后的物料（公司物料库里匹配到的），
// 换了料的格子高亮。每一行由人定：「采用」= 确认候选（替代），「保留原厂」= 驳回全部候选、沿用客户原来的料号；
// 没有人工结论时右边显示建议采用的物料。写结论走复核模块现有的逐行与批量接口，写完让服务端重新出数。
// 第 189 节多了当前行：用「上一处 / 下一处」、键盘或点一行选中一行，窗口底下跟着一块面板列出这一行的候选，
// 数字键 1–9（或面板上的按钮）确认第几只，r / i / o 与复核台是同一套键；定完一行走到下一行还没定的。
// 第 191 节：采用与保留原厂走这份 BOM 的对比记录——结论还是复核入口写的，取舍记进记录（只追加），都定了可以定稿
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const STATES = ['pending', 'unmatched', 'substituted', 'kept', 'ignored', 'waiting'] as const
const MATERIAL_KEYS = ['materialCode', 'normalizedName', 'manufacturer', 'manufacturerPN', 'defaultPackage'] as const
// 候选面板里最多列几只（数字键 1–9 各对一只）
const PANEL_CANDIDATES = 9
const STATUS_CLASS: Record<(typeof STATES)[number], string> = {
  pending: 'warn',
  unmatched: 'danger',
  substituted: 'ok',
  kept: 'info',
  ignored: '',
  waiting: '',
}
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback)
// 有了人工结论、可以撤销的行
const isDecided = (row: ConversionDiffRow) => (row.state === 'substituted' || row.state === 'kept' || row.state === 'ignored') && row.decision !== null
// 还能定结论的行（逐行与批量都只对这两种状态）
const isOpen = (row: ConversionDiffRow) => row.state === 'pending' || row.state === 'unmatched'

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

export const ConversionDiffWorkbench = ({ data, initialSession }: { data: ConversionDiffData; initialSession: CompareSessionView | null }) => {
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
  // 对比记录（清单第 191 节）：以服务端给的为准；刚做完一处取舍、服务端还没重新出数的这一会儿用本地的那一份，
  // 服务端把新的记录送回来（initialSession 换了一个对象）就自然作废
  const [sessionOverride, setSessionOverride] = useState<{ source: CompareSessionView | null; value: CompareSessionView | null } | null>(null)
  const session = sessionOverride && sessionOverride.source === initialSession ? sessionOverride.value : initialSession
  const [finalizing, setFinalizing] = useState(false)
  // 「只看换了料的行」走地址栏，要等服务端重新出数才回来；这里先按点下去的样子显示，免得勾选框弹回去。
  // 记下这一下点的是哪个值、点的时候页面上的值是多少：服务端把新值送回来（与记下的旧值不一样）就自然作废，不用在 effect 里清
  const [diffOverride, setDiffOverride] = useState<{ value: boolean; from: boolean } | null>(null)
  const shownOnlyDiff = diffOverride && diffOverride.from === pagination.onlyDiff ? diffOverride.value : pagination.onlyDiff

  const refresh = useCallback(() => router.refresh(), [router])
  // 客户要求替代料重点复核时，确认一只替代料要先写依据（与复核台同一口径）
  const reviewRequired = data.substitutePolicy === 'require_approval'
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])
  // 当前行（「上一处 / 下一处」与键盘走到的那一行；没用过的时候没有）。窗口底下的候选面板列的就是它
  const nav = useDiffNav(rows.map((row) => row.id))
  const current = nav.index === null ? undefined : rows[nav.index]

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

  // 发一个 JSON 的 POST，失败时带着接口回的原因抛出
  const postJson = async (url: string, body: Record<string, unknown>) => {
    const response = await fetch(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
    const result = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok || result.success !== true) throw new Error((result.message as string) || t('rw.actionFailed'))
    return result
  }
  // 对比记录（清单第 191 节）：有进行中的就用它，没有就建一条——采用与保留原厂走它，结论由服务端经复核入口写
  const openSession = async (): Promise<CompareSessionView | null> => {
    if (session && session.status === 'open' && session.canDecide) return session
    const created = (await postJson('/api/bom/compare/sessions', { kind: 'conversion', bomFileId: bomFile.id })) as { session?: CompareSessionView }
    return created.session ?? null
  }

  // 逐行写结论；返回是否成功。失败时刷新一次：行的状态与客户此刻的偏好按服务端最新的来
  const decide = async (row: ConversionDiffRow, body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      if (body.action === 'confirm_candidate' || body.action === 'reject_all') {
        const record = await openSession()
        if (record) {
          const result = (await postJson(`/api/bom/compare/sessions/${record.id}/decisions`, {
            rowKey: row.id,
            choice: body.action === 'reject_all' ? 'keep' : 'accept',
            ...(body.candidateId ? { candidateId: body.candidateId } : {}),
            ...(body.comment ? { comment: body.comment } : {}),
          })) as { session?: CompareSessionView }
          if (result.session) setSessionOverride({ source: initialSession, value: result.session })
        } else {
          await postJson(`/api/bom-rows/${row.id}/review`, body)
        }
      } else {
        await postJson(`/api/bom-rows/${row.id}/review`, body)
        // 重新打开或忽略之后这一行在记录里不再算定了：补一条撤销（结论已经改了，只撤记录；撤不上不影响结论）
        const current = session?.decisions[row.id]
        if (current && current.choice !== 'revert') {
          await postJson(`/api/bom/compare/sessions/${session.id}/revert`, { decisionId: current.id }).catch(() => undefined)
        }
      }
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

  // 定完一行之后走到下一行还没定的（待定、未匹配，绕回来找）；本页都定了、或者没用键盘的时候就停在原地
  const decideAndStep = async (row: ConversionDiffRow, body: Record<string, unknown>) => {
    const ok = await decide(row, body)
    if (ok && nav.index !== null) {
      const start = rows.findIndex((item) => item.id === row.id)
      for (let offset = 1; offset <= rows.length; offset += 1) {
        const next = rows[(start + offset) % rows.length]
        if (isOpen(next)) {
          nav.setKey(next.id)
          break
        }
      }
    }
    return ok
  }

  const topOf = (row: ConversionDiffRow) => row.candidates.find((candidate) => candidate.isSelected) ?? row.candidates[0] ?? null
  // 确认一只候选：是替代料且客户要求重点复核时先写依据
  const confirmCandidate = (row: ConversionDiffRow, candidateId: string) => {
    const candidate = row.candidates.find((item) => item.candidateId === candidateId)
    if (!candidate) return
    if (reviewRequired && candidate.substituteSource) {
      setReasonText('')
      setReasonError('')
      setReasonFor({ row, candidateId })
      return
    }
    void decideAndStep(row, { action: 'confirm_candidate', candidateId })
  }
  // 采用：首选并列时先让人挑一只
  const accept = (row: ConversionDiffRow) => {
    if (row.topTied && row.candidates.length > 1) {
      const topScore = row.candidates[0].score
      const tied = row.candidates.filter((candidate) => candidate.score === topScore)
      setPicker({ row, candidates: tied, chosen: '' })
      return
    }
    const top = topOf(row)
    if (top) confirmCandidate(row, top.candidateId)
  }
  const keep = (row: ConversionDiffRow) => void decideAndStep(row, { action: 'reject_all' })
  const ignore = (row: ConversionDiffRow) => void decideAndStep(row, { action: 'ignore_row' })
  const undo = (row: ConversionDiffRow) => void decideAndStep(row, { action: 'reopen' })

  const confirmPicked = () => {
    if (!picker || !picker.chosen || busy) return
    const { row, chosen } = picker
    setPicker(null)
    confirmCandidate(row, chosen)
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
      // 有进行中的对比记录就把这一批补记进去（清单第 191 节）：结论是刚写的，这里只记；没有记录时不为批量建记录
      if (changed > 0 && result.batchId && session && session.status === 'open' && session.canDecide) {
        const recorded = (await postJson(`/api/bom/compare/sessions/${session.id}/decisions/batch`, {
          rowKeys: result.changed,
          choice: action === 'reject_all' ? 'keep' : 'accept',
          origin: 'batch',
          reviewBatchId: result.batchId,
        }).catch(() => null)) as { session?: CompareSessionView } | null
        if (recorded?.session) setSessionOverride({ source: initialSession, value: recorded.session })
      }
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
      // 这一批补记过的取舍跟着撤掉（只撤记录；结论刚才已经重新打开了）
      if (session && session.status === 'open') {
        const reverted = (await postJson(`/api/bom/compare/sessions/${session.id}/revert/batch`, { reviewBatchId: lastBatch.batchId }).catch(() => null)) as { session?: CompareSessionView } | null
        if (reverted?.session) setSessionOverride({ source: initialSession, value: reverted.session })
      }
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }

  // 定稿（清单第 191 节）：这份 BOM 没有待定的行才成；定稿之后这份记录不再改动
  const finalize = async () => {
    if (!session || finalizing) return
    if (!window.confirm(t('cs.finalizeConfirm'))) return
    setFinalizing(true)
    setError('')
    try {
      const result = (await postJson(`/api/bom/compare/sessions/${session.id}/finalize`, {})) as { session?: CompareSessionView }
      if (result.session) {
        // 定稿之后记录只读：编号写进地址栏再让服务端重新出数，刷新之后打开的还是这一条（不带编号的话页面找的是进行中的那一条）
        const search = new URLSearchParams(window.location.search)
        search.set('session', result.session.id)
        router.replace(`/bom/${bomFile.id}/diff?${search.toString()}`)
        return
      }
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setFinalizing(false)
    }
  }
  // 撤销记录里的某一处取舍（取舍记录里的 ↺）：结论没被动过的话服务端一起重新打开，页面以服务端重新出的数为准
  const revertRecorded = async (decisionId: string) => {
    if (!session || busy) return
    setBusy(true)
    setError('')
    try {
      const result = (await postJson(`/api/bom/compare/sessions/${session.id}/revert`, { decisionId })) as { session?: CompareSessionView }
      if (result.session) setSessionOverride({ source: initialSession, value: result.session })
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
      refresh()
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
    const decided = isDecided(row)
    const reviewHref = `/review/${bomFile.id}?row=${row.id}`
    // 左边的描述对右边的物料名称、左边的原厂料号对右边的：两段文字差得不远时，把变了的那几个词单独标出来。
    // 只给有转换结果的待定、已替代的行标（保留原厂、已忽略的行右边本来就不是对照关系）
    const marks = converted && (row.state === 'pending' || row.state === 'substituted') ? { name: diffCellNodes(row.description, converted.normalizedName), pn: diffCellNodes(row.manufacturerPN, converted.manufacturerPN) } : null
    return {
      key: row.id,
      select: canReview && isOpen(row) ? { checked: checked.includes(row.id), label: t('cvd.selectRow'), toggle: () => setChecked((previous) => (previous.includes(row.id) ? previous.filter((id) => id !== row.id) : [...previous, row.id])) } : null,
      left: {
        line: row.rowNo,
        cells: {
          refdes: row.refdes,
          customerPartNumber: row.customerPartNumber,
          manufacturerPN: marks?.pn.left ?? row.manufacturerPN,
          description: marks?.name.left ?? row.description,
          packageRaw: row.packageRaw,
          qty: row.qty === null ? '' : row.qty,
          layer: row.layer,
        },
      },
      right: {
        line: row.rowNo,
        cells: {
          materialCode: converted?.materialCode || dash,
          normalizedName: converted?.normalizedName ? (marks?.name.right ?? converted.normalizedName) : dash,
          manufacturer: converted?.manufacturer || dash,
          manufacturerPN: converted?.manufacturerPN ? (marks?.pn.right ?? converted.manufacturerPN) : dash,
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

  // 键盘（焦点在输入框里、有弹窗开着时不响应）：↑↓ 走到上一行 / 下一行，数字 1–9 确认当前行的第几只候选，
  // r 保留原厂、i 忽略、o 撤销（与复核台是同一套键），空格 勾选，Enter 打开它的复核页
  const canDecideCurrent = current !== undefined && canReview && !busy && isOpen(current)
  useDiffKeys((key, event) => {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (rows.length === 0) return
      event.preventDefault()
      nav.move(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (!current) return
    if (key === ' ') {
      if (!canReview || !isOpen(current)) return
      event.preventDefault()
      setChecked((previous) => (previous.includes(current.id) ? previous.filter((id) => id !== current.id) : [...previous, current.id]))
      return
    }
    if (busy) return
    if (/^[1-9]$/.test(key)) {
      if (!canDecideCurrent) return
      const candidate = current.candidates[Number(key) - 1]
      if (candidate) confirmCandidate(current, candidate.candidateId)
    } else if (key === 'r' && canDecideCurrent) void decideAndStep(current, { action: 'reject_all' })
    else if (key === 'i' && canDecideCurrent) void decideAndStep(current, { action: 'ignore_row' })
    else if (key === 'o' && canReview && isDecided(current)) void decideAndStep(current, { action: 'reopen' })
    else if (key === 'Enter') router.push(`/review/${bomFile.id}?row=${current.id}`)
  })
  // 当前行面板里列出的候选（最多九只，数字键各对一只）；面板上的「确认」在能定结论的时候才可用
  const panelCandidates = current ? current.candidates.slice(0, PANEL_CANDIDATES) : []
  const candidateLabels: Array<[keyof ConversionCandidateView, string]> = [
    ['materialCode', t('cvd.col.materialCode')],
    ['normalizedName', t('cvd.col.materialName')],
    ['manufacturer', t('cvd.col.manufacturer')],
    ['manufacturerPN', t('cmp.field.manufacturerPN')],
    ['defaultPackage', t('cmp.field.packageRaw')],
  ]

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
      {/* 对比记录（清单第 191 节）：进度、这份 BOM 此刻还待定的行数与定稿；做第一处取舍时自动建记录 */}
      {data.hasRun && (
        <CompareSessionBar
          busy={busy || finalizing}
          onFinalize={() => void finalize()}
          onRestart={() => setSessionOverride({ source: initialSession, value: null })}
          openRows={session ? session.openRows : null}
          restartHref={`/bom/${bomFile.id}/diff`}
          session={session}
        />
      )}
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
      {rows.length > 0 && (
        <div className="cmp-bar">
          <DiffNav count={rows.length} index={nav.index} next={t('diff.nav.next')} onMove={nav.move} position={t('diff.nav.position')} prev={t('diff.nav.prev')} start={t('diff.nav.start')} />
          <span className="cmp-hint">{t('diff.hint.conversionKeys')}</span>
        </div>
      )}
      <ResizableTable storageKey="bom.conversion-diff" testId="cvd-table">
        <DiffSplitTable
          actionsTitle={t('cvd.col.action')}
          columns={leftColumns}
          currentKey={nav.key}
          emptyText={t('cvd.empty')}
          leftTitle={t('cvd.left.title')}
          onRowClick={nav.setKey}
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
      {/* 取舍记录里一行的叫法：位号与原始 BOM 里的料号（不在这一页上的行只显示行标识） */}
      <CompareSessionHistory
        busy={busy}
        onRevert={(decisionId) => void revertRecorded(decisionId)}
        rowLabel={(key) => {
          const row = byId.get(key)
          return row ? [row.refdes, row.manufacturerPN].filter(Boolean).join(' · ') : ''
        }}
        session={session}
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

      {/* 当前行的候选面板：贴在窗口底下，当前行滚到哪里都看得见。确认某一只走和行内「采用」一样的两道关（并列先挑、替代料先写依据） */}
      {current && (
        <div className="cvd-current" data-testid="cvd-current">
          <div className="cvd-current-head">
            <span className="cvd-current-title">{t('cvd.current.title')}</span>
            <span>
              {t('cmp.field.refdes')} <code>{current.refdes}</code>
            </span>
            <span>
              {t('cmp.field.manufacturerPN')} <code>{current.manufacturerPN || '—'}</code>
            </span>
            <span className="cmp-toolbar-note">{current.description}</span>
            <span className={`status ${STATUS_CLASS[current.state]}`}>{t(`cvd.state.${current.state}`)}</span>
            <span className="cmp-toolbar-note">
              {current.candidateCount === 0 ? t('cvd.current.none') : countText(locale, 'cvd.current.count', current.candidateCount)}
            </span>
          </div>
          {panelCandidates.length > 0 && (
            <ol className="cvd-current-list">
              {panelCandidates.map((candidate, index) => {
                const chosen = current.converted !== null && candidate.id === current.converted.id
                return (
                  <li className={chosen || candidate.isSelected ? 'cvd-current-pick' : undefined} key={candidate.candidateId}>
                    <button className="button sm" data-testid={`cvd-candidate-${current.id}-${index + 1}`} disabled={!canDecideCurrent} onClick={() => confirmCandidate(current, candidate.candidateId)} title={t('rw.confirmKey').replace('{key}', String(index + 1))} type="button">
                      <kbd>{index + 1}</kbd>
                      {t('rw.confirm')}
                    </button>
                    {candidateLabels.map(([field, label]) => (
                      <span key={field} title={label}>
                        {field === 'materialCode' || field === 'manufacturerPN' ? <code>{candidate[field]}</code> : candidate[field]}
                      </span>
                    ))}
                    <span className="cmp-toolbar-note">
                      {t('cvd.pick.score')} {candidate.score}
                    </span>
                    {candidate.substituteSource && (
                      <span className="status warn" title={t('rw.sub.badgeHint')}>
                        {t('rw.sub.badge')}
                      </span>
                    )}
                    {chosen && <span className="status ok">{t('cvd.current.chosen')}</span>}
                    {candidate.isSelected && !chosen && <span className="status info">{t('rw.selectedCandidate')}</span>}
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  )
}
