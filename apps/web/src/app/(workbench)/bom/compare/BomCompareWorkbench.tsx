'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'

import { DiffNav, DiffSplitTable, diffCellNodes, useDiffKeys, useDiffNav, type DiffCellValue, type DiffColumn, type DiffRow, type DiffTone } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { translatorFor } from '@/i18n/language'
import { countText } from '@/i18n/dictionaries'
import { formatDateTime } from '@/lib/utils/datetime'
import { layerLabel, type BomCompareReport, type BomCompareRow, type BomMaterialDiffEntry, type ComparableBomOption, type CompareDecisionChoice, type CompareSessionView, type CarryOverWithReferencesResult, type VersionCarryReferences } from '@/modules/bom/client'
import type { CarryOverResult } from '@/modules/review/client'

import { CompareStartPanel } from './CompareStartPanel'
import { CompareSessionBar, CompareSessionHistory, rowKeyOf } from './CompareSessionParts'

// 沿用之后子 BOM 的引用没带过去的原因（清单第 192 节）：与导入任务详情用的是同一组说法（那里说的「新的 BOM」在这里就是新版）
const SUB_BOM_CARRY_REASON_TEXT = {
  noRow: 'job.d.subBomCarry.reason.noRow',
  ambiguous: 'job.d.subBomCarry.reason.ambiguous',
  alreadySet: 'job.d.subBomCarry.reason.alreadySet',
  locked: 'job.d.subBomCarry.reason.locked',
  missing: 'job.d.subBomCarry.reason.missing',
  customer: 'job.d.subBomCarry.reason.customer',
  cycle: 'job.d.subBomCarry.reason.cycle',
  tooDeep: 'job.d.subBomCarry.reason.tooDeep',
  other: 'job.d.subBomCarry.reason.other',
} as const

// 并排视图两侧的列：原始的七个字段
type SplitField = 'refdes' | 'customerPartNumber' | 'manufacturerPN' | 'description' | 'packageRaw' | 'qty' | 'layer'
const SPLIT_FIELDS: readonly SplitField[] = ['refdes', 'customerPartNumber', 'manufacturerPN', 'description', 'packageRaw', 'qty', 'layer']
const KIND_TONE: Record<BomCompareRow['kind'], string> = { unchanged: 'ok', refdes_moved: 'warn', changed: 'warn', added: 'ok', removed: 'danger' }

type Props = {
  boms: ComparableBomOption[]
  initialBaseId: string
  initialTargetId: string
  initialReport: BomCompareReport | null
  initialError: string
  canReview: boolean
  // 有「BOM：导出」权限点才显示「导出 Excel」
  canExport: boolean
  // 这一对版本进行中的对比记录（清单第 191 节）：没有就先不建，做第一处取舍时才建
  initialSession: CompareSessionView | null
}

