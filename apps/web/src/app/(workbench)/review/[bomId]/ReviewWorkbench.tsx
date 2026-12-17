'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ApprovalActions } from '@/components/ApprovalActions'
import { ExportLanguageSelect } from '@/components/ExportLanguageSelect'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import type { ExportTemplateSummary } from '@/modules/bom/client'
import {
  UNMATCHED_REASON_META,
  confidenceText,
  evidenceText,
  isTiedCandidate,
  substituteSourceOf,
  unmatchedHintText,
  unmatchedReasonText,
  type ConfidenceLevel,
} from '@/modules/matching/client'
import type { BatchAction, CommentKind, ReviewWorkbenchData, RowCommentView, WorkbenchCandidate, WorkbenchRow } from '@/modules/review/client'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import { formatDateTime } from '@/lib/utils/datetime'
import { formatParameterValue } from '@/lib/utils/format'
import type { PaginationQuery } from '@/lib/utils/pagination'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

// 有了结论的行：可以「重新打开」。与服务里的 DECIDED_STATUSES 一致（浏览器端不从服务文件里带常量出来）
const DECIDED_STATUSES = ['confirmed', 'rejected', 'ignored']
const BATCH_ACTIONS: BatchAction[] = ['confirm_top', 'reject_all', 'mark_pending', 'ignore_row', 'reopen']
// 批量动作在界面上的名字（词典键）
const batchLabelKey: Record<BatchAction, string> = {
  confirm_top: 'rw.batch.confirmTop',
  reject_all: 'rw.batch.rejectAll',
  mark_pending: 'rw.batch.markPending',
  ignore_row: 'rw.batch.ignoreRow',
  reopen: 'rw.batch.reopen',
}

type MaterialOption = { id: string; materialCode: string; normalizedName: string; manufacturerPN: string }

// 刚执行完的一批：页面底部给「撤销」。「重新打开」那一批不能撤销（要恢复结论就重新做一次）
type LastBatch = { batchId: string; action: BatchAction; changed: number; skipped: number }
// 等用户确认的批量操作
type PendingBatch = { action: BatchAction; rowIds: string[] }

const isDecided = (status: string) => DECIDED_STATUSES.includes(status)

const confidenceTone: Record<ConfidenceLevel, string> = { high: 'ok', medium: 'warn', low: 'danger' }
const confidenceOrder = (row: WorkbenchRow) => {
  const level = row.candidates[0]?.confidence
  if (!level) return 0
  if (level === 'low') return 1
  if (level === 'medium') return 2
  return 3
}

const sourceMeta = (value: string) => {
  if (value === 'pn') return { key: 'source.pn', className: 'source-pn' }
  if (value === 'precise') return { key: 'source.precise', className: 'source-precise' }
  if (value === 'gear') return { key: 'source.gear', className: 'source-gear' }
  if (value === 'truth') return { key: 'source.truth', className: 'source-truth' }
  return { key: 'source.rule', className: 'source-rule' }
}

// 并列的候选在哪几个参数上不同：只列同分的那一组里取值不一样的字段，一只候选一行。选中行的首选并列时显示，照着挑
const SPEC_FIELDS = ['category', 'package', 'resistance', 'capacitance', 'tolerance', 'voltage', 'power', 'inductance', 'frequency', 'temperature'] as const

const specOf = (candidate: WorkbenchCandidate): Record<string, unknown> => {
  const spec = candidate.scoreBreakdown.spec
  return spec && typeof spec === 'object' && !Array.isArray(spec) ? (spec as Record<string, unknown>) : {}
}

