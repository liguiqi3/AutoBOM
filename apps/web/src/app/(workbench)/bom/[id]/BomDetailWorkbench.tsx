'use client'

import { Fragment, useCallback, useEffect, useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ApprovalActions } from '@/components/ApprovalActions'
import { ExportLanguageSelect } from '@/components/ExportLanguageSelect'
import { BomLifecycleBar } from '@/components/BomLifecycleBar'
import { BomTimeline } from '@/components/BomTimeline'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { ReviewActions } from '@/components/ReviewActions'
import { StatusBadge } from '@/components/StatusBadge'
import { layerGroupOf, layerLabel, type BomDetailData, type BomLifecycleView, type ExportTemplateSummary, type SplitBomResult } from '@/modules/bom/client'
import { confidenceText, evidenceText, type ConfidenceLevel, type MatchingProfileSummary } from '@/modules/matching/client'
import type { ApprovalView, ReviewAssignee, ReviewState } from '@/modules/review/client'
import { clauseSeparator, labelColon, parentheses } from '@/i18n/format'
import { translatorFor } from '@/i18n/language'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import { importJobRoute } from '@/lib/adminRoutes'
import { formatDateTime } from '@/lib/utils/datetime'
import { formatParameterValue } from '@/lib/utils/format'
import type { PaginationQuery } from '@/lib/utils/pagination'

// 与服务端 BOM_DETAIL_DEFAULT_LIMIT 一致；此处只用于判断是否需要把 limit 写进链接
const defaultPageLimit = 100
const confidenceTone: Record<ConfidenceLevel, string> = { high: 'ok', medium: 'warn', low: 'danger' }

// 复核队列里对这份 BOM 能做的操作（ReviewActions 的参数）
type ReviewControls = {
  canClaim: boolean
  canAssign: boolean
  canTriage: boolean
  currentUserId: string
  assignees: ReviewAssignee[]
}

type TabKey = 'raw' | 'normalized' | 'candidates' | 'reviews' | 'timeline' | 'audit'

type MaterialOption = { id: string; materialCode: string; normalizedName: string; manufacturerPN: string }

const tabKeys: TabKey[] = ['raw', 'normalized', 'candidates', 'reviews', 'timeline', 'audit']

// 行状态筛选：值即 bom-rows.currentStatus，文案走 status.* 词典
const statusFilterValues = ['all', 'parsed', 'matched', 'needs_review', 'confirmed', 'rejected', 'ignored']
// 有了结论的行：详情页上可以「重新打开」
const decidedStatuses = ['confirmed', 'rejected', 'ignored']

const formatPercent = (value: number) => `${Math.round(value * 100)}%`
const stringify = (value: unknown) => JSON.stringify(value || {}, null, 2)
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const sourceMeta = (value: string) => {
  if (value === 'pn') return { key: 'source.pn', className: 'source-pn' }
  if (value === 'precise') return { key: 'source.precise', className: 'source-precise' }
  if (value === 'gear') return { key: 'source.gear', className: 'source-gear' }
  if (value === 'truth') return { key: 'source.truth', className: 'source-truth' }
  return { key: 'source.rule', className: 'source-rule' }
}

const text = (value: unknown) => {
  const normalized = String(value ?? '').trim()
  return normalized && normalized !== 'undefined' && normalized !== 'null' ? normalized : ''
}

// 摘要里逐项列出的参数：叫法的键、行上提示的键、库里参数的键。温度特性两边的键不同（行上存的是规则算子读出来的片段），
// 排在容值后面：摘要只留前几行，电容的行要看得见介质
const parameterFields: Array<[key: string, hintKey: string, paramKey: string]> = [
  ['package', 'package', 'package'],
  ['resistance', 'resistance', 'resistance'],
  ['capacitance', 'capacitance', 'capacitance'],
  ['temperature', 'temperatureCharacteristic', 'temperature'],
  ['tolerance', 'tolerance', 'tolerance'],
  ['voltage', 'voltage', 'voltage'],
  ['power', 'power', 'power'],
  ['inductance', 'inductance', 'inductance'],
]
// 这些项只在这一行写了提示时才列出来：库里记着的值不参与这一行的匹配，不占摘要的行
const listedOnlyWithHint = new Set(['temperature'])

type Translator = (key: string) => string

// 候选得分构成摘要：最多 5 行，字段名按界面语言显示
const summarizeBreakdown = (value: unknown, t: Translator) => {
  const breakdown = asRecord(value)
  const hints = asRecord(breakdown.hints)
  const params = asRecord(breakdown.params)
  const rows: string[] = []
  const sourcePN = text(breakdown.sourcePN)
  const matchedPN = text(breakdown.matchedPN)
  if (sourcePN || matchedPN) rows.push(t('bom.bd.pn').split('{from}').join(sourcePN || '—').split('{to}').join(matchedPN || '—'))
  for (const [key, hintKey, paramKey] of parameterFields) {
    const hint = text(hints[hintKey])
    const param = text(params[paramKey])
    if (hint || (param && !listedOnlyWithHint.has(key))) rows.push(t('bom.bd.param').split('{key}').join(t(`param.${key}`)).split('{hint}').join(hint ? formatParameterValue(hint) : '—').split('{param}').join(param ? formatParameterValue(param) : '—'))
  }
  const matchedParameters = text(breakdown.matchedParameters)
  const effectiveParameters = text(breakdown.effectiveParameters)
  if (matchedParameters || effectiveParameters) {
    rows.unshift(t('bom.bd.matched').split('{matched}').join(matchedParameters || '0').split('{effective}').join(effectiveParameters || '—'))
  }
  return rows.slice(0, 5)
}

// 行操作按钮保持单行：窄屏下由操作列吸右保证可见，不折成竖排把行高撑大
const rowActionStyles: React.CSSProperties = { display: 'flex', gap: 4, flexWrap: 'nowrap', alignItems: 'center' }