const replace = (text: string, values: Record<string, string | number>) => {
  let out = text
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{${key}}`, String(value))
  return out
}

const refdesOf = (row: BomCompareRow['base'] | BomCompareRow['target']) => String(row?.refdes || '') || '—'
const descOf = (row: BomCompareRow['base'] | BomCompareRow['target']) => String(row?.description || '') || '—'
const pnOf = (row: BomCompareRow['base'] | BomCompareRow['target']) => String(row?.manufacturerPN || row?.customerPartNumber || '') || '—'
const qtyOf = (row: BomCompareRow['base'] | BomCompareRow['target']) => (row && row.qty !== null && row.qty !== undefined ? String(row.qty) : '—')

const decisionLabel = (row: BomCompareRow['base'], t: (key: string) => string) => {
  const action = row?.review?.action
  if (!action) return ''
  const key = `status.${action}`
  const label = t(key)
  const name = row?.review?.selectedMaterialCode || row?.review?.selectedMaterialName || ''
  return label === key ? action : name ? `${label} · ${name}` : label
}

// 物料视图：变化类型对应的标记颜色；位号太多时只列前一部分，完整的放在悬停提示里
const MATERIAL_TONE: Record<BomMaterialDiffEntry['kind'], string> = {
  added: 'ok',
  removed: 'danger',
  qty_increased: 'warn',
  qty_decreased: 'warn',
  refdes_changed: 'warn',
  unchanged: 'ok',
}
const MAX_REFDES_SHOWN = 40
const refdesText = (tokens: string[]) => (tokens.length > MAX_REFDES_SHOWN ? `${tokens.slice(0, MAX_REFDES_SHOWN).join(' ')} …` : tokens.join(' '))
const qtyText = (value: number | null | undefined) => (value === null || value === undefined ? '—' : String(value))
const signed = (value: number) => (value > 0 ? `+${value}` : String(value))

const MaterialCompareTable = ({
  entries,
  targetBomId,
  onlyDiff,
  query,
  t,
  locale,
}: {
  entries: BomMaterialDiffEntry[]
  targetBomId: string
  onlyDiff: boolean
  query: string
  t: (key: string) => string
  locale: Parameters<typeof countText>[0]
}) => {
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return entries.filter((entry) => {
      if (onlyDiff && entry.kind === 'unchanged') return false
      if (!needle) return true
      return [entry.materialCode, entry.materialName, entry.manufacturerPN, entry.customerPartNumber, entry.description].join(' ').toLowerCase().includes(needle)
    })
  }, [entries, onlyDiff, query])

  const swapLines = (swaps: BomMaterialDiffEntry['replaces'], template: string) =>
    swaps.map((swap) => replace(t(template), { name: swap.code || swap.manufacturerPN || '—', refdes: swap.refdes }))

  return (
    <ResizableTable storageKey="bom.compare.materials">
      <table data-testid="cmp-mat-table">
        <thead>
          <tr>
            <th>{t('cmp.col.kind')}</th>
            <th>{t('cmp.mat.col.material')}</th>
            <th>{t('cmp.field.manufacturerPN')}</th>
            <th>{t('cmp.field.description')}</th>
            <th>{t('cmp.mat.col.baseQty')}</th>
            <th>{t('cmp.mat.col.targetQty')}</th>
            <th>{t('cmp.mat.col.delta')}</th>
            <th>{t('cmp.mat.col.refdes')}</th>
            <th>{t('cmp.mat.col.swap')}</th>
            <th>{t('cmp.mat.col.targetRows')}</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map((entry) => {
            const source = entry.base?.source === 'review' || entry.target?.source === 'review' ? 'review' : entry.base?.source === 'auto' || entry.target?.source === 'auto' ? 'auto' : ''
            const shownRefdes = entry.target?.refdes ?? entry.base?.refdes ?? []
            const firstRefdes = shownRefdes[0] ?? ''
            return (
              <tr data-kind={entry.kind} data-testid={`cmp-mat-row-${entry.key}`} key={entry.key}>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <span className={`status ${MATERIAL_TONE[entry.kind]}`}>{t(`cmp.mat.kind.${entry.kind}`)}</span>
                </td>
                <td style={{ maxWidth: 240 }} title={entry.materialName || undefined}>
                  <span className="mono">{entry.matched ? entry.materialCode || t('cmp.mat.unmatched') : t('cmp.mat.unmatched')}</span>
                  {entry.materialName && <span className="muted"> {entry.materialName}</span>}
                  {source && (
                    <span className={`status ${source === 'review' ? 'ok' : 'warn'}`} style={{ marginLeft: 6 }}>
                      {t(source === 'review' ? 'cmp.mat.source.review' : 'cmp.mat.source.auto')}
                    </span>
                  )}
                </td>
                <td className="mono" style={{ maxWidth: 200 }} title={[entry.manufacturerPN, entry.customerPartNumber].filter(Boolean).join(' / ')}>
                  {entry.manufacturerPN || entry.customerPartNumber || '—'}
                </td>
                <td style={{ maxWidth: 280 }} title={[entry.description, entry.packageRaw].filter(Boolean).join(' · ')}>
                  {entry.description || '—'}
                </td>
                <td className="mono-num" title={entry.base?.incompleteQty ? t('cmp.mat.incompleteQty') : undefined}>{qtyText(entry.base?.qty)}</td>
                <td className="mono-num" title={entry.target?.incompleteQty ? t('cmp.mat.incompleteQty') : undefined}>{qtyText(entry.target?.qty)}</td>
                <td className="mono-num">{entry.qtyDelta === null ? '—' : signed(entry.qtyDelta)}</td>
                <td className="mono" style={{ maxWidth: 340 }} title={refdesText(shownRefdes)}>
                  {countText(locale, 'cmp.mat.refdesCount', shownRefdes.length)}
                  {entry.addedRefdes.length > 0 && <span className="status ok" style={{ marginLeft: 6 }}>+{refdesText(entry.addedRefdes)}</span>}
                  {entry.removedRefdes.length > 0 && <span className="status danger" style={{ marginLeft: 6 }}>-{refdesText(entry.removedRefdes)}</span>}
                </td>
                <td style={{ maxWidth: 320 }}>
                  {entry.replaces.length === 0 && entry.replacedBy.length === 0 ? (
                    <span className="muted">—</span>
                  ) : (
                    <ul style={{ margin: 0, paddingLeft: 16 }}>
                      {swapLines(entry.replaces, 'cmp.mat.replaces').map((line, index) => (
                        <li key={`replaces-${index}`}>{line}</li>
                      ))}
                      {swapLines(entry.replacedBy, 'cmp.mat.replacedBy').map((line, index) => (
                        <li key={`replacedBy-${index}`}>{line}</li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>
                  {entry.base?.rowNos.length ? entry.base.rowNos.join(', ') : '—'} →{' '}
                  {entry.target ? (
                    <>
                      {entry.target.rowNos.join(', ')}
                      <Link className="muted" href={`/bom/${targetBomId}?q=${encodeURIComponent(firstRefdes)}`} style={{ marginLeft: 6 }}>
                        {t('field.detail')}
                      </Link>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            )
          })}
          {filtered.length === 0 && (
            <tr>
              <td className="muted" colSpan={10} style={{ padding: 24, textAlign: 'center' }}>
                {entries.length === 0 ? t('rq.empty') : t('cmp.mat.empty')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ResizableTable>
  )
}

export const BomCompareWorkbench = ({ boms, initialBaseId, initialTargetId, initialReport, initialError, canReview, canExport, initialSession }: Props) => {
  const t = useT()
  const locale = useLocale()
  // 带占位符的词条经它取（层的叫法「第 1 层」）
  const tr = translatorFor(locale)
  const router = useRouter()
  const [baseId, setBaseId] = useState(initialBaseId)
  const [targetId, setTargetId] = useState(initialTargetId)
  const [report, setReport] = useState<BomCompareReport | null>(initialReport)
  const [error, setError] = useState(initialError)
  const [busy, setBusy] = useState(false)
  const [onlyDiff, setOnlyDiff] = useState(true)
  const [onlyCarryable, setOnlyCarryable] = useState(false)
  const [includeMoved, setIncludeMoved] = useState(false)
  const [notice, setNotice] = useState('')
  const [carrying, setCarrying] = useState(false)
  // 沿用之后子 BOM 的引用带得怎么样（清单第 192 节）：只在真带了、有没带过去的、或出了意外时提一句
  const [refNote, setRefNote] = useState<VersionCarryReferences | null>(null)
  const noteReferences = (refs: VersionCarryReferences | undefined | null) =>
    setRefNote(refs && (refs.failed || refs.carried.length > 0 || refs.notCarried.length > 0) ? refs : null)
  // 对比记录与逐行的取舍（清单第 191 节）：每一处差异由人定「保留原始」还是「确认更改」，定过的行可以撤销，都定了可以定稿。
  // 以服务端给的为准（换了版本、地址栏点了名时它跟着换）；刚做完一处取舍、服务端还没换的这一会儿用本地的那一份，
  // 服务端送来新的（initialSession 换了一个对象）就自然作废
  const [sessionOverride, setSessionOverride] = useState<{ source: CompareSessionView | null; value: CompareSessionView | null } | null>(null)
  const session = sessionOverride && sessionOverride.source === initialSession ? sessionOverride.value : initialSession
  const setSession = (value: CompareSessionView | null) => setSessionOverride({ source: initialSession, value })
  const [onlyUndecided, setOnlyUndecided] = useState(false)
  // 按层看（清单第 193 节）：'' 是全部，层号或 'none' 是只看那些行。在这一页的浏览器里筛，六个数字跟着层走
  const [layerFilter, setLayerFilter] = useState('')
  // 正在取舍的那一行（行标识）；撤销与定稿时记 undo / finalize
  const [deciding, setDeciding] = useState('')
  // 三个视图：并排（清单第 188 节，默认）、逐行（原有）、按物料（第 187 节）；并排与逐行共用一组筛选
  const [view, setView] = useState<'split' | 'rows' | 'materials'>('split')
  const [matOnlyDiff, setMatOnlyDiff] = useState(true)
  const [matQuery, setMatQuery] = useState('')
  // 并排视图每侧默认五个字段（两张表收得进一屏）；勾「全部字段」再加上客户料号与贴片面
  const [allFields, setAllFields] = useState(false)
  const [exporting, setExporting] = useState(false)

  // 这一对版本的对比记录：换了版本就跟着换。取不到按没有处理（对比本身不依赖它）
  const fetchSession = async (nextBase: string, nextTarget: string): Promise<CompareSessionView | null> => {
    const params = new URLSearchParams({ base: nextBase, target: nextTarget })
    const res = await fetch(`/api/bom/compare/sessions?${params.toString()}`)
    const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView | null; message?: string }
    return res.ok ? (data.session ?? null) : null
  }

  // 记录一旦有了（做过第一处取舍、或从对比记录的列表点进来）就把它的编号留在地址栏：刷新之后打开的还是这一条，定稿的也是
  const runCompare = async (nextBase: string, nextTarget: string, options: { keepSession?: boolean; sessionId?: string | null } = {}) => {
    // 两个下拉跟着这次对比的版本走：从起始面板的版本对进来时它们原本是空的，地址栏换了而下拉还停在「请选择」
    setBaseId(nextBase)
    setTargetId(nextTarget)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const params = new URLSearchParams({ base: nextBase, target: nextTarget })
      if (options.sessionId) params.set('session', options.sessionId)
      const [reportOutcome, sessionOutcome] = await Promise.all([
        fetch(`/api/bom/compare?${params.toString()}`).then(async (res) => ({ res, data: (await res.json().catch(() => ({}))) as { report?: BomCompareReport; message?: string } })),
        options.keepSession ? Promise.resolve(null) : fetchSession(nextBase, nextTarget),
      ])
      if (!reportOutcome.res.ok || !reportOutcome.data.report) throw new Error(reportOutcome.data.message || `HTTP ${reportOutcome.res.status}`)
      setReport(reportOutcome.data.report)
      if (sessionOutcome !== null) setSession(sessionOutcome)
      router.replace(`/bom/compare?${params.toString()}`)
    } catch (err) {
      setReport(null)
      setError(err instanceof Error ? err.message : t('cmp.failed'))
    } finally {
      setBusy(false)
    }
  }

  const submitCompare = (event: React.FormEvent) => {
    event.preventDefault()
    if (baseId && targetId) runCompare(baseId, targetId)
  }

  const swap = () => {
    const prevBase = baseId
    setBaseId(targetId)
    setTargetId(prevBase)
    if (prevBase && targetId) runCompare(targetId, prevBase)
  }

  // 导出 Excel：入队后每 1.5 秒问一次任务状态（最多等两分钟），文件好了就从对象存储下载
  const exportExcel = async () => {
    if (!report || exporting) return
    setExporting(true)
    setNotice(t('cmp.export.queued'))
    setError('')
    try {
      const res = await fetch('/api/bom/compare/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: report.base.id, target: report.target.id, locale }),
      })
      const data = (await res.json().catch(() => ({}))) as { exportJobId?: string; message?: string }
      if (!res.ok || !data.exportJobId) throw new Error(data.message || `HTTP ${res.status}`)
      let storedFileId = ''
      for (let attempt = 0; attempt < 80 && !storedFileId; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        const poll = await fetch(`/api/bom/compare/export?jobId=${encodeURIComponent(data.exportJobId)}`)
        const state = (await poll.json().catch(() => ({}))) as { state?: string; result?: { storedFileId?: string } | null; failedReason?: string; message?: string }
        if (!poll.ok) throw new Error(state.message || `HTTP ${poll.status}`)
        if (state.state === 'failed') throw new Error(state.failedReason || t('cmp.export.failed'))
        if (state.state === 'completed' && state.result?.storedFileId) storedFileId = state.result.storedFileId
      }
      if (!storedFileId) throw new Error(t('cmp.export.timeout'))
      setNotice('')
      const link = document.createElement('a')
      link.href = `/api/stored-files/${storedFileId}/download`
      link.download = ''
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (err) {
      setNotice('')
      setError(err instanceof Error ? err.message : t('cmp.export.failed'))
    } finally {
      setExporting(false)
    }
  }

  const eligibleUnchanged = report?.rows.filter((row) => row.canCarryOver) ?? []
  const eligibleMoved = report?.rows.filter((row) => row.canCarryOverIfMoved) ?? []
  const carryCount = includeMoved ? eligibleUnchanged.length + eligibleMoved.length : eligibleUnchanged.length

  // 贴装层（清单第 193 节）：两版里任一版把这一行写在哪个层上，这一行就算在那个层里（层号是服务端按核心包的认法归好的）。
  // 每个层多少行按整份对比算，不受别的筛选影响；换了版本对、新的对比里没有这一层时，按层筛选自动失效
  const layerChips = useMemo(() => {
    if (!report) return []
    const counts = new Map<number, number>()
    let unlabelled = 0
    for (const row of report.rows) {
      if (row.layerNos.length === 0) unlabelled += 1
      for (const layerNo of row.layerNos) counts.set(layerNo, (counts.get(layerNo) ?? 0) + 1)
    }
    // 两版里一行层都没有时不出这一条：全是「未标层」时它和「全部」没有区别（v2.22.0 在没有层的 BOM 上也出过）
    if (counts.size === 0) return []
    return [
      ...[...counts].sort((a, b) => a[0] - b[0]).map(([layerNo, count]) => ({ key: String(layerNo), layerNos: [layerNo], count })),
      ...(unlabelled > 0 ? [{ key: 'none', layerNos: [], count: unlabelled }] : []),
    ]
  }, [report])
  const activeLayer = layerChips.some((chip) => chip.key === layerFilter) ? layerFilter : ''

  const filteredRows = useMemo(() => {
    if (!report) return []
    return report.rows.filter((row) => {
      if (onlyDiff && row.kind === 'unchanged') return false
      if (onlyCarryable && !row.canCarryOver && !row.canCarryOverIfMoved) return false
      const decision = session?.decisions[rowKeyOf(row)]
      if (onlyUndecided && decision && decision.choice !== 'revert') return false
      if (activeLayer && (activeLayer === 'none' ? row.layerNos.length > 0 : !row.layerNos.includes(Number(activeLayer)))) return false
      return true
    })
  }, [report, onlyDiff, onlyCarryable, onlyUndecided, session, activeLayer])

  // 对比记录（清单第 191 节）：有进行中的记录就用它，没有就建一条（看对比不建记录，做第一处取舍才建）
  const ensureSession = async (): Promise<CompareSessionView | null> => {
    if (session && session.status === 'open' && session.canDecide) return session
    if (!report) return null
    const res = await fetch('/api/bom/compare/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'version', baseBomId: report.base.id, targetBomId: report.target.id }),
    })
    const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView; message?: string }
    if (!res.ok || !data.session) throw new Error(data.message || `HTTP ${res.status}`)
    setSession(data.session)
    return data.session
  }

  // 整批沿用之后把沿用过的行补记进记录（结论是沿用服务写的，这里只记一笔）。建不成记录不影响已经沿用好的结论，只是这一批不记
  const recordCarry = async (result: CarryOverResult, sessionId: string | null) => {
    if (!report || !sessionId || result.carriedRowIds.length === 0) return
    try {
      const res = await fetch(`/api/bom/compare/sessions/${sessionId}/decisions/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rowKeys: result.carriedRowIds, choice: 'keep', origin: 'carry', reviewBatchId: result.batchId }),
      })
      const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView }
      if (res.ok && data.session) setSession(data.session)
    } catch {
      // 记录补不上不影响已经沿用好的结论
    }
  }

  const carryOver = async () => {
    if (!report || !canReview || carryCount === 0) return
    const confirmed = window.confirm(countText(locale, 'cmp.carry.confirm', carryCount))
    if (!confirmed) return
    setCarrying(true)
    setNotice('')
    setError('')
    setRefNote(null)
    try {
      // 沿用是这一页上的一处取舍：先拿到对比记录（没有就建）。建不成照样沿用，只是不记
      const record = await ensureSession().catch(() => null)
      const res = await fetch(`/api/bom/${report.target.id}/carry-over`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseBomId: report.base.id, includeRefdesMoved: includeMoved }),
      })
      const data = (await res.json().catch(() => ({}))) as { carryOver?: CarryOverWithReferencesResult; message?: string }
      if (!res.ok || !data.carryOver) throw new Error(data.message || `HTTP ${res.status}`)
      const result = data.carryOver
      setNotice(replace(t('cmp.carry.done'), { carried: result.carriedCount, skipped: result.skippedCount, open: result.openRows }))
      await recordCarry(result, record?.id ?? null)
      await runCompare(report.base.id, report.target.id, { keepSession: true, sessionId: record?.id ?? null })
      setNotice(replace(t('cmp.carry.done'), { carried: result.carriedCount, skipped: result.skippedCount, open: result.openRows }))
      noteReferences(result.subBomReferences)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('cmp.carry.failed'))
    } finally {
      setCarrying(false)
    }
  }

  const summary = report?.summary
  const materialSummary = report?.materials.summary

  // 并排视图里沿用这一行的旧版结论（未变化的行；位号移动与变更的行走「保留原始」）：整批沿用之外，每一行也能单独沿用
  const carryOne = async (targetRowId: string) => {
    if (!report || !canReview || carrying) return
    setCarrying(true)
    setNotice('')
    setError('')
    setRefNote(null)
    try {
      const record = await ensureSession().catch(() => null)
      const res = await fetch(`/api/bom/${report.target.id}/carry-over`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseBomId: report.base.id, rowIds: [targetRowId], includeRefdesMoved: true }),
      })
      const data = (await res.json().catch(() => ({}))) as { carryOver?: CarryOverWithReferencesResult; message?: string }
      if (!res.ok || !data.carryOver) throw new Error(data.message || `HTTP ${res.status}`)
      const result = data.carryOver
      await recordCarry(result, record?.id ?? null)
      await runCompare(report.base.id, report.target.id, { keepSession: true, sessionId: record?.id ?? null })
      setNotice(replace(t('cmp.carry.done'), { carried: result.carriedCount, skipped: result.skippedCount, open: result.openRows }))
      noteReferences(result.subBomReferences)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('cmp.carry.failed'))
    } finally {
      setCarrying(false)
    }
  }

  // 一处取舍：保留原始（keep）或确认更改（accept）。结论由服务端经复核入口写，这里只发取舍
  const decide = async (row: BomCompareRow, choice: CompareDecisionChoice) => {
    if (!report || !canReview || deciding) return
    const key = rowKeyOf(row)
    setDeciding(key)
    setError('')
    setNotice('')
    setRefNote(null)
    try {
      const current = await ensureSession()
      if (!current) return
      const res = await fetch(`/api/bom/compare/sessions/${current.id}/decisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rowKey: key, choice }),
      })
      // 「保留原始」是沿用旧版这一行的结论：旧版这一行引用的子 BOM 也一起带过来，带得怎么样跟在记录后面回来
      const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView & { subBomReferences?: VersionCarryReferences }; message?: string }
      if (!res.ok || !data.session) throw new Error(data.message || `HTTP ${res.status}`)
      setSession(data.session)
      await runCompare(report.base.id, report.target.id, { keepSession: true, sessionId: current.id })
      setSession(data.session)
      noteReferences(data.session.subBomReferences)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rw.actionFailed'))
      return false
    } finally {
      setDeciding('')
    }
  }

  // 撤销一处取舍：追加一条「撤销」，这一行的结论没被动过的话一起重新打开
  const revert = async (decisionId: string) => {
    if (!report || !session || deciding) return
    setDeciding('undo')
    setError('')
    try {
      const res = await fetch(`/api/bom/compare/sessions/${session.id}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decisionId }),
      })
      const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView; message?: string }
      if (!res.ok || !data.session) throw new Error(data.message || `HTTP ${res.status}`)
      setSession(data.session)
      await runCompare(report.base.id, report.target.id, { keepSession: true, sessionId: session.id })
      setSession(data.session)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rw.actionFailed'))
    } finally {
      setDeciding('')
    }
  }

  const finalize = async () => {
    if (!report || !session || deciding) return
    if (!window.confirm(t('cs.finalizeConfirm'))) return
    setDeciding('finalize')
    setError('')
    try {
      const res = await fetch(`/api/bom/compare/sessions/${session.id}/finalize`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { session?: CompareSessionView; message?: string }
      if (!res.ok || !data.session) throw new Error(data.message || `HTTP ${res.status}`)
      setSession(data.session)
      setNotice(t('cs.finalized'))
      // 定稿的记录只读：编号写进地址栏，刷新之后打开的还是这一条（不带编号的话页面找的是进行中的那一条）
      const params = new URLSearchParams({ base: report.base.id, target: report.target.id, session: data.session.id })
      window.history.replaceState(null, '', `/bom/compare?${params.toString()}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rw.actionFailed'))
    } finally {
      setDeciding('')
    }
  }

  // 取舍记录里一行的叫法：位号与料号（新版有就按新版，被删除的行按旧版）。行标识本身是人看不懂的编号
  const rowLabels = useMemo(() => {
    const labels = new Map<string, string>()
    for (const row of report?.rows ?? []) {
      const side = row.target ?? row.base
      if (!side) continue
      const refdes = String(side.refdes || '')
      const part = String(side.manufacturerPN || side.customerPartNumber || '')
      labels.set(rowKeyOf(row), [refdes, part].filter(Boolean).join(' · '))
    }
    return labels
  }, [report])

  // 一处差异的取舍按钮（清单第 191 节）：保留原始 / 确认更改，定了的可以撤销；没有权限或记录已定稿时只显示结果。
  // 还没有记录时照样能取舍：做第一处取舍时建
  const writable = canReview && (session === null || (session.status === 'open' && session.canDecide === true))
  const inFlight = deciding !== ''
  const decisionButtons = (row: BomCompareRow) => {
    const key = rowKeyOf(row)
    const current = session?.decisions[key]
    const choice = current && current.choice !== 'revert' ? current.choice : ''
    return (
      <>
        {choice ? (
          <span className={`status ${choice === 'keep' ? 'info' : 'ok'}`} data-testid={`cs-choice-${key}`}>
            {t(choice === 'keep' ? 'cs.keep' : 'cs.accept')}
          </span>
        ) : (
          <span className="status warn" data-testid={`cs-choice-${key}`}>
            {t('cs.undecidedShort')}
          </span>
        )}
        {writable && (
          <>
            <button
              className={`button sm ${choice === 'keep' ? 'primary' : ''}`}
              data-testid={`cs-keep-${key}`}
              disabled={inFlight}
              onClick={() => void decide(row, 'keep').then((ok) => (ok ? nav.move(1) : undefined))}
              title={row.kind === 'added' ? t('cs.keepTitleAdded') : t('cs.keepTitle')}
              type="button"
            >
              {t('cs.keep')}
            </button>
            <button
              className={`button sm ${choice === 'accept' ? 'primary' : ''}`}
              data-testid={`cs-accept-${key}`}
              disabled={inFlight}
              onClick={() => void decide(row, 'accept').then((ok) => (ok ? nav.move(1) : undefined))}
              title={t('cs.acceptTitle')}
              type="button"
            >
              {t('cs.accept')}
            </button>
            {choice && current && (
              <button className="button sm" data-testid={`cs-revert-${key}`} disabled={inFlight} onClick={() => void revert(current.id)} title={t('cs.revert')} type="button">
                ↺
              </button>
            )}
          </>
        )}
      </>
    )
  }

  // 并排视图：左旧右新，换了值的格子左侧偏红、右侧偏绿（格子里面变了的那几个词再单独标出来）；新增行只有右侧（绿），删除行只有左侧（红）
  const splitFields: readonly SplitField[] = allFields
    ? ['refdes', 'customerPartNumber', 'manufacturerPN', 'description', 'packageRaw', 'layer', 'qty']
    : ['refdes', 'manufacturerPN', 'description', 'packageRaw', 'qty']
  const splitColumns: DiffColumn[] = splitFields.map((key) => ({
    key,
    label: t(`cmp.field.${key}`),
    mono: key === 'customerPartNumber' || key === 'manufacturerPN',
    num: key === 'qty',
    clamp: key === 'description' ? 200 : undefined,
  }))
  const splitCell = (side: BomCompareRow['base'] | BomCompareRow['target'], key: SplitField): string => {
    if (!side) return ''
    const value = side[key]
    return value === null || value === undefined ? '' : String(value)
  }
  // 并排视图的当前行（「上一处 / 下一处」与键盘走到的那一行；没用过的时候没有）
  const nav = useDiffNav(filteredRows.map((row, index) => `${row.kind}-${row.target?.rowId || row.base?.rowId || index}`))
  const currentRow = nav.index === null ? undefined : filteredRows[nav.index]
  const splitRows: DiffRow[] = filteredRows.map((row, index) => {
    const cellsOf = (side: BomCompareRow['base'] | BomCompareRow['target']) => Object.fromEntries(SPLIT_FIELDS.map((key) => [key, splitCell(side, key)])) as Record<string, DiffCellValue>
    const leftCells = cellsOf(row.base)
    const rightCells = cellsOf(row.target)
    const leftTones: Record<string, DiffTone> = {}
    const rightTones: Record<string, DiffTone> = {}
    if (row.kind === 'added') {
      for (const key of SPLIT_FIELDS) rightTones[key] = 'added'
    } else if (row.kind === 'removed') {
      for (const key of SPLIT_FIELDS) leftTones[key] = 'removed'
    } else if (row.kind !== 'unchanged') {
      for (const change of row.changes) {
        leftTones[change.field] = 'removed'
        rightTones[change.field] = 'added'
        const nodes = diffCellNodes(change.before, change.after)
        leftCells[change.field as SplitField] = nodes.left
        rightCells[change.field as SplitField] = nodes.right
      }
    }
    const targetRowId = row.target?.rowId ?? ''
    // 未变化的行可以单独沿用旧版的结论；其余几类差异走「保留原始 / 确认更改」（位号移动的行保留原始就是沿用）
    const canCarryThis = row.kind === 'unchanged' && canReview && Boolean(targetRowId) && row.canCarryOver
    return {
      key: `${row.kind}-${targetRowId || row.base?.rowId || index}`,
      kind: row.kind,
      left: { line: row.base?.rowNo ?? '', mark: row.kind === 'removed' ? '-' : undefined, cells: leftCells, tones: leftTones },
      right: { line: row.target?.rowNo ?? '', mark: row.kind === 'added' ? '+' : undefined, cells: rightCells, tones: rightTones },
      actions: (
        <>
          <span className={`status ${KIND_TONE[row.kind]}`}>{t(`cmp.kind.${row.kind}`)}</span>
          {row.kind === 'unchanged' ? (
            canCarryThis && (
              <button className="button sm" data-testid={`cmp-carry-row-${targetRowId}`} disabled={carrying} onClick={() => void carryOne(targetRowId)} type="button">
                {t('cmp.carry.row')}
              </button>
            )
          ) : (
            decisionButtons(row)
          )}
          {row.target && (
            <Link className="button sm" href={`/review/${report?.target.id}?row=${targetRowId}`}>
              {t('cmp.split.reviewRow')}
            </Link>
          )}
        </>
      ),
    }
  })
  // 并排视图的键盘：↑↓ 走到上一处 / 下一处，c 沿用未变化的当前这一行之后走到下一行，y 确认更改、n 保留原始（有差异的行）之后走到下一行，
  // Enter 打开它的复核页（焦点在输入框里时不响应）
  const currentTargetRowId = currentRow?.target?.rowId ?? ''
  const canCarryCurrent = Boolean(currentRow) && currentRow?.kind === 'unchanged' && canReview && Boolean(currentTargetRowId) && currentRow?.canCarryOver === true
  const canDecideCurrent = Boolean(currentRow) && currentRow?.kind !== 'unchanged' && writable && !inFlight
  useDiffKeys((key, event) => {
    if (view !== 'split') return
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (filteredRows.length === 0) return
      event.preventDefault()
      nav.move(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (!currentRow) return
    if (key === 'c' && canCarryCurrent && !carrying) void carryOne(currentTargetRowId).then(() => nav.move(1))
    else if (key === 'y' && canDecideCurrent) void decide(currentRow, 'accept').then((ok) => (ok ? nav.move(1) : undefined))
    else if (key === 'n' && canDecideCurrent) void decide(currentRow, 'keep').then((ok) => (ok ? nav.move(1) : undefined))
    else if (key === 'Enter' && currentTargetRowId) router.push(`/review/${report?.target.id}?row=${currentTargetRowId}`)
  })
  const optionLabel = (item: ComparableBomOption) => {
    const stamp = item.createdAt ? formatDateTime(item.createdAt, locale) : ''
    const project = item.projectName ? ` · ${item.projectName}` : ''
    return `${item.versionLabel}${project} · ${countText(locale, 'cmp.optionRows', item.rowCount)} · ${stamp}`
  }

  // 按层看的时候六个数字按这一层的行重算（只按层，不看别的筛选——与不按层看时用整份的数字是同一个口径）；
  // 「可沿用结论」的按钮仍是整份 BOM 的，不跟着层走
  const layerRows =
    activeLayer && report
      ? report.rows.filter((row) => (activeLayer === 'none' ? row.layerNos.length === 0 : row.layerNos.includes(Number(activeLayer))))
      : []
  const countKind = (kind: BomCompareRow['kind']) => layerRows.filter((row) => row.kind === kind).length
  const kpis = summary
    ? [
        { label: t('cmp.kind.unchanged'), value: activeLayer ? countKind('unchanged') : summary.unchanged },
        { label: t('cmp.kind.refdes_moved'), value: activeLayer ? countKind('refdes_moved') : summary.refdesMoved },
        { label: t('cmp.kind.changed'), value: activeLayer ? countKind('changed') : summary.changed },
        { label: t('cmp.kind.added'), value: activeLayer ? countKind('added') : summary.added },
        { label: t('cmp.kind.removed'), value: activeLayer ? countKind('removed') : summary.removed },
        {
          label: t('cmp.kpi.carryable'),
          value: activeLayer ? layerRows.filter((row) => row.canCarryOver || row.canCarryOverIfMoved).length : summary.carryEligibleUnchanged + summary.carryEligibleMoved,
        },
      ]
    : []
  const materialKpis = materialSummary
    ? [
        { label: t('cmp.mat.kpi.count'), value: `${materialSummary.baseMaterials} → ${materialSummary.targetMaterials}` },
        { label: t('cmp.mat.kind.added'), value: materialSummary.added },
        { label: t('cmp.mat.kind.removed'), value: materialSummary.removed },
        { label: t('cmp.mat.kind.qty_increased'), value: materialSummary.qtyIncreased },
        { label: t('cmp.mat.kind.qty_decreased'), value: materialSummary.qtyDecreased },
        { label: t('cmp.mat.kind.refdes_changed'), value: materialSummary.refdesChanged },
        { label: t('cmp.mat.kpi.swaps'), value: materialSummary.swaps },
      ]
    : []

  return (
    <>
      <form className="panel form-grid" data-testid="bom-compare-form" onSubmit={submitCompare}>
        <div className="field">
          <label htmlFor="cmp-base">{t('cmp.base')}</label>
          <select data-testid="cmp-base" id="cmp-base" name="base" onChange={(event) => setBaseId(event.target.value)} value={baseId}>
            <option value="">{t('cmp.pickShort')}</option>
            {boms.map((item) => (
              <option key={item.id} value={item.id}>
                {optionLabel(item)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cmp-target">{t('cmp.target')}</label>
          <select data-testid="cmp-target" id="cmp-target" name="target" onChange={(event) => setTargetId(event.target.value)} value={targetId}>
            <option value="">{t('cmp.pickShort')}</option>
            {boms.map((item) => (
              <option key={item.id} value={item.id}>
                {optionLabel(item)}
              </option>
            ))}
          </select>
        </div>
        <div className="form-actions" style={{ alignItems: 'flex-end', display: 'flex', gap: 8 }}>
          <button className="primary" data-testid="cmp-run" disabled={busy || !baseId || !targetId || baseId === targetId} type="submit">
            {busy ? t('common.busy') : t('cmp.run')}
          </button>
          <button data-testid="cmp-swap" disabled={busy || !baseId || !targetId} onClick={swap} type="button">
            {t('cmp.swap')}
          </button>
        </div>
        {/* 选版本的那句话写在表单底下：放进下拉的占位里的话，下拉只有 320 宽（手机上更窄），会被截成省略号 */}
        <p className="muted form-hint" data-testid="cmp-pick-hint">
          {t('cmp.pickPrompt')}
        </p>
      </form>

      {error && (
        <p className="status danger" role="alert" style={{ display: 'block', marginBottom: 12 }}>
          {error}
        </p>
      )}
      {/* 沿用结论时被沿用那一行引用的子 BOM 一起带过来（清单第 192 节）：带过去几行、哪几行没带过去与原因；出了意外时结论已经沿用好。
          与上面的提示放在同一个播报区里，读屏软件念一次 */}
      {(notice || refNote) && (
        <div role="status">
          {notice && (
            <p className="status ok" style={{ display: 'block', marginBottom: 12 }}>
              {notice}
            </p>
          )}
          {refNote && (
            <div
              className={`status ${refNote.failed || refNote.notCarried.length > 0 ? 'warn' : 'ok'}`}
              data-testid="cmp-carry-refs"
              style={{ display: 'block', marginBottom: 12 }}
            >
              {refNote.failed ? (
                <p style={{ margin: 0 }}>{t('cmp.carry.refs.failed')}</p>
              ) : (
                <>
                  {refNote.carried.length > 0 && <p style={{ margin: 0 }}>{replace(t('cmp.carry.refs.done'), { carried: refNote.carried.length })}</p>}
                  {refNote.notCarried.length > 0 && (
                    <>
                      <p style={{ margin: refNote.carried.length > 0 ? '6px 0 0' : 0 }}>{replace(t('cmp.carry.refs.skipped'), { skipped: refNote.notCarried.length })}</p>
                      <ul data-testid="cmp-carry-refs-skipped" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                        {refNote.notCarried.map((item) => (
                          <li key={`${item.rowId}:${item.rowNo}:${item.sheet}`}>
                            {replace(t(item.sheet ? 'cmp.carry.refs.sheetRow' : 'cmp.carry.refs.row'), {
                              row: item.rowNo,
                              sheet: item.sheet,
                              reason: t(SUB_BOM_CARRY_REASON_TEXT[item.reason]),
                            })}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {!report && !error && <CompareStartPanel boms={boms} onCompare={runCompare} />}

      {report && summary && materialSummary && (
        <>
          {/* 对比记录（清单第 191 节）：进度、没定的处数与定稿；做第一处取舍时自动建记录 */}
          <CompareSessionBar
            busy={deciding === 'finalize'}
            onFinalize={() => void finalize()}
            onRestart={() => setSession(null)}
            restartHref={`/bom/compare?base=${encodeURIComponent(report.base.id)}&target=${encodeURIComponent(report.target.id)}`}
            session={session}
          />

          <div className="filter-bar" style={{ marginBottom: 12 }}>
            <div aria-label={t('page.bomCompare.title')} role="tablist" style={{ display: 'flex', gap: 4 }}>
              <button aria-selected={view === 'split'} className={view === 'split' ? 'primary' : ''} data-testid="cmp-view-split" onClick={() => setView('split')} role="tab" type="button">
                {t('cmp.view.split')}
              </button>
              <button aria-selected={view === 'rows'} className={view === 'rows' ? 'primary' : ''} data-testid="cmp-view-rows" onClick={() => setView('rows')} role="tab" type="button">
                {t('cmp.view.rows')}
              </button>
              <button aria-selected={view === 'materials'} className={view === 'materials' ? 'primary' : ''} data-testid="cmp-view-materials" onClick={() => setView('materials')} role="tab" type="button">
                {t('cmp.view.materials')}
              </button>
            </div>
            {canExport && (
              <button data-testid="cmp-export" disabled={exporting} onClick={exportExcel} style={{ marginLeft: 'auto' }} type="button">
                {exporting ? t('common.busy') : t('cmp.export.btn')}
              </button>
            )}
          </div>

          {view === 'materials' && (
            <>
              <div className="metric-grid" style={{ marginBottom: 14 }}>
                {materialKpis.map((kpi) => (
                  <div className="card" key={kpi.label}>
                    <span className="muted">{kpi.label}</span>
                    <div className="metric-value mono-num">{kpi.value}</div>
                  </div>
                ))}
              </div>

              <div className="filter-bar" style={{ alignItems: 'center', marginBottom: 12 }}>
                <label className="inline-check">
                  <input checked={matOnlyDiff} data-testid="cmp-mat-only-diff" onChange={(event) => setMatOnlyDiff(event.target.checked)} type="checkbox" />
                  <span>{t('cmp.mat.filter.diffOnly')}</span>
                </label>
                <input
                  aria-label={t('cmp.mat.filter.search')}
                  data-testid="cmp-mat-search"
                  onChange={(event) => setMatQuery(event.target.value)}
                  placeholder={t('cmp.mat.filter.search')}
                  style={{ maxWidth: 320 }}
                  type="search"
                  value={matQuery}
                />
              </div>

              <MaterialCompareTable entries={report.materials.entries} locale={locale} onlyDiff={matOnlyDiff} query={matQuery} t={t} targetBomId={report.target.id} />
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                {t('cmp.mat.hint')}
              </p>
            </>
          )}

          {view !== 'materials' && (
            <div className="metric-grid" style={{ marginBottom: 14 }}>
              {kpis.map((kpi) => (
                <div className="card" key={kpi.label}>
                  <span className="muted">{kpi.label}</span>
                  <div className="metric-value mono-num">{kpi.value}</div>
                </div>
              ))}
            </div>
          )}

          {/* 贴装层（清单第 193 节）：两版里有行写了层时才出这一条。按层看只影响下面的表与上面的六个数字 */}
          {view !== 'materials' && layerChips.length > 0 && (
            <div className="cmp-bar" data-testid="cmp-layer-bar" style={{ marginBottom: 12 }}>
              <span className="muted" style={{ fontSize: 12 }} title={t('cmp.layer.hint')}>{t('bom.layer.label')}</span>
              <div className="cmp-chips">
                <button
                  aria-pressed={activeLayer === ''}
                  className={`cmp-chip cmp-chip-button ${activeLayer === '' ? 'cmp-chip-active' : ''}`}
                  data-testid="cmp-layer-all"
                  onClick={() => setLayerFilter('')}
                  type="button"
                >
                  {t('cvd.filter.all')}
                  <span className="cmp-count">{report.rows.length}</span>
                </button>
                {layerChips.map((chip) => (
                  <button
                    aria-pressed={activeLayer === chip.key}
                    className={`cmp-chip cmp-chip-button ${activeLayer === chip.key ? 'cmp-chip-active' : ''}`}
                    data-testid={`cmp-layer-${chip.key}`}
                    key={chip.key}
                    onClick={() => setLayerFilter(chip.key)}
                    type="button"
                  >
                    {layerLabel(chip.layerNos, locale, tr)}
                    <span className="cmp-count">{chip.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {view !== 'materials' && (
            <div className="filter-bar" style={{ alignItems: 'flex-end', marginBottom: 12 }}>
                <label className="inline-check">
                  <input checked={onlyDiff} data-testid="cmp-only-diff" onChange={(event) => setOnlyDiff(event.target.checked)} type="checkbox" />
                  <span>{t('cmp.filter.diffOnly')}</span>
                </label>
                <label className="inline-check">
                  <input checked={onlyCarryable} data-testid="cmp-only-carryable" onChange={(event) => setOnlyCarryable(event.target.checked)} type="checkbox" />
                  <span>{t('cmp.filter.carryable')}</span>
                </label>
                <label className="inline-check">
                  <input checked={allFields} data-testid="cmp-split-all-fields" onChange={(event) => setAllFields(event.target.checked)} type="checkbox" />
                  <span>{t('cmp.split.allFields')}</span>
                </label>
                <label className="inline-check">
                  <input checked={onlyUndecided} data-testid="cmp-only-undecided" onChange={(event) => setOnlyUndecided(event.target.checked)} type="checkbox" />
                  <span>{t('cs.filter.undecided')}</span>
                </label>
                {canReview && (
                  <>
                    <label className="inline-check">
                      <input checked={includeMoved} data-testid="cmp-include-moved" disabled={eligibleMoved.length === 0} onChange={(event) => setIncludeMoved(event.target.checked)} type="checkbox" />
                      <span>{replace(t('cmp.carry.includeMoved'), { n: eligibleMoved.length })}</span>
                    </label>
                    <button className="primary" data-testid="cmp-carry" disabled={carrying || carryCount === 0} onClick={carryOver} style={{ marginLeft: 'auto' }} type="button">
                      {countText(locale, 'cmp.carry.btn', carryCount)}
                    </button>
                    <Link className="button" data-testid="cmp-open-review" href={`/review/${report.target.id}`}>
                      {t('cmp.openTargetReview')}
                    </Link>
                  </>
                )}
              </div>
          )}

          {view === 'split' && (
            <>
              <div className="cmp-bar">
                <DiffNav count={filteredRows.length} index={nav.index} next={t('diff.nav.next')} onMove={nav.move} position={t('diff.nav.position')} prev={t('diff.nav.prev')} start={t('diff.nav.start')} />
                <span className="cmp-hint">{t('diff.hint.compareKeys')}</span>
              </div>
              <ResizableTable storageKey="bom.compare.split" testId="cmp-table">
                <DiffSplitTable
                  actionsTitle={t('cmp.split.actions')}
                  columns={splitColumns}
                  currentKey={nav.key}
                  emptyText={onlyDiff ? t('cmp.kind.unchanged') : t('rq.empty')}
                  leftTitle={t('cmp.base')}
                  onRowClick={nav.setKey}
                  rightTitle={t('cmp.target')}
                  rows={splitRows}
                  testId="cmp-table"
                />
              </ResizableTable>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                {t('cmp.split.hint')} {report.base.versionLabel} ({report.base.rowCount}) → {report.target.versionLabel} ({report.target.rowCount})
              </p>
              {canReview && <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>{t('cs.keys')}</p>}
            </>
          )}

          {view === 'rows' && (
            <>
              <ResizableTable storageKey="bom.compare.rows">
                <table data-testid="cmp-table">
                  <thead>
                    <tr>
                      <th>{t('cmp.col.kind')}</th>
                      <th>{t('cmp.col.rows')}</th>
                      <th>{t('cmp.field.refdes')}</th>
                      <th>{t('cmp.field.manufacturerPN')}</th>
                      <th>{t('cmp.field.description')}</th>
                      <th>{t('cmp.field.qty')}</th>
                      <th>{t('cmp.col.changes')}</th>
                      <th>{t('cmp.col.baseReview')}</th>
                      <th>{t('cmp.col.targetStatus')}</th>
                      <th>{t('cs.col.choice')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row, index) => {
                      const rowKey = `${row.kind}-${row.target?.rowId ?? row.base?.rowId ?? index}`
                      const refdesCell =
                        row.kind === 'refdes_moved' ? (
                          <>
                            <span>{refdesOf(row.target)}</span>
                            {row.addedRefdes.length > 0 && <span className="status ok" style={{ marginLeft: 6 }}>+{row.addedRefdes.join(' ')}</span>}
                            {row.removedRefdes.length > 0 && <span className="status danger" style={{ marginLeft: 6 }}>-{row.removedRefdes.join(' ')}</span>}
                          </>
                        ) : (
                          refdesOf(row.target ?? row.base)
                        )
                      return (
                        <tr data-kind={row.kind} data-testid={`cmp-row-${rowKey}`} key={rowKey}>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span className={`status ${row.kind === 'unchanged' ? 'ok' : row.kind === 'added' ? 'ok' : row.kind === 'removed' ? 'danger' : 'warn'}`}>
                              {t(`cmp.kind.${row.kind}`)}
                            </span>
                            {row.canCarryOver && <span className="status ok" style={{ marginLeft: 4 }} title={t('cmp.kpi.carryable')}>✓</span>}
                            {row.canCarryOverIfMoved && <span className="status warn" style={{ marginLeft: 4 }} title={t('cmp.kpi.carryable')}>~</span>}
                          </td>
                          <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>
                            {row.base?.rowNo ?? '—'} → {row.target?.rowNo ?? '—'}
                          </td>
                          <td className="mono" style={{ whiteSpace: 'nowrap' }}>{refdesCell}</td>
                          <td className="mono" style={{ maxWidth: 200 }} title={pnOf(row.target ?? row.base)}>
                            {pnOf(row.target ?? row.base)}
                          </td>
                          <td style={{ maxWidth: 280 }} title={descOf(row.target ?? row.base)}>
                            {descOf(row.target ?? row.base)}
                          </td>
                          <td className="mono-num">
                            {row.kind === 'changed' && row.base && qtyOf(row.base) !== qtyOf(row.target) ? `${qtyOf(row.base)} → ${qtyOf(row.target)}` : qtyOf(row.target ?? row.base)}
                          </td>
                          <td style={{ maxWidth: 320 }}>
                            {row.changes.length === 0 ? (
                              <span className="muted">—</span>
                            ) : (
                              <ul style={{ margin: 0, paddingLeft: 16 }}>
                                {row.changes.map((change) => (
                                  <li key={change.field}>
                                    <strong>{t(`cmp.field.${change.field}`)}</strong>: <span className="muted">{change.before || '∅'}</span> → <span>{change.after || '∅'}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                          <td style={{ maxWidth: 220 }} title={row.base?.review?.comment || undefined}>
                            {row.base ? decisionLabel(row.base, t) || <span className="muted">—</span> : <span className="muted">—</span>}
                          </td>
                          <td>
                            {row.target ? (
                              <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
                                <StatusBadge value={row.target.currentStatus} />
                                <Link className="muted" href={`/bom/${report.target.id}?q=${encodeURIComponent(refdesOf(row.target))}`}>
                                  {t('field.detail')}
                                </Link>
                              </span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          {/* 取舍的按钮都在这一个格子里：格子通用的「最宽 280 像素、超出裁掉」要放开（类名 cmp-choice），否则排在最后的按钮被裁掉 */}
                          <td className="cmp-choice" style={{ maxWidth: 'none', whiteSpace: 'nowrap' }}>
                            {row.kind === 'unchanged' ? <span className="muted">—</span> : decisionButtons(row)}
                          </td>
                        </tr>
                      )
                    })}
                    {filteredRows.length === 0 && (
                      <tr>
                        <td className="muted" colSpan={10} style={{ padding: 24, textAlign: 'center' }}>
                          {onlyDiff ? t('cmp.kind.unchanged') : t('rq.empty')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </ResizableTable>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                {report.base.versionLabel} ({report.base.rowCount}) → {report.target.versionLabel} ({report.target.rowCount})
              </p>
            </>
          )}

          <CompareSessionHistory busy={deciding !== ''} onRevert={(decisionId) => void revert(decisionId)} rowLabel={(key) => rowLabels.get(key) ?? ''} session={session} />
        </>
      )}
    </>
  )
}