const TiedSpecCompare = ({ candidates }: { candidates: WorkbenchCandidate[] }) => {
  const t = useT()
  const tied = candidates.filter((candidate) => isTiedCandidate(candidate))
  const specs = tied.map(specOf)
  // 都没有参数记录（料号命中的候选不带）：没有可比的字段，让人对照料号、描述与封装
  if (specs.every((spec) => Object.keys(spec).length === 0)) {
    return (
      <p className="muted" style={{ margin: '4px 0 0' }}>
        {t('rw.tied.diffNone')}
      </p>
    )
  }
  const fields = SPEC_FIELDS.filter((field) => new Set(specs.map((spec) => String(spec[field] ?? '').trim())).size > 1)
  if (fields.length === 0) return null
  return (
    <ResizableTable storageKey="review.tied-specs">
      <table className="rw-tied-specs" data-testid="rw-tied-specs">
        <thead>
          <tr>
            <th>{t('rw.tied.diffTitle')}</th>
            {fields.map((field) => (
              <th key={field}>{t(`param.${field}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tied.map((candidate, index) => (
            <tr key={candidate.id}>
              <td style={{ whiteSpace: 'nowrap' }}>
                <span className="num">#{candidate.rank}</span> <span className="mono">{candidate.material?.materialCode || '—'}</span>
              </td>
              {fields.map((field) => {
                const value = String(specs[index]?.[field] ?? '').trim()
                return (
                  <td className="mono" key={field} title={value || undefined}>
                    {value ? formatParameterValue(value) : '—'}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </ResizableTable>
  )
}

// 焦点在输入框、文本域、下拉框里时不响应快捷键（那是打字的地方）
const isTypingTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  if (!element) return false
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable
}

const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback)

// 复核台（平台蓝图 9.4、阶段 3-3）：左边是行列表（只列待处理的，可切到全部），右边是选中行的字段与候选。
// 全键盘：↑/↓ 选行，1–9 确认第 n 个候选，B 手工绑定，R 驳回，P 待处理，I 忽略，O 重新打开，空格 勾选，? 快捷键说明，Esc 关闭。
// 处理完一行自动跳到下一行。勾选多行后可以统一做一个结论，执行前确认，执行后可以撤销
export const ReviewWorkbench = ({
  data,
  params,
  focusRowId,
  exportTemplates = [],
}: {
  data: ReviewWorkbenchData
  params: PaginationQuery
  focusRowId?: string
  exportTemplates?: ExportTemplateSummary[]
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  const { rows: rawRows, bomFile, stats, pagination } = data
  // 客户的替代料策略是「替代料需重点复核」：确认替代料之前要写核验依据（服务端同样拦）
  const reviewRequired = data.substitutePolicy === 'require_approval'
  const [sortByConfidence, setSortByConfidence] = useState(false)
  const rows = useMemo(
    () => (sortByConfidence ? [...rawRows].sort((a, b) => confidenceOrder(a) - confidenceOrder(b) || a.rowNo - b.rowNo) : rawRows),
    [rawRows, sortByConfidence],
  )
  const [pendingNavigation, startTransition] = useTransition()

  // 当前选中的行：从通知进来时带着 ?row=（focusRowId）就选中那一行；上次选的还在这一页里就沿用，否则是第一行
  const [selectedId, setSelectedId] = useState(() => (focusRowId && rows.some((row) => row.id === focusRowId) ? focusRowId : ''))
  const currentIndex = Math.max(0, rows.findIndex((row) => row.id === selectedId))
  const current: WorkbenchRow | null = rows[currentIndex] ?? null
  // 勾选过的行 ID；显示与提交只算仍在这一页里的（处理完的行会从「待处理」列表里消失），翻页时清空
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const checked = useMemo(() => checkedIds.filter((id) => rows.some((row) => row.id === id)), [checkedIds, rows])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pendingBatch, setPendingBatch] = useState<PendingBatch | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [lastBatch, setLastBatch] = useState<LastBatch | null>(null)
  // 手工绑定：物料搜索建议（输入防抖 300ms；选中建议后按 materialId 绑定）
  const [binding, setBinding] = useState<{ value: string; materialId?: string } | null>(null)
  const [bindResults, setBindResults] = useState<MaterialOption[]>([])
  const [bindSearching, setBindSearching] = useState(false)
  const bindInputRef = useRef<HTMLInputElement>(null)
  const batchDialogRef = useRef<HTMLDialogElement>(null)
  const helpDialogRef = useRef<HTMLDialogElement>(null)
  // 确认替代料之前写核验依据的对话框（客户要求替代料重点复核时）
  const reasonDialogRef = useRef<HTMLDialogElement>(null)
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)
  const [pendingReason, setPendingReason] = useState<{ row: WorkbenchRow; candidate: WorkbenchCandidate } | null>(null)
  const [reasonText, setReasonText] = useState('')
  const [reasonError, setReasonError] = useState('')
  // 批量确认首选时的核验依据：选中的行里有替代料、客户要求重点复核时才用得上（不写则这些行不被确认）
  const [batchComment, setBatchComment] = useState('')
  // 一键确认全部首选之后留给人工的替代料行数
  const [bulkSkipped, setBulkSkipped] = useState(0)
  // 一键确认或批量确认之后留给人工挑的并列行数（同分的候选规格不同，没有被自动确认）
  const [bulkTied, setBulkTied] = useState(0)
  // 行评论（阶段 3-4）：整份 BOM 的评论随页面一次取来，按行放在客户端状态里；添加与标已解决之后就地更新
  const [commentsByRow, setCommentsByRow] = useState<Record<string, RowCommentView[]>>(() =>
    Object.fromEntries(rows.map((row) => [row.id, row.comments])),
  )
  const currentComments = current ? commentsByRow[current.id] || [] : []
  const [commentBody, setCommentBody] = useState('')
  // 能写内部备注的人默认写内部备注，其余人只有提问一种
  const [commentKind, setCommentKind] = useState<CommentKind>(data.canNoteInternal ? 'internal' : 'question')
  const [commentMentions, setCommentMentions] = useState<string[]>([])
  const [commentReplyTo, setCommentReplyTo] = useState<RowCommentView | null>(null)
  const [commentBusy, setCommentBusy] = useState(false)
  const [commentError, setCommentError] = useState('')
  const commentInputRef = useRef<HTMLTextAreaElement>(null)
  const upsertComment = useCallback((comment: RowCommentView) => {
    setCommentsByRow((previous) => {
      const list = previous[comment.rowId] || []
      const exists = list.some((item) => item.id === comment.id)
      return { ...previous, [comment.rowId]: exists ? list.map((item) => (item.id === comment.id ? comment : item)) : [...list, comment] }
    })
  }, [])
  const addComment = useCallback(async () => {
    if (!current || !commentBody.trim() || commentBusy) return
    setCommentBusy(true)
    setCommentError('')
    try {
      const response = await fetch(`/api/bom-rows/${current.id}/comments`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ body: commentBody, kind: commentKind, replyToId: commentReplyTo?.id, mentionedUserIds: commentMentions }),
      })
      const payload = (await response.json().catch(() => ({}))) as { comment?: RowCommentView; error?: string; message?: string }
      if (!response.ok) throw new Error(payload.message || payload.error || `HTTP ${response.status}`)
      if (payload.comment) upsertComment(payload.comment)
      setCommentBody('')
      setCommentMentions([])
      setCommentReplyTo(null)
    } catch (error) {
      setCommentError(messageOf(error, t('rw.actionFailed')))
    } finally {
      setCommentBusy(false)
    }
  }, [current, commentBody, commentBusy, commentKind, commentReplyTo, commentMentions, upsertComment, t])
  const resolveComment = useCallback(
    async (comment: RowCommentView) => {
      if (commentBusy) return
      setCommentBusy(true)
      setCommentError('')
      try {
        const response = await fetch(`/api/bom-row-comments/${comment.id}/resolve`, { method: 'POST' })
        const payload = (await response.json().catch(() => ({}))) as { comment?: RowCommentView; message?: string }
        if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`)
        if (payload.comment) upsertComment(payload.comment)
      } catch (error) {
        setCommentError(messageOf(error, t('rw.actionFailed')))
      } finally {
        setCommentBusy(false)
      }
    },
    [commentBusy, upsertComment, t],
  )
  // 快捷键 C：焦点落到评论输入框
  const focusCommentInput = useCallback(() => commentInputRef.current?.focus(), [])

  // 翻页、筛选走 React transition
  useEffect(() => {
    if (pendingBatch) batchDialogRef.current?.showModal()
    else batchDialogRef.current?.close()
  }, [pendingBatch])
  useEffect(() => {
    if (helpOpen) helpDialogRef.current?.showModal()
    else helpDialogRef.current?.close()
  }, [helpOpen])
  useEffect(() => {
    if (pendingReason) reasonDialogRef.current?.showModal()
    else reasonDialogRef.current?.close()
  }, [pendingReason])
  // 写依据的对话框一打开，焦点落到输入框上（直接打字）
  useEffect(() => {
    if (pendingReason) reasonInputRef.current?.focus()
  }, [pendingReason])
  // 绑定面板一打开，焦点落到搜索框上（快捷键 B 之后直接打字）
  const bindingOpen = binding !== null
  useEffect(() => {
    if (bindingOpen) bindInputRef.current?.focus()
  }, [bindingOpen])
  useEffect(() => {
    if (!binding || binding.materialId) return
    const keyword = binding.value.trim()
    if (!keyword) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/materials/search?q=${encodeURIComponent(keyword)}`)
        const result = (await response.json().catch(() => ({}))) as { success?: boolean; docs?: MaterialOption[] }
        if (active) setBindResults(result.success ? result.docs || [] : [])
      } catch {
        if (active) setBindResults([])
      } finally {
        if (active) setBindSearching(false)
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      active = false
    }
  }, [binding])

  const navigate = useCallback(
    (next: { view?: string; q?: string; page?: number }) => {
      const search = new URLSearchParams()
      const view = next.view ?? pagination.view
      const query = (next.q ?? pagination.q).trim()
      const page = next.page ?? 1
      if (view !== 'open') search.set('view', view)
      if (query) search.set('q', query)
      if (page > 1) search.set('page', String(page))
    const suffix = search.toString()
    // 翻页或切换视图后勾选不跨页保留；上一轮批量留下的「还剩几行」提示也收起（行数已经不对了）
    setCheckedIds([])
    setBulkSkipped(0)
    setBulkTied(0)
      startTransition(() => {
        router.push(`/review/${bomFile.id}${suffix ? `?${suffix}` : ''}`)
      })
    },
    [router, bomFile.id, pagination.view, pagination.q],
  )
  const [keyword, setKeyword] = useState(pagination.q)
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = keyword.trim()
      if (next !== pagination.q) navigate({ q: next })
    }, 350)
    return () => clearTimeout(timer)
  }, [keyword, pagination.q, navigate])

  // 写结论之后让服务端重新出数（列表、进度与右侧的详情都跟着变）
  const refresh = useCallback(() => router.refresh(), [router])
  const moveTo = useCallback(
    (index: number) => {
      const next = rows[Math.min(rows.length - 1, Math.max(0, index))]
      if (!next) return
      setSelectedId(next.id)
      document.getElementById(`rw-row-${next.id}`)?.scrollIntoView({ block: 'nearest' })
    },
    [rows],
  )
  const toggleChecked = useCallback((rowId: string) => {
    setCheckedIds((previous) => (previous.includes(rowId) ? previous.filter((id) => id !== rowId) : [...previous, rowId]))
  }, [])

  // 单行结论：提交成功之后才把选中挪到下一行（处理完自动跳到下一行）。失败时留在这一行上——
  // 先跳再提交的话，绑定输了错的编码报错之后选中已经在下一行，用户以为在重试、其实改的是别的行；
  // 绑定面板也留着，改一改再按回车。返回是否成功：写依据的对话框据此决定关不关
  const decide = useCallback(
    async (row: WorkbenchRow, body: Record<string, unknown>) => {
      setBusy(true)
      setError('')
      try {
        const response = await fetch(`/api/bom-rows/${row.id}/review`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
        const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
        if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
        setBinding(null)
        setCheckedIds((previous) => previous.filter((id) => id !== row.id))
        if (row.id === current?.id) moveTo(currentIndex + 1)
        refresh()
        return true
      } catch (error_) {
        setError(messageOf(error_, t('rw.actionFailed')))
        // 失败之后刷新一次：行的状态与客户此刻的偏好按服务端最新的来。例如页面打开之后客户才改成「替代料需重点复核」，
        // 这一次确认被接口拒绝；刷新之后再点确认，就先弹写依据的对话框
        refresh()
        return false
      } finally {
        setBusy(false)
      }
    },
    [current, currentIndex, moveTo, t, refresh],
  )

  // 确认一个候选：客户要求替代料重点复核、而它是替代料时，先写核验依据；其余直接确认
  const confirmCandidate = useCallback(
    (row: WorkbenchRow, candidate: WorkbenchCandidate) => {
      if (reviewRequired && substituteSourceOf(candidate)) {
        setReasonText('')
        setReasonError('')
        setPendingReason({ row, candidate })
        return
      }
      void decide(row, { action: 'confirm_candidate', candidateId: candidate.id })
    },
    [decide, reviewRequired],
  )
  // 写依据的对话框里点「确认替代料」：空白不算依据；提交成功才关对话框
  const submitReason = async () => {
    if (!pendingReason || busy) return
    const comment = reasonText.trim()
    if (!comment) {
      setReasonError(t('rw.sub.reasonMissing'))
      return
    }
    const ok = await decide(pendingReason.row, { action: 'confirm_candidate', candidateId: pendingReason.candidate.id, comment })
    if (ok) setPendingReason(null)
  }

  // 一批行统一做一个结论：先弹确认框
  const askBatch = (action: BatchAction, rowIds: string[]) => {
    if (rowIds.length === 0) return
    setError('')
    setBatchComment('')
    setPendingBatch({ action, rowIds })
  }
  // 这一批「确认首选」里有几行的首选是替代料：客户要求重点复核时，对话框里要说明并让写依据
  const pendingSubstitutes =
    pendingBatch?.action === 'confirm_top' && reviewRequired
      ? pendingBatch.rowIds.filter((id) => rows.find((row) => row.id === id)?.substituteSource).length
      : 0
  // 这一批「确认首选」里有几行的首选并列：这些行不会被确认，确认框里要说明
  const pendingTied =
    pendingBatch?.action === 'confirm_top' ? pendingBatch.rowIds.filter((id) => rows.find((row) => row.id === id)?.topTied).length : 0
  const runBatch = async () => {
    if (!pendingBatch) return
    const { action, rowIds } = pendingBatch
    setPendingBatch(null)
    setBusy(true)
    setError('')
    try {
      // 确认首选时带上核验依据：客户要求替代料重点复核的话，首选是替代料的行只有写了依据才会被确认
      const comment = action === 'confirm_top' ? batchComment.trim() : ''
      setBatchComment('')
      const response = await fetch(`/api/bom/${bomFile.id}/review-batch`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ rowIds, action, ...(comment ? { comment } : {}) }) })
      const result = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        batchId?: string
        changed?: string[]
        skipped?: string[]
        needsReason?: string[]
        needsChoice?: string[]
      }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      const changed = result.changed?.length ?? 0
      setCheckedIds([])
      setLastBatch(changed > 0 && action !== 'reopen' && result.batchId ? { batchId: result.batchId, action, changed, skipped: result.skipped?.length ?? 0 } : null)
      setBulkSkipped(result.needsReason?.length ?? 0)
      setBulkTied(result.needsChoice?.length ?? 0)
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }
  // 一键确认全部首选：客户要求替代料重点复核时，首选是替代料的行不会被确认，接口回留给人工的行数；
  // 首选并列的行（同分的候选规格不同）同样不确认，接口回要人来挑的行数
  const bulkConfirmAll = async () => {
    if (!window.confirm(countText(locale, 'bom.confirmBulkTop1', stats.matchedOpen))) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFile.id}/review-bulk`, { method: 'POST' })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; needsReason?: number; needsChoice?: number }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      setBulkSkipped(result.needsReason ?? 0)
      setBulkTied(result.needsChoice ?? 0)
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }
  const undo = async () => {
    if (!lastBatch) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFile.id}/review-batch`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ undo: lastBatch.batchId }) })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; changed?: string[] }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      setLastBatch(null)
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }

  const [exportTemplateId, setExportTemplateId] = useState('')
  // 导出语言：空串表示跟随界面
  const [exportLocale, setExportLocale] = useState('')

  // 整单动作（确认全部首选、导出）：提交后刷新
  const submitAction = async (url: string, confirmMessage?: string, body?: Record<string, unknown>) => {
    if (confirmMessage && !window.confirm(confirmMessage)) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url, body ? { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) } : { method: 'POST' })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('rw.actionFailed'))
      refresh()
    } catch (error_) {
      setError(messageOf(error_, t('rw.actionFailed')))
    } finally {
      setBusy(false)
    }
  }

  const openBinding = useCallback(() => {
    if (!current) return
    setBinding({ value: '' })
    setBindResults([])
    setBindSearching(false)
  }, [current])
  // 回车提交：有建议就绑定第一条，没有就按输入的物料编码
  const submitBinding = (useTopSuggestion = false) => {
    if (!current || !binding?.value.trim() || busy) return
    const top = useTopSuggestion ? bindResults[0] : undefined
    const body = top
      ? { action: 'manual_bind', materialId: top.id }
      : { action: 'manual_bind', ...(binding.materialId ? { materialId: binding.materialId } : { materialCode: binding.value.trim() }) }
    void decide(current, body)
  }

  const canDecide = Boolean(current) && data.canReview && bomFile.parseStatus === 'completed'

  // 键盘：焦点不在输入框里、没有对话框打开时才响应
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (isTypingTarget(event.target)) return
      if (batchDialogRef.current?.open || helpDialogRef.current?.open || reasonDialogRef.current?.open) return
      const key = event.key
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault()
        moveTo(key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1)
        return
      }
      if (key === '?') {
        setHelpOpen(true)
        return
      }
      if (key === 'Escape') {
        setBinding(null)
        return
      }
      if (!current || busy) return
      if (key === ' ') {
        event.preventDefault()
        toggleChecked(current.id)
        return
      }
      // C：写评论（焦点落到输入框；之后按键都由输入框自己处理）
      if (key.toLowerCase() === 'c' && data.canReview && bomFile.parseStatus === 'completed') {
        event.preventDefault()
        focusCommentInput()
        return
      }
      if (!canDecide) return
      if (/^[1-9]$/.test(key)) {
        const candidate = current.candidates[Number(key) - 1]
        if (candidate) confirmCandidate(current, candidate)
        return
      }
      const lower = key.toLowerCase()
      if (lower === 'b') {
        event.preventDefault()
        openBinding()
        return
      }
      const single: Record<string, string> = { r: 'reject_all', p: 'mark_pending', i: 'ignore_row', o: 'reopen' }
      const action = single[lower]
      if (action && (action !== 'reopen' || isDecided(current.currentStatus))) void decide(current, { action })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [currentIndex, current, busy, canDecide, moveTo, toggleChecked, openBinding, confirmCandidate, decide, data.canReview, bomFile.parseStatus, focusCommentInput])

  const topCandidate = current?.candidates[0]
  const decided = current ? isDecided(current.currentStatus) : false
  const latest = current?.history[0]
  const allChecked = rows.length > 0 && rows.every((row) => checked.includes(row.id))
  const done = stats.totalRows - stats.openRows
  const pager = (
    <ListPager basePath={`/review/${bomFile.id}`} limit={pagination.limit} page={pagination.page} params={params} totalDocs={pagination.totalDocs} />
  )

  const fieldsOf = (record: Record<string, unknown>) =>
    Object.entries(record)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .slice(0, 16)

  return (
    <div className="rw">
      {/* ── 信息条：这份 BOM 的进度与整单动作 ── */}
      <div className="rw-head">
        <div className="rw-head-main">
          <Link href="/review">← {t('nav.reviewQueue')}</Link>
          <strong>{bomFile.versionLabel}</strong>
          <span className="muted">{bomFile.customerName}</span>
          {data.review.priority !== 'normal' && <span className={`status ${data.review.priority === 'urgent' ? 'danger' : 'warn'}`}>{t(`status.${data.review.priority}`)}</span>}
          {data.review.overdue ? <span className="status danger">{t('rq.due.overdue')}</span> : data.review.dueAt ? <span className="muted">{t('rq.col.due')} {formatDateTime(data.review.dueAt, locale)}</span> : null}
          {data.review.assigneeName && <span className="muted">{t('rq.col.assignee')} {data.review.assigneeName}</span>}
        </div>
        <div className="rw-progress" title={t('rw.progressHint').replace('{done}', String(done)).replace('{total}', String(stats.totalRows)).replace('{needs}', String(stats.needsReviewOpen))}>
          <span>
            {t('rw.progress').replace('{done}', String(done)).replace('{total}', String(stats.totalRows))}
          </span>
          <div className="rq-progress-bar">
            <span style={{ width: `${stats.totalRows > 0 ? Math.round((done / stats.totalRows) * 100) : 0}%` }} />
          </div>
        </div>
        <div className="rw-head-actions">
          {data.canReview && stats.matchedOpen > 0 && bomFile.parseStatus === 'completed' && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void bulkConfirmAll()}
              title={t('bom.bulkHint')}
              type="button"
            >
              {t('bom.bulkConfirmTop1')}（{stats.matchedOpen}）
            </button>
          )}
          {/* 四眼审批（阶段 3-5）：客户要求审批而审批没通过时，导出与下载都被挡住，按钮说明原因 */}
          {data.canExport && data.latestRunId && exportTemplates.length > 0 && (
            <select
              aria-label={t('et.selectTemplate')}
              className="et-inline-select"
              data-testid="export-template-select"
              disabled={busy || data.approval.exportBlocked}
              onChange={(event) => setExportTemplateId(event.target.value)}
              value={exportTemplateId}
            >
              <option value="">{t('et.optionAuto')}</option>
              <option value="legacy">{t('et.optionLegacy')}</option>
              {exportTemplates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                  {tpl.isDefault ? ` (${t('et.defaultBadge')})` : ''}
                </option>
              ))}
            </select>
          )}
          {/* 导出语言：默认跟随界面；要发给别的语言的客户时可以指定另一种 */}
          {data.canExport && data.latestRunId && (
            <ExportLanguageSelect disabled={busy || data.approval.exportBlocked} onChange={setExportLocale} testId="export-language-select" value={exportLocale} />
          )}
          {data.canExport && data.latestRunId && (
            <button
              className="button"
              disabled={busy || data.approval.exportBlocked}
              onClick={() =>
                submitAction(
                  `/api/bom/${bomFile.id}/export`,
                  stats.openRows > 0 ? countText(locale, 'bom.confirmDraftExport', stats.openRows) : undefined,
                  exportTemplateId || exportLocale
                    ? { ...(exportTemplateId ? { templateId: exportTemplateId } : {}), ...(exportLocale ? { locale: exportLocale } : {}) }
                    : undefined,
                )
              }
              title={data.approval.exportBlocked ? data.approval.exportBlockedReason : undefined}
              type="button"
            >
              ↓ {t('bom.export')}
            </button>
          )}
          {data.exportFile && !data.approval.exportBlocked && (
            <a className="button" download href={`/api/stored-files/${data.exportFile.id}/download`} title={data.exportFile.filename}>
              ↓ {t('bom.download')}
              {data.exportFile.openRowsAtExport > 0 && <span className="status warn">{t('rw.draft')}</span>}
            </a>
          )}
          <Link className="button" href={`/bom/${bomFile.id}`}>
            {t('rw.openDetail')} →
          </Link>
        </div>
      </div>

      {/* 四眼审批（阶段 3-5）：状态、经过与申请 / 通过 / 驳回；客户不要求审批时什么都不显示 */}
      <ApprovalActions approval={data.approval} bomFileId={bomFile.id} />

      {error && (
        <p className="notif-error notif-error-bar" role="alert">
          {error}
        </p>
      )}

      {/* 一键确认或批量确认之后：客户要求替代料重点复核、又没写依据的替代料行留给了人工，说清楚还剩几行 */}
      {bulkSkipped > 0 && (
        <p className="rw-notice" data-testid="rw-bulk-skipped" role="status">
          <span>{countText(locale, 'rw.sub.batchSkipped', bulkSkipped)}</span>
          <button className="rw-linkbtn" onClick={() => setBulkSkipped(0)} type="button">
            {t('rw.close')}
          </button>
        </p>
      )}
      {/* 一键确认或批量确认之后：首选并列的行留给了人工挑（同分的候选规格不同），说清楚还剩几行，给出「并列」视图的入口 */}
      {bulkTied > 0 && (
        <p className="rw-notice" data-testid="rw-tied-skipped" role="status">
          <span className="rw-notice-text">
            <span>{countText(locale, 'rw.tied.batchSkipped', bulkTied)}</span>
            <Link className="rw-linkbtn" data-testid="rw-tied-show" href={`/review/${bomFile.id}?view=tied`}>
              {t('rw.tied.show')}
            </Link>
          </span>
          <button className="rw-linkbtn" onClick={() => setBulkTied(0)} type="button">
            {t('rw.close')}
          </button>
        </p>
      )}

      <div className="rw-body" style={{ opacity: pendingNavigation ? 0.6 : 1, transition: 'opacity 0.15s' }}>
        {/* ── 左：行列表 ── */}
        <section className="rw-list">
          <div className="rw-list-tools">
            <div className="notif-filter">
              <Link className={`notif-filter-link${pagination.view === 'open' ? ' active' : ''}`} href={`/review/${bomFile.id}${pagination.q ? `?q=${encodeURIComponent(pagination.q)}` : ''}`}>
                {t('rw.view.open')}
                <span className="muted"> {stats.openRows}</span>
              </Link>
              <Link className={`notif-filter-link${pagination.view === 'all' ? ' active' : ''}`} href={`/review/${bomFile.id}?view=all${pagination.q ? `&q=${encodeURIComponent(pagination.q)}` : ''}`}>
                {t('rw.view.all')}
                <span className="muted"> {stats.totalRows}</span>
              </Link>
              {/* 首选是替代料的待处理行（客户偏好「替代料策略」）：有待处理的替代料行、或正停在这个视图里时才给入口 */}
              {(stats.substituteOpen > 0 || pagination.view === 'substitutes') && (
                <Link
                  className={`notif-filter-link${pagination.view === 'substitutes' ? ' active' : ''}`}
                  data-testid="rw-view-substitutes"
                  href={`/review/${bomFile.id}?view=substitutes${pagination.q ? `&q=${encodeURIComponent(pagination.q)}` : ''}`}
                >
                  {t('rw.view.substitutes')}
                  <span className="muted"> {stats.substituteOpen}</span>
                </Link>
              )}
              {/* 首选并列的待处理行（同分的候选规格不同，要人对照候选挑）：有并列行、或正停在这个视图里时才给入口 */}
              {(stats.tiedOpen > 0 || pagination.view === 'tied') && (
                <Link
                  className={`notif-filter-link${pagination.view === 'tied' ? ' active' : ''}`}
                  data-testid="rw-view-tied"
                  href={`/review/${bomFile.id}?view=tied${pagination.q ? `&q=${encodeURIComponent(pagination.q)}` : ''}`}
                >
                  {t('rw.view.tied')}
                  <span className="muted"> {stats.tiedOpen}</span>
                </Link>
              )}
              <button
                aria-pressed={sortByConfidence}
                className={`notif-filter-link${sortByConfidence ? ' active' : ''}`}
                data-testid="rw-sort-confidence"
                onClick={() => setSortByConfidence((v) => !v)}
                type="button"
              >
                {t('rw.sortByConfidence')}
              </button>
            </div>
            <input
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={t('rw.searchPlaceholder')}
              style={{ minWidth: 0, width: '100%' }}
              value={keyword}
            />
          </div>

          {checked.length > 0 && data.canReview && bomFile.parseStatus === 'completed' && (
            <div className="rw-batchbar">
              <span>{countText(locale, 'rw.selected', checked.length)}</span>
              {BATCH_ACTIONS.map((action) => (
                <button className="button sm" disabled={busy} key={action} onClick={() => askBatch(action, checked)} type="button">
                  {t(batchLabelKey[action])}
                </button>
              ))}
              <button className="button sm" disabled={busy} onClick={() => setCheckedIds([])} type="button">
                {t('common.cancel')}
              </button>
            </div>
          )}

          <ResizableTable className="rw-table-wrap" storageKey="review.rows">
            <table className="rw-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      aria-label={t('rw.selectAll')}
                      checked={allChecked}
                      onChange={() => setCheckedIds(allChecked ? [] : rows.map((row) => row.id))}
                      type="checkbox"
                    />
                  </th>
                  <th>{t('field.rowNo')}</th>
                  <th>{t('field.refdes')}</th>
                  <th>{t('field.description')}</th>
                  <th>{t('field.status')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const latestReview = row.history[0]
                  const active = row.id === current?.id
                  return (
                    <tr
                      className={`${active ? 'is-active' : ''}${isDecided(row.currentStatus) ? ' is-decided' : ''}`}
                      id={`rw-row-${row.id}`}
                      key={row.id}
                      onClick={() => setSelectedId(row.id)}
                    >
                      <td onClick={(event) => event.stopPropagation()}>
                        <input
                          aria-label={t('rw.checkRow').replace('{n}', String(row.rowNo))}
                          checked={checked.includes(row.id)}
                          onChange={() => toggleChecked(row.id)}
                          type="checkbox"
                        />
                      </td>
                      <td className="num">{row.rowNo}</td>
                      <td>
                        <span className="mono">{row.refdes || '—'}</span>
                        {row.customerPartNumber && (
                          <span className="muted rw-subline mono" title={t('bom.col.customerCode')}>
                            {row.customerPartNumber}
                          </span>
                        )}
                      </td>
                      <td title={row.description}>{row.description || '—'}</td>
                      <td>
                        <span className="rw-status-chips">
                          <StatusBadge value={row.currentStatus} />
                          {row.candidates[0]?.confidence && (
                            <span
                              className={`status ${confidenceTone[row.candidates[0].confidence]}`}
                              style={{ marginLeft: 4 }}
                              title={(row.candidates[0].evidence || []).map((item) => evidenceText(item, locale)).join(' · ')}
                            >
                              {confidenceText(row.candidates[0].confidence, locale)}
                            </span>
                          )}
                        </span>
                        {row.substituteSource && (
                          <span
                            className={`status rw-substitute-badge ${reviewRequired ? 'warn' : 'info'}`}
                            data-testid="rw-substitute-badge"
                            title={t('rw.sub.badgeHint').replace('{source}', t(`rw.sub.source.${row.substituteSource}`))}
                          >
                            {t('rw.sub.badge')}
                          </span>
                        )}
                        {row.topTied && (
                          <span className="status warn rw-tied-badge" data-testid="rw-tied-badge" title={t('rw.tied.badgeHint')}>
                            {t('rw.tied.badge')}
                          </span>
                        )}
                        <span className="rw-subline">
                          {latestReview ? (
                            <>
                              {t(`review.${latestReview.action}`)}
                              {latestReview.selectedMaterial && <span className="mono"> {latestReview.selectedMaterial.materialCode}</span>}
                            </>
                          ) : row.candidates.length > 0 ? (
                            countText(locale, 'rw.topCandidate', row.candidates.length)
                          ) : row.unmatchedReason && UNMATCHED_REASON_META[row.unmatchedReason] ? (
                            unmatchedReasonText(row.unmatchedReason, locale)
                          ) : (
                            '—'
                          )}
                          {(commentsByRow[row.id] || []).length > 0 && (
                            <span className="rw-comment-count" data-testid={`comment-count-${row.id}`}>
                              {countText(locale, 'rw.comments.count', commentsByRow[row.id].length)}
                              {commentsByRow[row.id].some((item) => item.kind === 'question' && !item.resolvedAt) &&
                                ` · ${t('rw.comments.open').replace('{n}', String(commentsByRow[row.id].filter((item) => item.kind === 'question' && !item.resolvedAt).length))}`}
                            </span>
                          )}
                        </span>
                      </td>
                    </tr>
                  )
                })}
                {rows.length === 0 && (
                  <tr className="rw-empty-row">
                    <td className="muted" colSpan={5} style={{ padding: 24, textAlign: 'center' }}>
                      {pagination.view === 'substitutes' ? t('rw.sub.none') : pagination.view === 'tied' ? t('rw.tied.none') : pagination.view === 'open' && !pagination.q ? t('rw.allDone') : t('rw.noRows')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
          {pager}
        </section>

        {/* ── 右：选中行 ── */}
        <section className="rw-detail">
          {!current ? (
            <p className="muted rw-empty">{t('rw.pickRow')}</p>
          ) : (
            <>
              <div className="rw-detail-head">
                <strong>
                  {t('rw.rowOf').replace('{n}', String(current.rowNo))}
                  <span className="mono"> {current.refdes}</span>
                </strong>
                <StatusBadge value={current.currentStatus} />
                {latest && (
                  <span className="muted">
                    {t(`review.${latest.action}`)} · {latest.reviewedBy} · {formatDateTime(latest.reviewedAt, locale)}
                  </span>
                )}
              </div>

              {/* 首选是替代料：说明是哪一种替代来源；客户要求重点复核时同时说明确认要写依据 */}
              {current.substituteSource && (
                <p className={`rw-sub-callout${reviewRequired ? ' is-required' : ''}`} data-testid="rw-substitute-callout">
                  {t(reviewRequired ? 'rw.sub.calloutRequired' : 'rw.sub.callout').replace('{source}', t(`rw.sub.source.${current.substituteSource}`))}
                </p>
              )}

              {/* 首选并列（同分的候选规格不同）：说明排第一只是因为同分时的先后，「确认全部首选候选」不会动这一行；对照下面列出的差异挑一只 */}
              {current.topTied && (
                <div className="rw-tied-callout" data-testid="rw-tied-callout">
                  <p style={{ margin: 0 }}>{t('rw.tied.callout')}</p>
                  <TiedSpecCompare candidates={current.candidates} />
                </div>
              )}

              {data.canReview && bomFile.parseStatus === 'completed' && (
                <div className="rw-actions">
                  <button
                    className="button sm primary"
                    disabled={busy || !topCandidate}
                    onClick={() => topCandidate && confirmCandidate(current, topCandidate)}
                    title={t('rw.keyHint').replace('{key}', '1')}
                    type="button"
                  >
                    {t('rw.confirmTop')}
                  </button>
                  <button className="button sm danger" disabled={busy} onClick={() => void decide(current, { action: 'reject_all' })} title={t('rw.keyHint').replace('{key}', 'R')} type="button">
                    {t('bom.reject')}
                  </button>
                  <button className="button sm" disabled={busy} onClick={() => void decide(current, { action: 'mark_pending' })} title={t('rw.keyHint').replace('{key}', 'P')} type="button">
                    {t('bom.markPending')}
                  </button>
                  <button className="button sm" disabled={busy} onClick={() => void decide(current, { action: 'ignore_row' })} title={t('rw.keyHint').replace('{key}', 'I')} type="button">
                    {t('bom.ignore')}
                  </button>
                  <button className="button sm" disabled={busy} onClick={openBinding} title={t('rw.keyHint').replace('{key}', 'B')} type="button">
                    {t('bom.bind')}
                  </button>
                  {decided && (
                    <button className="button sm" disabled={busy} onClick={() => void decide(current, { action: 'reopen' })} title={t('rw.keyHint').replace('{key}', 'O')} type="button">
                      {t('bom.reopen')}
                    </button>
                  )}
                </div>
              )}

              {binding && (
                <div className="rw-bind">
                  <span className="muted">{t('bom.bindTitle').replace('{n}', String(current.rowNo))}</span>
                  <input
                    onChange={(event) => {
                      const value = event.target.value
                      setBinding({ value })
                      setBindResults([])
                      setBindSearching(value.trim().length > 0)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        // 回车提交：有建议就绑定第一条，没有就按输入的物料编码
                        submitBinding(true)
                      }
                    }}
                    placeholder={t('bom.bindSearchPlaceholder')}
                    ref={bindInputRef}
                    style={{ minWidth: 260 }}
                    value={binding.value}
                  />
                  <button className="button sm primary" disabled={busy || !binding.value.trim()} onClick={() => submitBinding()} type="button">
                    {t('bom.bind')}
                  </button>
                  <button className="button sm" onClick={() => setBinding(null)} type="button">
                    {t('common.cancel')}
                  </button>
                  {bindSearching && <span className="muted">{t('truth.searching')}</span>}
                  {binding.materialId && <span className="muted">{t('bom.bindPicked')}</span>}
                  {bindResults.length > 0 && (
                    <div className="bind-results">
                      {bindResults.map((option) => (
                        <button
                          className="bind-option"
                          key={option.id}
                          onClick={() => {
                            setBinding({ value: option.materialCode, materialId: option.id })
                            setBindResults([])
                            setBindSearching(false)
                          }}
                          type="button"
                        >
                          <span className="mono" style={{ fontWeight: 600 }}>{option.materialCode}</span>
                          <span>{option.normalizedName}</span>
                          <span className="muted">{option.manufacturerPN}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 候选放在最上面：键盘流里处理完一行就跳走，候选必须一眼可见。字段收在折叠区里，要核对时再展开 */}
              <h4 className="rw-sub">{t('rw.candidates').replace('{n}', String(current.candidates.length))}</h4>
              {current.candidates.length === 0 ? (
                <div>
                  <p className="muted">{t('rw.noCandidates')}</p>
                  {current.unmatchedReason && UNMATCHED_REASON_META[current.unmatchedReason] && (
                    <p className="muted" data-testid="rw-unmatched-reason" style={{ fontSize: 12, marginTop: 4 }}>
                      <strong>{unmatchedReasonText(current.unmatchedReason, locale)}</strong>
                      {' — '}
                      {unmatchedHintText(current.unmatchedReason, locale)}
                    </p>
                  )}
                </div>
              ) : (
                <ResizableTable storageKey="review.candidates">
                  <table className="rw-candidates">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>{t('field.materialCode')}</th>
                        <th>{t('field.materialName')}</th>
                        <th>{t('field.package')}</th>
                        <th>{t('field.score')}</th>
                        <th>{t('rw.col.confidence')}</th>
                        <th>{t('field.source')}</th>
                        <th>{t('field.actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {current.candidates.map((candidate, index) => {
                        const source = sourceMeta(candidate.matchSource)
                        const candidateSubstitute = substituteSourceOf(candidate)
                        // 候选依据按界面语言显示（原文是核心包拼好的中文）；带补充信息的写在括号里
                        const evidenceLines = (candidate.evidence || [])
                          .map((item) => (item.detail ? `${evidenceText(item, locale)}(${item.detail})` : evidenceText(item, locale)))
                          .join(' · ')
                        // 第二行的小字：制造商、制造商 PN、匹配依据（鼠标悬停看全文）
                        const detail = [
                          candidate.material?.manufacturer,
                          candidate.material?.manufacturerPN,
                          evidenceLines ? `${t('rw.confidence.evidence')}${evidenceLines}` : candidate.reasonSummary,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'
                        return (
                          <tr className={candidate.isSelected ? 'is-selected' : ''} key={candidate.id}>
                            <td className="num">{candidate.rank}</td>
                            <td className="mono rw-candidate-code" style={{ fontWeight: 600 }} title={candidate.material?.materialCode || undefined}>
                              {candidate.material?.materialCode || '—'}
                            </td>
                            <td className="rw-candidate-name" title={detail}>
                              {candidate.material?.normalizedName || '—'}
                              <span className="rw-subline muted">{detail}</span>
                            </td>
                            <td>{candidate.material?.defaultPackage || '—'}</td>
                            <td className="num">{candidate.score}</td>
                            <td>
                              <span
                                className={`status ${confidenceTone[candidate.confidence]}`}
                                data-testid={`rw-confidence-${candidate.confidence}`}
                                title={evidenceLines || candidate.reasonSummary || undefined}
                              >
                                {confidenceText(candidate.confidence, locale)}
                              </span>
                            </td>
                            <td>
                              <span className="rw-source-cell">
                                <span className="rw-source-line">
                                  <span className={`source-chip ${source.className}`}>{t(source.key)}</span>
                                  {candidate.isSelected && <span className="status ok">{t('rw.selectedCandidate')}</span>}
                                </span>
                                {candidateSubstitute && (
                                  <span
                                    className={`status ${reviewRequired ? 'warn' : 'info'}`}
                                    data-testid={`rw-candidate-substitute-${candidate.rank}`}
                                    title={t('rw.sub.badgeHint').replace('{source}', t(`rw.sub.source.${candidateSubstitute}`))}
                                  >
                                    {t('rw.sub.badge')}
                                  </span>
                                )}
                                {isTiedCandidate(candidate) && (
                                  <span
                                    className="status warn"
                                    data-testid={`rw-candidate-tied-${candidate.rank}`}
                                    title={t('rw.tied.badgeHint')}
                                  >
                                    {t('rw.tied.badge')}
                                  </span>
                                )}
                              </span>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {data.canReview && bomFile.parseStatus === 'completed' && (
                                <button
                                  className="button sm"
                                  data-testid={candidateSubstitute ? `rw-confirm-substitute-${candidate.rank}` : undefined}
                                  disabled={busy}
                                  onClick={() => confirmCandidate(current, candidate)}
                                  type="button"
                                >
                                  {index < 9 ? t('rw.confirmKey').replace('{key}', String(index + 1)) : t('rw.confirm')}
                                </button>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ResizableTable>
              )}

              <details className="rw-fields">
                <summary>{t('rw.rawFields')}</summary>
                <dl className="rw-dl">
                  {fieldsOf(current.rawData).map(([key, value]) => (
                    <Fragment key={key}>
                      <dt>{key}</dt>
                      <dd title={String(value)}>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
                    </Fragment>
                  ))}
                  {fieldsOf(current.rawData).length === 0 && <dd className="muted">—</dd>}
                </dl>
              </details>
              <details className="rw-fields">
                <summary>{t('bom.col.normalized')}</summary>
                <dl className="rw-dl">
                  {fieldsOf(current.normalizedData).map(([key, value]) => (
                    <Fragment key={key}>
                      <dt>{key}</dt>
                      <dd title={String(value)}>{typeof value === 'object' ? JSON.stringify(value) : formatParameterValue(String(value))}</dd>
                    </Fragment>
                  ))}
                  {fieldsOf(current.normalizedData).length === 0 && <dd className="muted">—</dd>}
                </dl>
              </details>

              <h4 className="rw-sub">{t('rw.history')}</h4>
              {current.history.length === 0 ? (
                <p className="muted">{t('rw.noHistory')}</p>
              ) : (
                <ul className="rw-history">
                  {current.history.map((entry) => (
                    <li key={entry.id}>
                      <span className="mono">{formatDateTime(entry.reviewedAt, locale)}</span>
                      <span>{t(`review.${entry.action}`)}</span>
                      {entry.selectedMaterial && <span className="mono">{entry.selectedMaterial.materialCode}</span>}
                      <span className="muted">{entry.reviewedBy}</span>
                      {entry.comment && <span className="muted">{entry.comment}</span>}
                    </li>
                  ))}
                </ul>
              )}

              {/* ── 行评论（阶段 3-4）：内部备注与对客户的提问，旧的在前；提问可以标已解决 ── */}
              <section className="rw-comments" aria-label={t('rw.comments.title').replace('{n}', '')}>
                <h4 className="rw-sub">{t('rw.comments.title').replace('{n}', String(currentComments.length))}</h4>
                {currentComments.length === 0 ? (
                  <p className="muted">{t('rw.comments.empty')}</p>
                ) : (
                  <ul className="rw-comment-list">
                    {currentComments.map((comment) => (
                      <li key={comment.id} className={`rw-comment is-${comment.kind}${comment.resolvedAt ? ' is-resolved' : ''}`} data-testid="row-comment">
                        <div className="rw-comment-head">
                          <span className="rw-comment-kind">{t(`rw.comments.kind.${comment.kind}`)}</span>
                          <span className="rw-comment-author">{comment.authorName}</span>
                          <time className="mono">{formatDateTime(comment.createdAt, locale)}</time>
                          {comment.replyToName && <span className="muted">{t('rw.comments.replyTo').replace('{name}', comment.replyToName)}</span>}
                          {data.canReview && !comment.resolvedAt && (
                            <button className="rw-linkbtn" type="button" onClick={() => { setCommentReplyTo(comment); focusCommentInput() }}>
                              {t('rw.comments.reply')}
                            </button>
                          )}
                        </div>
                        <p className="rw-comment-body">{comment.body}</p>
                        {comment.mentions.length > 0 && <p className="muted rw-comment-mentions">{comment.mentions.map((item) => `@${item.name}`).join(' ')}</p>}
                        {comment.kind === 'question' &&
                          (comment.resolvedAt ? (
                            <p className="rw-comment-resolved" data-testid="comment-resolved">
                              {t('rw.comments.resolved').replace('{name}', comment.resolvedByName).replace('{time}', formatDateTime(comment.resolvedAt, locale))}
                            </p>
                          ) : data.canReview ? (
                            <button className="button" type="button" disabled={commentBusy} onClick={() => void resolveComment(comment)} data-testid="comment-resolve">
                              {t('rw.comments.resolve')}
                            </button>
                          ) : null)}
                      </li>
                    ))}
                  </ul>
                )}
                {data.canReview && bomFile.parseStatus === 'completed' && (
                  <form
                    className="rw-comment-form"
                    data-testid="comment-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void addComment()
                    }}
                  >
                    <div className="rw-comment-form-tools">
                      <label className="rw-radio">
                        <input type="radio" name={`comment-kind-${current.id}`} checked={commentKind === 'internal'} disabled={!data.canNoteInternal} onChange={() => setCommentKind('internal')} />
                        {t('rw.comments.kind.internal')}
                      </label>
                      <label className="rw-radio">
                        <input type="radio" name={`comment-kind-${current.id}`} checked={commentKind === 'question'} onChange={() => setCommentKind('question')} />
                        {t('rw.comments.kind.question')}
                      </label>
                      {commentReplyTo && (
                        <span className="muted">
                          {t('rw.comments.replying').replace('{name}', commentReplyTo.authorName)}{' '}
                          <button className="rw-linkbtn" type="button" onClick={() => setCommentReplyTo(null)}>
                            {t('rw.comments.cancelReply')}
                          </button>
                        </span>
                      )}
                    </div>
                    <textarea
                      ref={commentInputRef}
                      rows={3}
                      maxLength={2000}
                      value={commentBody}
                      placeholder={t('rw.comments.placeholder')}
                      onChange={(event) => setCommentBody(event.target.value)}
                      onKeyDown={(event) => {
                        // Ctrl / Cmd + Enter 提交；Enter 留给换行
                        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void addComment()
                      }}
                      data-testid="comment-input"
                    />
                    {data.mentionCandidates.length > 0 && (
                      <div className="rw-comment-mentions">
                        <span className="muted">{t('rw.comments.mention')}</span>
                        {data.mentionCandidates.map((candidate) => (
                          <label key={candidate.id} className="rw-check">
                            <input
                              type="checkbox"
                              checked={commentMentions.includes(candidate.id)}
                              onChange={() => setCommentMentions((previous) => (previous.includes(candidate.id) ? previous.filter((id) => id !== candidate.id) : [...previous, candidate.id]))}
                            />
                            {candidate.name}
                          </label>
                        ))}
                      </div>
                    )}
                    {commentError && (
                      <p className="notif-error notif-error-bar" role="alert">
                        {commentError}
                      </p>
                    )}
                    <div className="rw-comment-form-actions">
                      <button className="button" type="submit" disabled={commentBusy || !commentBody.trim()} data-testid="comment-submit">
                        {commentBusy ? t('common.busy') : t('rw.comments.send')}
                      </button>
                      <span className="muted">{t('rw.comments.shortcut')}</span>
                    </div>
                  </form>
                )}
              </section>
            </>
          )}
        </section>
      </div>

      {/* ── 快捷键说明常驻在页面底部 ── */}
      <footer className="rw-keys">
        <span><kbd>↑</kbd><kbd>↓</kbd> {t('rw.keys.move')}</span>
        <span><kbd>1</kbd>–<kbd>9</kbd> {t('rw.keys.confirm')}</span>
        <span><kbd>B</kbd> {t('bom.bind')}</span>
        <span><kbd>R</kbd> {t('bom.reject')}</span>
        <span><kbd>P</kbd> {t('bom.markPending')}</span>
        <span><kbd>I</kbd> {t('bom.ignore')}</span>
        <span><kbd>O</kbd> {t('bom.reopen')}</span>
        <span><kbd>C</kbd> {t('rw.keys.comment')}</span>
        <span><kbd>{t('rw.keys.space')}</kbd> {t('rw.keys.check')}</span>
        <span><kbd>?</kbd> {t('rw.keys.help')}</span>
        <span><kbd>Esc</kbd> {t('rw.keys.escape')}</span>
      </footer>

      {lastBatch && (
        <div className="rw-undo" role="status">
          <span>
            {countText(locale, 'rw.undoBar', lastBatch.changed, { action: t(batchLabelKey[lastBatch.action]) })}
            {lastBatch.skipped > 0 && countText(locale, 'rw.undoSkipped', lastBatch.skipped)}
          </span>
          <button className="button sm" disabled={busy} onClick={() => void undo()} type="button">
            {t('rw.undo')}
          </button>
          <button className="button sm" onClick={() => setLastBatch(null)} type="button">
            {t('rw.close')}
          </button>
        </div>
      )}

      {/* 批量操作前的确认：写明会影响多少行 */}
      <dialog
        className="rw-dialog"
        onCancel={(event) => {
          event.preventDefault()
          setPendingBatch(null)
        }}
        ref={batchDialogRef}
      >
        <form
          className="rw-dialog-form"
          onSubmit={(event) => {
            event.preventDefault()
            void runBatch()
          }}
        >
          <h3>{countText(locale, 'rw.batchTitle', pendingBatch?.rowIds.length ?? 0, { action: pendingBatch ? t(batchLabelKey[pendingBatch.action]) : '' })}</h3>
          <p className="muted">{t('rw.batchNote')}</p>
          {/* 这一批里有首选并列的行：它们不会被确认（同分的候选规格不同，要人挑），先说明 */}
          {pendingTied > 0 && <p className="muted" data-testid="rw-batch-tied-note">{countText(locale, 'rw.tied.batchNote', pendingTied)}</p>}
          {pendingSubstitutes > 0 && (
            <label className="rw-batch-reason">
              <span>{countText(locale, 'rw.sub.batchNote', pendingSubstitutes)}</span>
              <textarea
                data-testid="rw-batch-reason"
                onChange={(event) => setBatchComment(event.target.value)}
                placeholder={t('rw.sub.reasonPlaceholder')}
                value={batchComment}
              />
            </label>
          )}
          <div className="rq-dialog-actions">
            <button className="button" onClick={() => setPendingBatch(null)} type="button">
              {t('common.cancel')}
            </button>
            <button className="button primary" disabled={busy} type="submit">
              {busy ? t('common.busy') : t('rw.batchRun')}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        className="rw-dialog"
        onCancel={(event) => {
          event.preventDefault()
          setHelpOpen(false)
        }}
        ref={helpDialogRef}
      >
        <h3>{t('rw.keysTitle')}</h3>
        <ul className="rw-keylist">
          <li><kbd>↑</kbd> <kbd>↓</kbd> {t('rw.keys.move')}</li>
          <li><kbd>1</kbd>–<kbd>9</kbd> {t('rw.keys.confirm')}</li>
          <li><kbd>B</kbd> {t('rw.keys.bind')}</li>
          <li><kbd>R</kbd> {t('bom.reject')}</li>
          <li><kbd>P</kbd> {t('bom.markPending')}</li>
          <li><kbd>I</kbd> {t('bom.ignore')}</li>
          <li><kbd>O</kbd> {t('rw.keys.reopen')}</li>
          <li><kbd>C</kbd> {t('rw.keys.comment')}</li>
          <li><kbd>{t('rw.keys.space')}</kbd> {t('rw.keys.check')}</li>
          <li><kbd>?</kbd> {t('rw.keys.help')}</li>
          <li><kbd>Esc</kbd> {t('rw.keys.escape')}</li>
        </ul>
        <div className="rq-dialog-actions">
          <button className="button" onClick={() => setHelpOpen(false)} type="button">
            {t('rw.close')}
          </button>
        </div>
      </dialog>

      {/* 确认替代料之前写核验依据（客户要求替代料重点复核）。Esc 关闭；Ctrl / ⌘ + 回车提交 */}
      <dialog
        className="rw-dialog"
        data-testid="rw-substitute-reason-dialog"
        onCancel={(event) => {
          event.preventDefault()
          setPendingReason(null)
        }}
        ref={reasonDialogRef}
      >
        <form
          className="rw-dialog-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submitReason()
          }}
        >
          <h3>{t('rw.sub.reasonTitle')}</h3>
          {pendingReason && (
            <p>
              {t('rw.sub.reasonBody')
                .replace('{material}', pendingReason.candidate.material?.materialCode || pendingReason.candidate.material?.normalizedName || '—')
                .replace('{source}', t(`rw.sub.source.${substituteSourceOf(pendingReason.candidate) ?? 'param_match'}`))}
            </p>
          )}
          <textarea
            aria-label={t('rw.sub.reasonTitle')}
            data-testid="rw-substitute-reason-input"
            onChange={(event) => {
              setReasonText(event.target.value)
              setReasonError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void submitReason()
              }
            }}
            placeholder={t('rw.sub.reasonPlaceholder')}
            ref={reasonInputRef}
            value={reasonText}
          />
          {reasonError && (
            <p className="notif-error" role="alert">
              {reasonError}
            </p>
          )}
          <p className="muted">{t('rw.sub.reasonHint')}</p>
          <div className="rq-dialog-actions">
            <button className="button" onClick={() => setPendingReason(null)} type="button">
              {t('common.cancel')}
            </button>
            <button className="button primary" data-testid="rw-substitute-reason-submit" disabled={busy} type="submit">
              {busy ? t('common.busy') : t('rw.sub.reasonSubmit')}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