export const BomDetailWorkbench = ({
  detail,
  params,
  reviewControls,
  canImport,
  canQuote,
  canExport,
  approval,
  lifecycle,
  exportTemplates = [],
  matchingProfiles = [],
  reuse = null,
}: {
  detail: BomDetailData
  params: PaginationQuery
  // 领取 / 分派 / 分诊的入口：按登录人的权限点由页面算好传进来
  reviewControls?: ReviewControls
  // 合并与拆分入口（阶段 5 N5-03）：有「BOM：上传转化」权限点才有
  canImport?: boolean
  // 生成报价单的入口（阶段 9）：有「报价单：创建与计价」权限点才有
  canQuote?: boolean
  // 「显示内部列」勾选框（清单第 194 节）：有「BOM：导出」权限点才显示；没有的账号点了导出接口也会 403
  canExport?: boolean
  // 四眼审批（阶段 3-5）：状态与当前账号能不能申请 / 审批，由页面取好传进来；没给时按「不要求审批」处理
  approval?: ApprovalView
  // 生命周期与冻结（阶段 5 N5-03）
  lifecycle?: BomLifecycleView
  // 可选的自定义导出模板（v0.17.0）：该客户专属 + 全局启用模板
  exportTemplates?: ExportTemplateSummary[]
  // 可选的匹配方案（v0.19.0）：该客户专属 + 全局启用方案，重跑匹配时可以指定
  matchingProfiles?: MatchingProfileSummary[]
  // 复用率（清单第 196 节，需求 R3）：页面按复核结论推导的结果算好传进来（可序列化的数字）。
  // reuseRate 为 null 表示还没有已确认物料的行——指标条里不显示这一项
  reuse?: { reuseRate: number | null; reusedRows: number; confirmedRows: number } | null
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  // 带占位符的词条经它取（层的叫法「第 1 层」、导出范围的下拉）
  const tr = translatorFor(locale)
  const pagination = detail.pagination
  // 定位到某一行时：有候选的行打开候选页签，没有候选的行停在原始行页签
  const focusedRowId = detail.focusRowId ?? null
  const [activeTab, setActiveTab] = useState<TabKey>(focusedRowId && detail.candidates.some((candidate) => candidate.rowId === focusedRowId) ? 'candidates' : 'raw')
  const [query, setQuery] = useState(pagination.q)
  // 翻页与筛选走 React transition：保留当前表格并变淡，避免每次翻页都闪一次整页骨架屏
  const [pendingNavigation, startTransition] = useTransition()
  const tableStyle = { opacity: pendingNavigation ? 0.55 : 1, transition: 'opacity 0.15s' } as const
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  // 批量确认首选之后没有自动确认的两类行数：首选是替代料而客户要求写依据的、首选并列的（同分的候选规格不同）
  const [bulkSkipped, setBulkSkipped] = useState<{ needsReason: number; needsChoice: number } | null>(null)
  // 按行拆分（阶段 5 N5-03）：勾选若干行，非破坏性复制为一份新 BOM
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([])
  const [splitLabel, setSplitLabel] = useState('')
  const [splitRunMatching, setSplitRunMatching] = useState(true)
  const [splitResult, setSplitResult] = useState<SplitBomResult | null>(null)
  const [deliveryPkg, setDeliveryPkg] = useState<{ deliveryNo: string; packageFileId: string } | null>(null)
  const writeLocked = Boolean(lifecycle?.lockReason)
  const canSplit = Boolean(canImport && ['parsed', 'completed'].includes(detail.bomFile.parseStatus))
  // 手工绑定：行内面板 + 物料搜索建议（输入防抖 300ms；选中建议后按 materialId 绑定）
  const [binding, setBinding] = useState<{ rowId: string; value: string; materialId?: string } | null>(null)
  const [bindResults, setBindResults] = useState<MaterialOption[]>([])
  const [bindSearching, setBindSearching] = useState(false)
  const [bindSearched, setBindSearched] = useState(false)

  const openBinding = (rowId: string) => {
    setBinding({ rowId, value: '' })
    setBindResults([])
    setBindSearched(false)
  }
  const typeBinding = (value: string) => {
    setBinding((current) => (current ? { rowId: current.rowId, value } : current))
    setBindResults([])
    setBindSearched(false)
    setBindSearching(value.trim().length > 0)
  }
  const pickBinding = (option: MaterialOption) => {
    setBinding((current) => (current ? { rowId: current.rowId, value: option.materialCode, materialId: option.id } : current))
    setBindResults([])
    setBindSearching(false)
    setBindSearched(false)
  }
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
        if (active) {
          setBindSearching(false)
          setBindSearched(true)
        }
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      active = false
    }
  }, [binding])

  const submitReview = async (rowId: string, body: Record<string, unknown>, key: string) => {
    setBusyKey(key)
    setActionError('')
    try {
      const response = await fetch(`/api/bom-rows/${rowId}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('bom.actionFailed'))
      setBinding(null)
      router.refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('bom.actionFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const [exportTemplateId, setExportTemplateId] = useState('')
  // 导出语言：空串表示跟随界面
  const [exportLocale, setExportLocale] = useState('')
  // 导出范围（清单第 193 节）：空串是整份；层号是只导出那一层的行。只在行上写了层的 BOM 上有这个下拉
  const [exportLayer, setExportLayer] = useState('')
  // 显示内部列（清单第 194 节）：默认不勾——导出的传统 30 列里六个内部列是隐藏列；勾上后照常显示。
  // 整份导出与按层导出都用它
  const [exportShowInternal, setExportShowInternal] = useState(false)
  const [exportNotice, setExportNotice] = useState('')
  const [matchingProfileId, setMatchingProfileId] = useState('')

  // 整单级异步动作（重跑/重解析/导出）共用：提交队列后刷新页面状态
  const submitAction = async (url: string, key: string, failedMessage: string, confirmMessage?: string, body?: Record<string, unknown>) => {
    if (confirmMessage && !window.confirm(confirmMessage)) return
    setBusyKey(key)
    setActionError('')
    try {
      const response = await fetch(
        url,
        body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method: 'POST' },
      )
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) throw new Error(result.message || failedMessage)
      router.refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : failedMessage)
    } finally {
      setBusyKey(null)
    }
  }

  // 层号（或 'none'）的叫法：「第 1 层」「未标层」
  const layerName = (key: string) => layerLabel(key === 'none' ? [] : [Number(key)], locale, tr)
  // 只导出某一层（清单第 193 节）：与整份导出走同一个导出任务，由 Worker 生成文件。它不顶替这份 BOM 的「转化结果」
  // （详情页的下载入口、出站事件、完成通知都还是整份的那一份），所以这里入队之后每 1.5 秒问一次任务状态（最多等两分钟），
  // 文件好了直接下载；只有发起这个任务的人能查
  const exportByLayer = async () => {
    if (!exportLayer) return
    const label = layerName(exportLayer)
    setBusyKey('export')
    setActionError('')
    setExportNotice(tr('bom.layer.exportQueued', { label }))
    try {
      const response = await fetch(`/api/bom/${detail.bomFile.id}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          layer: exportLayer,
          ...(exportTemplateId ? { templateId: exportTemplateId } : {}),
          ...(exportLocale ? { locale: exportLocale } : {}),
          // 显示内部列（清单第 194 节）：按层导出与整份导出共用这一个开关
          showInternalColumns: exportShowInternal,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as { exportJobId?: string; message?: string }
      if (!response.ok || !result.exportJobId) throw new Error(result.message || t('bom.exportFailed'))
      let storedFileId = ''
      for (let attempt = 0; attempt < 80 && !storedFileId; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        const poll = await fetch(`/api/bom/${detail.bomFile.id}/export?jobId=${encodeURIComponent(result.exportJobId)}`)
        const state = (await poll.json().catch(() => ({}))) as { state?: string; result?: { storedFileId?: string } | null; failedReason?: string; message?: string }
        if (!poll.ok) throw new Error(state.message || `HTTP ${poll.status}`)
        if (state.state === 'failed') throw new Error(state.failedReason || t('bom.exportFailed'))
        if (state.state === 'completed' && state.result?.storedFileId) storedFileId = state.result.storedFileId
      }
      if (!storedFileId) throw new Error(t('bom.layer.exportTimeout'))
      setExportNotice('')
      const link = document.createElement('a')
      link.href = `/api/stored-files/${storedFileId}/download`
      link.download = ''
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (error) {
      setExportNotice('')
      setActionError(error instanceof Error ? error.message : t('bom.exportFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  // 生成三页交付包并写入交付台账（阶段 7 N7-03）：受四眼审批门禁约束
  const createDeliveryPackage = async () => {
    setBusyKey('delivery')
    setActionError('')
    try {
      const response = await fetch('/api/deliveries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bomFileId: detail.bomFile.id,
          ...(exportTemplateId ? { templateId: exportTemplateId } : {}),
          ...(exportLocale ? { locale: exportLocale } : {}),
        }),
      })
      const result = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        deliveryNo?: string
        packageFileId?: string
      }
      if (!response.ok || !result.success || !result.packageFileId) {
        throw new Error(result.message || t('bom.delivery.failed'))
      }
      setDeliveryPkg({ deliveryNo: result.deliveryNo || '', packageFileId: result.packageFileId })
      router.refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('bom.delivery.failed'))
    } finally {
      setBusyKey(null)
    }
  }

  // 生成报价单（阶段 9）：服务端按价格表与汇率算出草稿（已有草稿时直接返回它），成功后跳到报价单页。
  // 跳转期间不清 busy，免得按钮在离开页面前又变成可点
  const createQuotation = async () => {
    setBusyKey('quote')
    setActionError('')
    try {
      const response = await fetch('/api/quotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bomFileId: detail.bomFile.id }),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; quotationId?: string }
      if (!response.ok || !result.success) throw new Error(result.message || t('qt.createFailed'))
      router.push(`/quotations/${result.quotationId}`)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('qt.createFailed'))
      setBusyKey(null)
    }
  }

  // 批量确认首选候选：把已匹配但未确认的行一律确认为各自的第 1 候选（追加式，可事后逐行修改）。
  // 两类行不会被确认，接口各回一个数，页面如实说明：首选是替代料而客户要求写依据的、首选并列的
  const bulkConfirmTop1 = async () => {
    if (!window.confirm(countText(locale, 'bom.confirmBulkTop1', detail.stats.matchedUnreviewed))) return
    setBusyKey('bulk')
    setActionError('')
    setBulkSkipped(null)
    try {
      const response = await fetch(`/api/bom/${detail.bomFile.id}/review-bulk`, { method: 'POST' })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; confirmed?: number; needsReason?: number; needsChoice?: number }
      if (!response.ok || !result.success) throw new Error(result.message || t('bom.bulkFailed'))
      setBulkSkipped({ needsReason: result.needsReason ?? 0, needsChoice: result.needsChoice ?? 0 })
      router.refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('bom.bulkFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const toggleSplitRow = (rowId: string) => {
    setSelectedRowIds((prev) => (prev.includes(rowId) ? prev.filter((id) => id !== rowId) : [...prev, rowId]))
  }

  const submitSplit = async () => {
    if (selectedRowIds.length === 0 || !splitLabel.trim()) return
    setBusyKey('split')
    setActionError('')
    setSplitResult(null)
    try {
      const response = await fetch(`/api/bom/${detail.bomFile.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rowIds: selectedRowIds,
          versionLabel: splitLabel.trim(),
          runMatching: splitRunMatching,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as Partial<SplitBomResult> & { success?: boolean; message?: string }
      if (!response.ok || !result.success || !result.bomFileId) throw new Error(result.message || t('split.failed'))
      setSplitResult({
        bomFileId: result.bomFileId,
        versionLabel: result.versionLabel || splitLabel.trim(),
        customerId: result.customerId || detail.bomFile.customerId,
        rowCount: result.rowCount || selectedRowIds.length,
        sourceBomId: detail.bomFile.id,
        matchingQueued: Boolean(result.matchingQueued),
      })
      setSelectedRowIds([])
      setSplitLabel('')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('split.failed'))
    } finally {
      setBusyKey(null)
    }
  }

  const latestRunStats = detail.runs[0]?.stats || {}
  // 匹配完成的 BOM 才在复核队列里
  const showReview = detail.bomFile.parseStatus === 'completed'
  const reviewState: ReviewState = {
    priority: detail.bomFile.review.priority,
    dueAt: detail.bomFile.review.dueAt,
    projectName: detail.bomFile.review.projectName,
    assigneeId: detail.bomFile.review.assigneeId,
    assigneeName: detail.bomFile.review.assigneeName,
    assignedAt: detail.bomFile.review.assignedAt,
    completedAt: detail.bomFile.review.completedAt,
  }
  const latestExportFileId = typeof latestRunStats.conversionFile === 'string' ? latestRunStats.conversionFile : ''
  const latestExportFilename = typeof latestRunStats.conversionFilename === 'string' ? latestRunStats.conversionFilename : ''
  const downloadFileId = latestExportFileId || detail.importJob.conversionFileId
  const downloadFilename = latestExportFileId ? latestExportFilename : detail.importJob.conversionFilename
  // 匹配策略是入库的中文枚举值，展示时按语言映射
  const strategy = detail.importJob.conversionMode.matchMode === 'MPN优先' ? t('import.matchMode.mpn') : detail.importJob.conversionMode.matchMode ? t('import.matchMode.performance') : ''

  // 行的筛选与翻页在服务端完成（大表不做客户端全量过滤）：状态切换立即生效，关键词防抖后生效
  // 贴装层的筛选与分组（清单第 193 节）也在服务端完成：layer 是层号或 'none'（空串是全部），group 是 'layer' 或空
  const navigate = useCallback(
    (next: { page?: number; status?: string; q?: string; limit?: number; layer?: string; group?: string }) => {
      const search = new URLSearchParams()
      const nextPage = next.page ?? 1
      const nextStatus = next.status ?? pagination.status
      const nextQuery = next.q ?? pagination.q
      const nextLimit = next.limit ?? pagination.limit
      const nextLayer = next.layer ?? pagination.layer
      const nextGroup = next.group ?? pagination.group
      if (nextPage > 1) search.set('page', String(nextPage))
      if (nextStatus && nextStatus !== 'all') search.set('status', nextStatus)
      if (nextQuery) search.set('q', nextQuery)
      if (nextLimit !== defaultPageLimit) search.set('limit', String(nextLimit))
      if (nextLayer) search.set('layer', nextLayer)
      if (nextGroup) search.set('group', nextGroup)
      const suffix = search.toString()
      const url = `/bom/${detail.bomFile.id}${suffix ? `?${suffix}` : ''}`
      startTransition(() => {
        router.push(url)
      })
    },
    [router, detail.bomFile.id, pagination.status, pagination.q, pagination.limit, pagination.layer, pagination.group],
  )
  useEffect(() => {
    const timer = setTimeout(() => {
      const keyword = query.trim()
      if (keyword !== pagination.q) navigate({ q: keyword, page: 1 })
    }, 350)
    return () => clearTimeout(timer)
  }, [query, pagination.q, navigate])

  const rows = detail.rows
  const rowById = useMemo(() => new Map(detail.rows.map((row) => [row.id, row])), [detail.rows])
  // 定位到的那一行滚到视野中间；换了页签再滚一次（那一行在另一个页签的另一张表里）
  useEffect(() => {
    if (!focusedRowId) return
    document.getElementById(`bom-row-${focusedRowId}`)?.scrollIntoView({ block: 'center' })
  }, [focusedRowId, activeTab])
  // 定位到的那一行：带一个锚点（滚到它）与高亮的类；别的行什么都不加
  const focusedRowAttrs = (rowId: string) => (rowId === focusedRowId ? { className: 'row-focused', id: `bom-row-${rowId}` } : {})
  // 按层分组时的组头：层号的叫法 · 这一组有多少行；页上第一行接着上一页的同一组时叫法后面写「续」
  const layerGroupHeader = (row: BomDetailData['rows'][number]) => {
    if (!row.groupStart) return null
    const count = detail.layers.groups.find((group) => group.layerNo === layerGroupOf(row.layerNos))?.count ?? 0
    return `${layerLabel(row.layerNos, locale, tr)}${row.groupContinues ? parentheses(locale, t('bom.layer.continued')) : ''} · ${countText(locale, 'bom.layer.groupCount', count)}`
  }
  // 候选按 BOM 行分组并保持行号顺序：每组先给出该行的需求（位号/客户 PN/描述/封装），再列出候选
  const candidateGroups = useMemo(() => {
    const byRow = new Map<string, BomDetailData['candidates']>()
    for (const candidate of detail.candidates) {
      byRow.set(candidate.rowId, [...(byRow.get(candidate.rowId) || []), candidate])
    }
    return detail.rows
      .filter((row) => byRow.has(row.id))
      .map((row) => ({
        rowId: row.id,
        rowNo: row.rowNo,
        refdes: row.refdes,
        customerPartNumber: row.customerPartNumber,
        description: row.description,
        packageRaw: row.packageRaw,
        candidates: byRow.get(row.id) || [],
      }))
  }, [detail.rows, detail.candidates])
  // 翻页的链接不带定位参数：带着它服务端会翻回那一行所在的页，翻不动
  const { row: _focusParam, ...pagerParams } = params
  const pager = (
    <ListPager
      basePath={`/bom/${detail.bomFile.id}`}
      limit={pagination.limit}
      page={pagination.page}
      params={pagerParams}
      totalDocs={pagination.totalDocs}
    />
  )
  const tabCounts: Partial<Record<TabKey, number>> = {
    candidates: detail.candidates.length,
    reviews: detail.reviews.length,
    audit: detail.auditLogs.length,
  }

  return (
    <>
      {/* ── 信息条：单行紧凑统计条，给下方行表让出高度；「待确认」可直接点开筛选视图 ── */}
      <div className="bom-stat-strip">
        <span className="stat">
          <span className="muted">{t('field.status')}</span>
          <StatusBadge value={detail.bomFile.parseStatus} />
        </span>
        <span className="stat">
          <span className="muted">{t('field.customer')}</span>
          <strong>{detail.bomFile.customerName || '—'}</strong>
        </span>
        <span className="stat">
          <span className="muted">{t('field.rowCount')}</span>
          <strong className="mono-num">{detail.stats.totalRows}</strong>
        </span>
        <span className="stat">
          <span className="muted">{t('field.matchRate')}</span>
          <strong className="mono-num">{formatPercent(detail.stats.successRate)}</strong>
        </span>
        {/* 复用率（清单第 196 节）：分子是「首次导入之前别的项目已经用过」的物料行数，分母是已确认物料的行数；没有已确认的行不显示 */}
        {reuse && reuse.reuseRate !== null && (
          <span className="stat" data-testid="bom-reuse-rate" title={`${reuse.reusedRows} / ${reuse.confirmedRows}`}>
            <span className="muted">{t('bom.reuseRate')}</span>
            <strong className="mono-num">{reuse.reuseRate.toFixed(1)}%</strong>
          </span>
        )}
        <span className="stat">
          <span className="muted">{t('status.needs_review')}</span>
          {detail.stats.pendingRows > 0 ? (
            <Link
              className="mono-num"
              href={`/bom/${detail.bomFile.id}?status=needs_review`}
              style={{ color: 'var(--warn)', fontWeight: 650 }}
            >
              {detail.stats.pendingRows}
            </Link>
          ) : (
            <strong className="mono-num">0</strong>
          )}
        </span>
        {/* 复核安排：匹配完成的 BOM 才在复核队列里，所以只在这时显示负责人、截止时间与优先级 */}
        {showReview && (
          <>
            <span className="stat">
              <span className="muted">{t('rq.col.assignee')}</span>
              {detail.bomFile.review.assigneeName ? (
                <strong>{detail.bomFile.review.assigneeName}</strong>
              ) : (
                <span className="muted">{t('rq.unclaimed')}</span>
              )}
            </span>
            <span className="stat">
              <span className="muted">{t('rq.col.due')}</span>
              {detail.bomFile.review.completedAt ? (
                <strong>{t('rq.completedAt').replace('{time}', formatDateTime(detail.bomFile.review.completedAt, locale))}</strong>
              ) : detail.bomFile.review.dueAt ? (
                <strong style={detail.bomFile.review.overdue ? { color: 'var(--danger)' } : undefined}>
                  {detail.bomFile.review.overdue ? `${t('rq.overdue')} ` : ''}
                  {formatDateTime(detail.bomFile.review.dueAt, locale)}
                </strong>
              ) : (
                <span className="muted">{t('rq.noDue')}</span>
              )}
            </span>
            <span className="stat">
              <span className="muted">{t('regex.col.priority')}</span>
              <StatusBadge value={detail.bomFile.review.priority} />
            </span>
          </>
        )}
        <span className="stat stat-grow" title={detail.runs[0]?.ruleVersion || undefined}>
          <span className="muted">{t('field.ruleVersion')}</span>
          <strong className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {detail.runs[0]?.ruleVersion || '—'}
          </strong>
        </span>
        {strategy && (
          <span className="stat">
            <span className="muted">{t('field.strategy')}</span>
            <strong>{strategy}</strong>
          </span>
        )}
      </div>

      {/* ── 操作工具栏 ── */}
      <div className="inline-action" style={{ marginBottom: 14, gap: 6 }}>
        {/* 匹配方案（v0.19.0）：这个客户有可用方案时，重跑前可以选一个；不选就按客户首选方案 → 客户默认 → 全局默认 → 系统默认策略 */}
        {matchingProfiles.length > 0 && (
          <select
            aria-label={t('mp.selectTemplate')}
            className="et-inline-select"
            data-testid="matching-profile-select"
            disabled={!detail.latestRunId || busyKey !== null}
            onChange={(event) => setMatchingProfileId(event.target.value)}
            value={matchingProfileId}
          >
            <option value="">{t('mp.optionAuto')}</option>
            <option value="default">{t('mp.optionDefault')}</option>
            {matchingProfiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
                {profile.isDefault ? ` (${t('mp.default')})` : ''}
              </option>
            ))}
          </select>
        )}
        <button
          className="button"
          disabled={!detail.latestRunId || busyKey !== null || writeLocked}
          onClick={() =>
            submitAction(
              `/api/matching-runs/${detail.latestRunId}/rerun`,
              'rerun',
              t('bom.rerunFailed'),
              t('bom.confirmRerun'),
              matchingProfileId ? { matchingProfileId: matchingProfileId } : undefined,
            )
          }
          title={t('bom.rerunHint')}
          type="button"
        >
          {busyKey === 'rerun' ? t('bom.rerunning') : t('bom.rerun')}
        </button>
        <button
          className="button"
          disabled={
            busyKey !== null ||
            writeLocked ||
            detail.bomFile.derivationKind !== 'upload' ||
            ['parsing', 'matching'].includes(detail.bomFile.parseStatus)
          }
          onClick={() => submitAction(`/api/bom/${detail.bomFile.id}/reparse`, 'reparse', t('bom.reparseFailed'), t('bom.confirmReparse'))}
          type="button"
        >
          {busyKey === 'reparse' ? t('bom.reparsing') : t('bom.reparse')}
        </button>
        {/* 换版对比（阶段 5 N5-02）：以这份 BOM 为新版，进入对比页挑选同客户的旧版并沿用未变化行的人工结论 */}
        <Link className="button" data-testid="bom-compare-link" href={`/bom/compare?target=${detail.bomFile.id}`}>
          {t('cmp.entry.button')}
        </Link>
        {/* 转换对比（清单第 188 节）：这份 BOM 的原始行与转换后的物料并排，逐行定「替代」还是「保留原厂」 */}
        <Link className="button" data-testid="bom-diff-link" href={`/bom/${detail.bomFile.id}/diff`}>
          {t('cvd.entry.button')}
        </Link>
        {canImport && (
          <Link
            className="button"
            data-testid="bom-merge-link"
            href={`/bom/merge?customerId=${detail.bomFile.customerId}&bomId=${detail.bomFile.id}`}
          >
            {t('merge.entry')}
          </Link>
        )}
        {detail.stats.matchedUnreviewed > 0 && (
          <button
            className="button"
            disabled={busyKey !== null || writeLocked}
            onClick={bulkConfirmTop1}
            title={t('bom.bulkHint')}
            type="button"
          >
            {busyKey === 'bulk' ? t('common.busy') : `${t('bom.bulkConfirmTop1')}（${detail.stats.matchedUnreviewed}）`}
          </button>
        )}
        {exportTemplates.length > 0 && (
          <select
            aria-label={t('et.selectTemplate')}
            className="et-inline-select"
            data-testid="export-template-select"
            disabled={!detail.latestRunId || busyKey !== null || Boolean(approval?.exportBlocked)}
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
        {/* 导出范围（清单第 193 节）：行上写了层的 BOM 可以只导出某一层；选了层之后「导出」生成好后直接下载 */}
        {detail.layers.counts.length > 0 && (
          <select
            aria-label={t('bom.layer.exportScope')}
            className="et-inline-select"
            data-testid="export-layer-select"
            disabled={!detail.latestRunId || busyKey !== null || Boolean(approval?.exportBlocked)}
            onChange={(event) => setExportLayer(event.target.value)}
            value={exportLayer}
          >
            <option value="">{t('bom.layer.exportAll')}</option>
            {detail.layers.counts.map(({ layerNo }) => (
              <option key={layerNo} value={String(layerNo)}>{tr('bom.layer.exportLayer', { label: layerLabel([layerNo], locale, tr) })}</option>
            ))}
          </select>
        )}
        {/* 导出语言：默认跟随界面；要发给别的语言的客户时可以指定另一种（导出与交付包都按它） */}
        <ExportLanguageSelect
          disabled={busyKey !== null || Boolean(approval?.exportBlocked)}
          onChange={setExportLocale}
          testId="export-language-select"
          value={exportLocale}
        />
        {/* 显示内部列（清单第 194 节）：默认不勾——传统 30 列里客户名、标准化性能参数、厂商PN列、物料编号、物料名称(第二页)、
            品牌/规格这六个内部列在文件里是隐藏列（数据还在，Excel 里可以取消隐藏）；勾上后照常显示。整份导出与按层导出都受它控制。
            没有「BOM：导出」权限点的账号不显示（与导出接口的 403 同一个口径） */}
        {canExport && (
          <label className="et-check" data-testid="export-show-internal">
            <input
              checked={exportShowInternal}
              disabled={!detail.latestRunId || busyKey !== null || Boolean(approval?.exportBlocked)}
              onChange={(event) => setExportShowInternal(event.target.checked)}
              type="checkbox"
            />
            {t('bom.exportShowInternal')}
          </label>
        )}
        <button
          className="button"
          disabled={!detail.latestRunId || busyKey !== null || Boolean(approval?.exportBlocked)}
          onClick={() =>
            // 选了导出范围里的某一层：只导出这一层，生成好了直接下载（文件里自己带着这一层还有多少行待处理）
            exportLayer
              ? void exportByLayer()
              : submitAction(
                  `/api/bom/${detail.bomFile.id}/export`,
                  'export',
                  t('bom.exportFailed'),
                  // 还有待处理行时先提醒：导出的是草稿结果（「人工确认结果」页里这些行没有结论）
                  detail.stats.openRows > 0 ? countText(locale, 'bom.confirmDraftExport', detail.stats.openRows) : undefined,
                  exportTemplateId || exportLocale || exportShowInternal
                    ? {
                        ...(exportTemplateId ? { templateId: exportTemplateId } : {}),
                        ...(exportLocale ? { locale: exportLocale } : {}),
                        // 显示内部列（清单第 194 节）：默认不勾时请求里不带上，服务端按 false 处理
                        ...(exportShowInternal ? { showInternalColumns: true } : {}),
                      }
                    : undefined,
                )
          }
          title={approval?.exportBlocked ? approval.exportBlockedReason : undefined}
          type="button"
        >
          {busyKey === 'export' ? t('common.busy') : `↓ ${t('bom.export')}`}
        </button>
        <button
          className="button"
          data-testid="bom-generate-delivery-btn"
          disabled={!detail.latestRunId || busyKey !== null || Boolean(approval?.exportBlocked)}
          onClick={() => void createDeliveryPackage()}
          title={approval?.exportBlocked ? approval.exportBlockedReason : t('bom.delivery.title')}
          type="button"
        >
          {busyKey === 'delivery' ? t('common.busy') : t('bom.delivery.generate')}
        </button>
        {deliveryPkg && !approval?.exportBlocked && (
          <a
            className="button primary"
            data-testid="bom-download-delivery-link"
            download
            href={`/api/stored-files/${deliveryPkg.packageFileId}/download`}
          >
            {t('bom.delivery.download').replace('{no}', deliveryPkg.deliveryNo)}
          </a>
        )}
        {/* 四眼审批（阶段 3-5）：审批没通过时转化结果不能下载，下载入口不出 */}
        {downloadFileId && !approval?.exportBlocked && (
          // 文件下载用原生 <a download>，不走路由器客户端导航
          <a className="button primary" download href={`/api/stored-files/${downloadFileId}/download`} title={downloadFilename || undefined}>
            ↓ {t('bom.download')}
          </a>
        )}
        {detail.importJob.id && (
          <Link className="button" href={importJobRoute(detail.importJob.id)}>
            {t('bom.jobDetail')} →
          </Link>
        )}
        {/* 领取 / 分派 / 分诊不用回队列页去做（入口按权限点显示）；完成后回队列继续下一份。
            逐行处理去复核台（阶段 3-3）：分屏、键盘操作、批量与撤销都在那边 */}
        {showReview && (
          <Link className="button" href={`/review/${detail.bomFile.id}`}>
            {t('rw.title')} →
          </Link>
        )}
        {/* 报价单（阶段 9）：匹配完成的 BOM 才能报价；成本与卖价在报价单页上看 */}
        {canQuote && detail.bomFile.parseStatus === 'completed' && (
          <button className="button" disabled={busyKey !== null} onClick={createQuotation} type="button">
            {busyKey === 'quote' ? t('common.busy') : `¥ ${t('qt.createFor')}`}
          </button>
        )}
        {showReview && reviewControls && (
          <>
            <ReviewActions bomFileId={detail.bomFile.id} state={reviewState} {...reviewControls} />
            <Link className="button" href="/review">
              {t('nav.reviewQueue')} →
            </Link>
          </>
        )}
      </div>

      {/* 生命周期状态机与冻结（阶段 5 N5-03） */}
      {lifecycle && (
        <BomLifecycleBar
          bomFileId={detail.bomFile.id}
          derivationKind={detail.bomFile.derivationKind}
          initial={lifecycle}
          sourceBoms={detail.bomFile.sourceBoms}
        />
      )}

      {/* 四眼审批（阶段 3-5）：状态、经过与申请 / 通过 / 驳回；客户不要求审批时什么都不显示 */}
      {approval && <ApprovalActions approval={approval} bomFileId={detail.bomFile.id} />}

      {actionError && (
        <div role="alert" style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 'var(--radius)', color: 'var(--danger)', fontSize: 13, fontWeight: 550, marginBottom: 12, padding: '8px 12px' }}>
          {actionError}
        </div>
      )}

      {/* 按层导出的进度：入队之后等 Worker 生成文件 */}
      {exportNotice && (
        <div className="rw-notice" data-testid="bom-layer-export-notice" role="status" style={{ marginBottom: 12 }}>
          <span className="rw-notice-text">{exportNotice}</span>
        </div>
      )}

      {/* 批量确认首选之后没有被确认的两类行：说清楚各剩几行，并列的行给出复核台「并列」视图的入口 */}
      {bulkSkipped && (bulkSkipped.needsReason > 0 || bulkSkipped.needsChoice > 0) && (
        <div className="rw-notice" data-testid="bom-bulk-skipped" role="status" style={{ marginBottom: 12 }}>
          <span className="rw-notice-text">
            {bulkSkipped.needsReason > 0 && <span>{countText(locale, 'rw.sub.batchSkipped', bulkSkipped.needsReason)}</span>}
            {bulkSkipped.needsChoice > 0 && (
              <>
                <span>{countText(locale, 'rw.tied.batchSkipped', bulkSkipped.needsChoice)}</span>
                <Link className="rw-linkbtn" data-testid="bom-tied-show" href={`/review/${detail.bomFile.id}?view=tied`}>
                  {t('rw.tied.show')}
                </Link>
              </>
            )}
          </span>
          <button className="rw-linkbtn" onClick={() => setBulkSkipped(null)} type="button">
            {t('rw.close')}
          </button>
        </div>
      )}

      {/* ── Tab + 筛选 ── */}
      <div className="detail-toolbar">
        <div className="tabs" role="tablist">
          {/* 操作审计只对管理人员与只读审计员开放：普通用户不出这个页签 */}
          {tabKeys.filter((key) => key !== 'audit' || detail.canReadAudit !== false).map((key) => (
            <button
              aria-selected={activeTab === key}
              className={`tab ${activeTab === key ? 'active' : ''}`}
              key={key}
              onClick={() => setActiveTab(key)}
              role="tab"
              type="button"
            >
              {t(`tabs.${key}`)}
              {(tabCounts[key] || 0) > 0 && (
                <span className="muted" style={{ fontSize: 11, marginLeft: 5 }}>
                  {tabCounts[key]}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="filters" style={{ gap: 6 }}>
          <input
            aria-label={t('bom.rowKeyword')}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('bom.rowKeywordPlaceholder')}
            style={{ minWidth: 140 }}
            value={query}
          />
          <select aria-label={t('bom.rowStatus')} onChange={(event) => navigate({ status: event.target.value, page: 1 })} value={pagination.status || 'all'}>
            {statusFilterValues.map((value) => (
              <option key={value} value={value}>{value === 'all' ? t('common.all') : t(`status.${value}`)}</option>
            ))}
          </select>
        </div>
      </div>

      {/* ── 贴装层（清单第 193 节）：这份 BOM 的行写了层时才出这一条。按层筛选、按层分组都在服务端做；
          各层的行数按整份文件算，不受状态与关键词筛选影响 ── */}
      {(detail.layers.counts.length > 0 || pagination.layer !== '') && (
        <div className="cmp-bar bom-layer-bar" data-testid="bom-layer-bar">
          <span className="muted" style={{ fontSize: 12 }} title={t('bom.layer.hint')}>{t('bom.layer.label')}</span>
          <div className="cmp-chips">
            <button
              aria-pressed={pagination.layer === ''}
              className={`cmp-chip cmp-chip-button ${pagination.layer === '' ? 'cmp-chip-active' : ''}`}
              data-testid="bom-layer-all"
              onClick={() => navigate({ layer: '', page: 1 })}
              type="button"
            >
              {t('common.all')}
              <span className="cmp-count">{detail.layers.labelled + detail.layers.unlabelled}</span>
            </button>
            {detail.layers.counts.map(({ layerNo, count }) => {
              const key = String(layerNo)
              const active = pagination.layer === key
              return (
                <button
                  aria-pressed={active}
                  className={`cmp-chip cmp-chip-button ${active ? 'cmp-chip-active' : ''}`}
                  data-testid={`bom-layer-${key}`}
                  key={layerNo}
                  onClick={() => navigate({ layer: key, page: 1 })}
                  type="button"
                >
                  {layerLabel([layerNo], locale, tr)}
                  <span className="cmp-count">{count}</span>
                </button>
              )
            })}
            {(detail.layers.unlabelled > 0 || pagination.layer === 'none') && (
              <button
                aria-pressed={pagination.layer === 'none'}
                className={`cmp-chip cmp-chip-button ${pagination.layer === 'none' ? 'cmp-chip-active' : ''}`}
                data-testid="bom-layer-none"
                onClick={() => navigate({ layer: 'none', page: 1 })}
                type="button"
              >
                {t('bom.layer.none')}
                <span className="cmp-count">{detail.layers.unlabelled}</span>
              </button>
            )}
          </div>
          <button
            aria-pressed={pagination.group === 'layer'}
            className={`cmp-chip cmp-chip-button ${pagination.group === 'layer' ? 'cmp-chip-active' : ''}`}
            data-testid="bom-layer-group"
            onClick={() => navigate({ group: pagination.group === 'layer' ? '' : 'layer', page: 1 })}
            type="button"
          >
            {t('bom.layer.group')}
          </button>
        </div>
      )}

      {/* ── 原始行 Tab ── */}
      {activeTab === 'raw' && (
        <>
          {canSplit && selectedRowIds.length > 0 && (
            <div
              className="panel"
              data-testid="bom-split-bar"
              style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10, padding: '8px 12px' }}
            >
              <strong style={{ fontSize: 13 }}>{countText(locale, 'split.selected', selectedRowIds.length)}</strong>
              <input
                aria-label={t('split.labelPlaceholder')}
                data-testid="bom-split-label"
                onChange={(event) => setSplitLabel(event.target.value)}
                placeholder={t('split.labelPlaceholder')}
                style={{ minWidth: 220 }}
                value={splitLabel}
              />
              <label style={{ alignItems: 'center', display: 'inline-flex', fontSize: 12, gap: 4 }}>
                <input
                  checked={splitRunMatching}
                  data-testid="bom-split-run-matching"
                  onChange={(event) => setSplitRunMatching(event.target.checked)}
                  type="checkbox"
                />
                {t('split.runMatching')}
              </label>
              <button
                className="button primary sm"
                data-testid="bom-split-submit"
                disabled={busyKey !== null || !splitLabel.trim()}
                onClick={submitSplit}
                type="button"
              >
                {busyKey === 'split' ? t('common.busy') : t('split.submit')}
              </button>
              <button className="button sm" disabled={busyKey !== null} onClick={() => setSelectedRowIds([])} type="button">
                {t('split.clear')}
              </button>
            </div>
          )}
          {splitResult && (
            <div
              data-testid="bom-split-result"
              style={{
                alignItems: 'center',
                background: 'var(--ok-soft, rgba(20, 140, 80, 0.08))',
                border: '1px solid var(--ok)',
                borderRadius: 'var(--radius)',
                display: 'flex',
                gap: 10,
                justifyContent: 'space-between',
                marginBottom: 10,
                padding: '8px 12px',
              }}
            >
              <span>{countText(locale, 'split.done', splitResult.rowCount)}</span>
              <Link className="button primary sm" data-testid="bom-split-result-link" href={`/bom/${splitResult.bomFileId}`}>
                {t('split.openResult')} →
              </Link>
            </div>
          )}
          <ResizableTable
            busy={pendingNavigation}
            className="bom-rows-table sticky-actions"
            storageKey="bom.detail.raw"
            style={tableStyle}
          >
          <table>
            <thead>
              <tr>
                {canSplit && (
                  <th style={{ width: 30 }}>
                    <input
                      aria-label={t('split.submit')}
                      checked={rows.length > 0 && rows.every((r) => selectedRowIds.includes(r.id))}
                      onChange={(event) => {
                        if (event.target.checked) setSelectedRowIds([...new Set([...selectedRowIds, ...rows.map((r) => r.id)])])
                        else setSelectedRowIds((prev) => prev.filter((id) => !rows.some((r) => r.id === id)))
                      }}
                      type="checkbox"
                    />
                  </th>
                )}
                <th>#</th>
                <th>{t('field.refdes')}</th>
                <th className="bom-optional-col">{t('bom.col.customerCode')}</th>
                <th>{t('field.manufacturerPN')}</th>
                <th>{t('field.description')}</th>
                <th className="bom-optional-col">{t('field.qty')}</th>
                {/* 状态与操作同列吸右：窄屏横向滚动时，「这行什么状态、能做什么」始终可见 */}
                <th style={{ whiteSpace: 'nowrap', width: '1%' }}>{t('field.status')} / {t('field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Fragment key={row.id}>
                  {/* 按层分组：每一组的第一行前面有一行组头 */}
                  {layerGroupHeader(row) && (
                    <tr className="bom-layer-group" data-testid="bom-layer-group-head">
                      <td colSpan={canSplit ? 8 : 7}>{layerGroupHeader(row)}</td>
                    </tr>
                  )}
                  <tr {...focusedRowAttrs(row.id)} data-row-no={row.rowNo}>
                    {canSplit && (
                    <td>
                      <input
                        aria-label={`#${row.rowNo}`}
                        checked={selectedRowIds.includes(row.id)}
                        data-testid={`split-row-${row.rowNo}`}
                        onChange={() => toggleSplitRow(row.id)}
                        type="checkbox"
                      />
                    </td>
                  )}
                  <td className="num">{row.rowNo}</td>
                  <td className="mono">{row.refdes || '—'}</td>
                  <td className="bom-optional-col">{row.customerPartNumber || '—'}</td>
                  <td className="mono">{row.manufacturerPN || '—'}</td>
                  <td title={row.description || ''}>{row.description || '—'}</td>
                  <td className="num bom-optional-col">{row.qty ?? '—'}</td>
                  <td>
                    <div style={{ ...rowActionStyles, gap: 12 }}>
                      <StatusBadge value={row.currentStatus} />
                      <div style={rowActionStyles}>
                        <button
                          className="button sm danger"
                          disabled={busyKey !== null || writeLocked}
                          onClick={() => submitReview(row.id, { action: 'reject_all' }, `reject:${row.id}`)}
                          type="button"
                        >
                          {t('bom.reject')}
                        </button>
                        <button
                          className="button sm"
                          disabled={busyKey !== null || writeLocked}
                          onClick={() => submitReview(row.id, { action: 'mark_pending' }, `pending:${row.id}`)}
                          type="button"
                        >
                          {t('bom.markPending')}
                        </button>
                        <button
                          className="button sm"
                          disabled={busyKey !== null || writeLocked}
                          onClick={() => submitReview(row.id, { action: 'ignore_row' }, `ignore:${row.id}`)}
                          type="button"
                        >
                          {t('bom.ignore')}
                        </button>
                        <button className="button sm" disabled={busyKey !== null || writeLocked} onClick={() => openBinding(row.id)} type="button">
                          {t('bom.bind')}
                        </button>
                        {/* 重新打开：有了结论的行回到待处理（阶段 3-3）。记录只追加，历史结论都还在 */}
                        {decidedStatuses.includes(row.currentStatus) && (
                          <button
                            className="button sm"
                            disabled={busyKey !== null || writeLocked}
                            onClick={() => submitReview(row.id, { action: 'reopen' }, `reopen:${row.id}`)}
                            type="button"
                          >
                            {t('bom.reopen')}
                          </button>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
                {binding?.rowId === row.id && (
                  <tr className="bind-panel">
                    <td colSpan={canSplit ? 8 : 7}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0' }}>
                        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <span className="muted" style={{ fontSize: 12 }}>{t('bom.bindTitle').split('{n}').join(String(row.rowNo))}</span>
                          <input
                            autoFocus
                            onChange={(event) => typeBinding(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && binding.value.trim() && !busyKey) {
                                void submitReview(
                                  row.id,
                                  { action: 'manual_bind', ...(binding.materialId ? { materialId: binding.materialId } : { materialCode: binding.value.trim() }) },
                                  `bind:${row.id}`,
                                )
                              }
                            }}
                            placeholder={t('bom.bindSearchPlaceholder')}
                            style={{ minWidth: 300 }}
                            value={binding.value}
                          />
                          <button
                            className="button sm primary"
                            disabled={busyKey !== null || !binding.value.trim()}
                            onClick={() =>
                              submitReview(
                                row.id,
                                { action: 'manual_bind', ...(binding.materialId ? { materialId: binding.materialId } : { materialCode: binding.value.trim() }) },
                                `bind:${row.id}`,
                              )
                            }
                            type="button"
                          >
                            {busyKey === `bind:${row.id}` ? t('common.busy') : t('bom.bind')}
                          </button>
                          <button className="button sm" onClick={() => setBinding(null)} type="button">
                            {t('common.cancel')}
                          </button>
                          {bindSearching && <span className="muted" style={{ fontSize: 11 }}>{t('truth.searching')}</span>}
                          {binding.materialId && <span className="muted" style={{ fontSize: 11 }}>{t('bom.bindPicked')}</span>}
                        </div>
                        {bindResults.length > 0 && (
                          <div className="bind-results">
                            {bindResults.map((option) => (
                              <button className="bind-option" key={option.id} onClick={() => pickBinding(option)} type="button">
                                <span className="mono" style={{ fontWeight: 600 }}>{option.materialCode}</span>
                                <span className="muted">{option.normalizedName}</span>
                                <span className="mono muted">{option.manufacturerPN}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {bindSearched && !bindSearching && bindResults.length === 0 && (
                          <span className="muted" style={{ fontSize: 11 }}>{t('bom.bindNoResult')}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
              {rows.length === 0 && <tr><td colSpan={canSplit ? 8 : 7} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('bom.noRows')}</td></tr>}
            </tbody>
          </table>
        </ResizableTable>
        </>
      )}
      {activeTab === 'raw' && pager}

      {/* ── 标准化 Tab ── */}
      {activeTab === 'normalized' && (
        <ResizableTable
          busy={pendingNavigation}
          className="bom-rows-table"
          storageKey="bom.detail.normalized"
          style={tableStyle}
        >
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{t('field.package')}</th>
                <th>{t('bom.col.layer')}</th>
                <th>{t('bom.col.candidates')}</th>
                <th>{t('status.confirmed')}</th>
                <th>{t('bom.col.normalized')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Fragment key={row.id}>
                  {layerGroupHeader(row) && (
                    <tr className="bom-layer-group" data-testid="bom-layer-group-head">
                      <td colSpan={6}>{layerGroupHeader(row)}</td>
                    </tr>
                  )}
                  <tr {...focusedRowAttrs(row.id)} data-row-no={row.rowNo}>
                    <td className="num">{row.rowNo}</td>
                    <td>{row.packageRaw || '—'}</td>
                    {/* 层：归出来的叫法（第 1 层），原文放在悬停提示里；认不出层号的照原文显示 */}
                    <td data-testid={`bom-row-layer-${row.rowNo}`} title={row.layer || undefined}>
                      {row.layerNos.length > 0 ? layerLabel(row.layerNos, locale, tr) : row.layer || '—'}
                    </td>
                    <td>{row.hasCandidates ? '✓' : '—'}</td>
                    <td>{row.hasReview ? '✓' : '—'}</td>
                    <td>
                      <details>
                        <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--brand)' }}>{t('bom.viewJson')}</summary>
                        <pre className="json-block">{stringify(row.normalizedData)}</pre>
                      </details>
                    </td>
                  </tr>
                </Fragment>
              ))}
              {rows.length === 0 && <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('bom.noData')}</td></tr>}
            </tbody>
          </table>
        </ResizableTable>
      )}
      {activeTab === 'normalized' && pager}

      {/* ── 候选料 Tab：按 BOM 行分组的紧凑表（一行一个候选）；行头给出该行的需求，便于与候选对照 ── */}
      {activeTab === 'candidates' && (
        <ResizableTable
          busy={pendingNavigation}
          className="bom-rows-table sticky-actions"
          storageKey="bom.detail.candidates"
          style={tableStyle}
        >
          <table>
            <thead>
              <tr>
                <th>{t('bom.cand.colRank')}</th>
                <th>{t('bom.cand.colMaterial')}</th>
                <th>{t('field.manufacturerPN')}</th>
                <th>{t('field.score')}</th>
                <th>{t('field.source')} / {t('field.reviewStatus')}</th>
                <th>{t('field.reason')}</th>
                <th style={{ whiteSpace: 'nowrap', width: '1%' }}>{t('field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {candidateGroups.map((group) => (
                <Fragment key={group.rowId}>
                  <tr
                    className={group.rowId === focusedRowId ? 'cand-group row-focused' : 'cand-group'}
                    id={group.rowId === focusedRowId ? `bom-row-${group.rowId}` : undefined}
                  >
                    <td colSpan={7}>
                      <div className="cand-group-cell">
                        <span className="mono" style={{ fontWeight: 650 }}>
                          {t('bom.cand.row').split('{n}').join(String(group.rowNo ?? '—'))}
                        </span>
                        {group.refdes && <span className="mono">{group.refdes}</span>}
                        {group.customerPartNumber && <span className="mono">{group.customerPartNumber}</span>}
                        <span className="cand-requirement" title={group.description}>
                          {group.description || '—'}
                        </span>
                        {group.packageRaw && <span className="mono">{group.packageRaw}</span>}
                        <span className="muted">{countText(locale, 'bom.cand.count', group.candidates.length)}</span>
                      </div>
                    </td>
                  </tr>
                  {group.candidates.map((candidate) => {
                    const meta = sourceMeta(candidate.matchSource)
                    return (
                      <tr className={`cand-row ${candidate.isSelected ? 'cand-row-selected' : ''}`} key={candidate.id}>
                        <td className="mono-num">#{candidate.rank}</td>
                        <td style={{ maxWidth: 240 }}>
                          {candidate.material?.id ? (
                            <Link className="mono" href={`/materials/${candidate.material.id}`} style={{ fontWeight: 600 }}>
                              {candidate.material.materialCode || t('bom.cand.unbound')}
                            </Link>
                          ) : (
                            <span className="mono">{candidate.material?.materialCode || t('bom.cand.unbound')}</span>
                          )}
                          <span className="muted cand-name" title={candidate.material?.normalizedName}>
                            {candidate.material?.normalizedName || ''}
                          </span>
                        </td>
                        <td className="mono" style={{ maxWidth: 160 }}>{candidate.material?.manufacturerPN || '—'}</td>
                        <td>
                          <div style={{ alignItems: 'center', display: 'flex', gap: 6 }}>
                            <strong className="mono-num">{candidate.score}</strong>
                            <span className="score-track" style={{ flex: '0 0 52px' }}>
                              <span style={{ width: `${Math.max(0, Math.min(100, candidate.score))}%` }} />
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ alignItems: 'center', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <span className={`source-chip ${meta.className}`}>{t(meta.key)}</span>
                            <span
                              className={`status ${confidenceTone[candidate.confidence]}`}
                              data-testid={`bom-confidence-${candidate.confidence}`}
                              title={(candidate.evidence || []).map((item) => evidenceText(item, locale)).join(' · ') || undefined}
                            >
                              {confidenceText(candidate.confidence, locale)}
                            </span>
                            <StatusBadge value={candidate.reviewStatus} />
                          </div>
                        </td>
                        <td className="muted" style={{ maxWidth: 240, whiteSpace: 'normal' }}>
                          <div
                            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            title={
                              (candidate.evidence || [])
                                .map((item) => (item.detail ? `${evidenceText(item, locale)}${labelColon(locale)}${item.detail}` : evidenceText(item, locale)))
                                .join(clauseSeparator(locale)) || candidate.reasonSummary
                            }
                          >
                            {candidate.reasonSummary || '—'}
                          </div>
                          {(candidate.evidence.length > 0 || summarizeBreakdown(candidate.scoreBreakdown, t).length > 0) && (
                            <details className="cand-detail">
                              <summary>{t('bom.cand.detail')}</summary>
                              <ul className="candidate-breakdown">
                                {candidate.evidence.map((item, idx) => (
                                  <li key={`ev-${idx}`}>
                                    <strong>{evidenceText(item, locale)}</strong>
                                    {item.detail ? ` · ${item.detail}` : ''}
                                  </li>
                                ))}
                                {summarizeBreakdown(candidate.scoreBreakdown, t).map((item) => (
                                  <li className="mono" key={item}>{item}</li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </td>
                        <td style={{ maxWidth: 'none', overflow: 'visible', whiteSpace: 'nowrap' }}>
                          <button
                            className="button sm primary"
                            disabled={busyKey !== null || candidate.reviewStatus === 'confirmed'}
                            onClick={() =>
                              submitReview(candidate.rowId, { action: 'confirm_candidate', candidateId: candidate.id }, `confirm:${candidate.id}`)
                            }
                            type="button"
                          >
                            {candidate.reviewStatus === 'confirmed' ? `✓ ${t('status.confirmed')}` : t('bom.cand.confirm')}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </Fragment>
              ))}
              {candidateGroups.length === 0 && (
                <tr>
                  <td className="muted" colSpan={7} style={{ padding: 24, textAlign: 'center' }}>
                    {t('bom.cand.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      )}
      {activeTab === 'candidates' && pager}

      {/* ── 人工确认 Tab ── */}
      {activeTab === 'reviews' && (
        <ResizableTable storageKey="bom.detail.reviews">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{t('field.action')}</th>
                <th>{t('bom.col.selectedMaterial')}</th>
                <th>{t('bom.col.reviewer')}</th>
                <th>{t('bom.col.comment')}</th>
                <th>{t('field.time')}</th>
              </tr>
            </thead>
            <tbody>
              {detail.reviews.map((review) => (
                <tr key={review.id}>
                  <td className="num">{review.rowNo || rowById.get(review.rowId)?.rowNo || '—'}</td>
                  <td><StatusBadge value={review.action} /></td>
                  <td className="mono">{review.selectedMaterial?.materialCode || review.selectedCandidateId || '—'}</td>
                  <td>{review.reviewedBy || '—'}</td>
                  <td>{review.comment || '—'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(review.reviewedAt, locale)}</td>
                </tr>
              ))}
              {detail.reviews.length === 0 && <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('bom.noReviews')}</td></tr>}
            </tbody>
          </table>
        </ResizableTable>
      )}

      {/* ── 时间线 Tab ── */}
      {activeTab === 'timeline' && <BomTimeline events={detail.timeline || []} />}

      {/* ── 操作审计 Tab ── */}
      {activeTab === 'audit' && detail.canReadAudit !== false && (
        <ResizableTable storageKey="bom.detail.audit">
          <table>
            <thead>
              <tr>
                <th>{t('field.time')}</th>
                <th>{t('field.module')}</th>
                <th>{t('field.action')}</th>
                <th>{t('field.target')}</th>
                <th>{t('field.actor')}</th>
              </tr>
            </thead>
            <tbody>
              {detail.auditLogs.map((log) => (
                <tr key={log.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(log.createdAt, locale)}</td>
                  <td>{log.module}</td>
                  <td className="mono">{log.action}</td>
                  <td className="mono" title={`${log.targetType}:${log.targetId}`}>{log.targetType}:{String(log.targetId).slice(0, 8)}…</td>
                  <td>{log.actor || '—'}</td>
                </tr>
              ))}
              {detail.auditLogs.length === 0 && <tr><td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('bom.noAudit')}</td></tr>}
            </tbody>
          </table>
        </ResizableTable>
      )}
    </>
  )
}
