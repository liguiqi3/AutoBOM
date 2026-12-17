'use client'
import Link from 'next/link'
import { useMemo, useState, type FormEvent } from 'react'

import { DiffNav, DiffSplitTable, diffCellNodes, useDiffKeys, useDiffNav, type DiffCellValue, type DiffColumn, type DiffRow, type DiffTone } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { diffEntryKey, entryNeedsChoice, resolutionOf, type BomDiffResult, type CompareFileMeta, type CompareSessionView, type DiffChoice } from '@/modules/bom/client'

import { CompareSessionBar, CompareSessionHistory } from './CompareSessionParts'

const JSON_HEADERS = { 'Content-Type': 'application/json' }


// 两个上传文件的对比（清单第 188 节）：选左右两个 Excel，先校验是不是 BOM，再并排看差异；
// 每一处差异由人定「保留左侧」还是「采用右侧」，都定了之后导出合并结果。
// 清单第 191 节：每次对比存成一条对比记录——两个文件进对象存储，取舍只追加；重新打开还是这份结果，合并导出按记录里的取舍。
// 没有系统里的 BOM，取舍只记录、不写复核结论（结论是给 BOM 的行写的）
type FilesResult = { left: CompareFileMeta; right: CompareFileMeta; diff: BomDiffResult }
const FIELDS = ['refdes', 'customerPartNumber', 'manufacturerPN', 'description', 'packageRaw', 'qty', 'layer'] as const
type Field = (typeof FIELDS)[number]
type SideRow = BomDiffResult['entries'][number]['base']

const replace = (text: string, values: Record<string, string | number>) => {
  let out = text
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{${key}}`, String(value))
  return out
}
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback)
const cellText = (side: SideRow, field: Field): string => {
  const value = side?.[field]
  return value === null || value === undefined ? '' : String(value)
}
// 记录里的取舍换成本页的写法：保留原始 = base（左侧），确认更改 = target（右侧）
const choicesOf = (session: CompareSessionView | null): Record<string, DiffChoice> => {
  const choices: Record<string, DiffChoice> = {}
  for (const [key, decision] of Object.entries(session?.decisions ?? {})) {
    if (decision.choice === 'keep') choices[key] = 'base'
    else if (decision.choice === 'accept') choices[key] = 'target'
  }
  return choices
}

export const FileCompareWorkbench = ({
  canImport,
  canExport,
  initialSession,
}: {
  canImport: boolean
  canExport: boolean
  // 重新打开一份保存下来的记录（?session=<id>）；新对比时为空
  initialSession: CompareSessionView | null
}) => {
  const t = useT()
  const locale = useLocale()
  const [left, setLeft] = useState<File | null>(null)
  const [right, setRight] = useState<File | null>(null)
  const [result, setResult] = useState<FilesResult | null>(initialSession?.files ?? null)
  // 对比记录：做过第一处取舍、或打开了保存的记录才有（只看不建，与另外两个对比页一样）
  const [session, setSession] = useState<CompareSessionView | null>(initialSession)
  const [onlyDiff, setOnlyDiff] = useState(true)
  // 每侧默认五个字段（两张表收得进一屏）；勾「全部字段」再加上客户料号与贴片面
  const [allFields, setAllFields] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const choices = useMemo(() => choicesOf(session), [session])
  // 还没有记录时，能对比（要「BOM：上传转化」）就能取舍：第一处取舍会把两个文件再传一次、存成记录
  const writable = canImport && (session === null || (session.status === 'open' && session.canDecide))

  const postJson = async (url: string, body: Record<string, unknown>) => {
    const response = await fetch(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
    const data = (await response.json().catch(() => ({}))) as { session?: CompareSessionView; message?: string }
    if (!response.ok || !data.session) throw new Error(data.message || `HTTP ${response.status}`)
    setSession(data.session)
  }

  // 做第一处取舍时才建记录：把两个文件再传一次（带 save=1），两个文件这时才进对象存储，之后的取舍都记在记录里。
  // 记录里保存的那一份结果与刚才算的相同（同一对文件），之后的取舍按它来；换过文件之后 session 已经清掉，不会记到旧记录上
  const ensureSession = async (): Promise<CompareSessionView | null> => {
    if (session) return session
    if (!left || !right) return null
    const form = new FormData()
    form.append('left', left)
    form.append('right', right)
    form.append('save', '1')
    const res = await fetch('/api/bom/compare/files', { method: 'POST', body: form })
    const data = (await res.json().catch(() => ({}))) as FilesResult & { session?: CompareSessionView; message?: string; side?: string }
    if (!res.ok || !data.diff || !data.left || !data.right || !data.session) {
      const side = data.side === 'left' ? t('fc.side.left') : data.side === 'right' ? t('fc.side.right') : ''
      const message = data.message || `HTTP ${res.status}`
      throw new Error(side ? replace(t('fc.sideError'), { side, message }) : message)
    }
    setResult({ left: data.left, right: data.right, diff: data.diff })
    setSession(data.session)
    rememberSession(data.session.id)
    return data.session
  }

  // 地址栏带着记录的编号：刷新之后打开的还是这一条；换了文件就把它去掉（新对比存成另一条记录）
  const rememberSession = (sessionId: string | null) => {
    if (typeof window === 'undefined') return
    const search = new URLSearchParams(window.location.search)
    search.set('mode', 'files')
    if (sessionId) search.set('session', sessionId)
    else search.delete('session')
    window.history.replaceState(null, '', `/bom/compare?${search.toString()}`)
  }

  // 换了文件之后旧结果就不作数了
  const pick = (side: 'left' | 'right') => (file: File | null) => {
    if (side === 'left') setLeft(file)
    else setRight(file)
    setResult(null)
    setSession(null)
    setError('')
    rememberSession(null)
  }

  const run = async (event: FormEvent) => {
    event.preventDefault()
    if (!left || !right || busy) return
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.append('left', left)
      form.append('right', right)
      // 只看不建记录：文件只在这一次请求里解析；做过取舍才存成记录（ensureSession）
      const res = await fetch('/api/bom/compare/files', { method: 'POST', body: form })
      const data = (await res.json().catch(() => ({}))) as FilesResult & { message?: string; side?: string }
      if (!res.ok || !data.diff || !data.left || !data.right) {
        const side = data.side === 'left' ? t('fc.side.left') : data.side === 'right' ? t('fc.side.right') : ''
        const message = data.message || `HTTP ${res.status}`
        throw new Error(side ? replace(t('fc.sideError'), { side, message }) : message)
      }
      setResult({ left: data.left, right: data.right, diff: data.diff })
      setSession(null)
      rememberSession(null)
    } catch (error_) {
      setResult(null)
      setSession(null)
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }

  const diff = result?.diff ?? null
  const undecided = diff ? diff.entries.filter((entry) => resolutionOf(entry, choices) === 'undecided').length : 0

  // 没定的差异统一按一侧处理；已经定了的不动。还没有记录时先建（第一处取舍）
  const decideRest = async (choice: DiffChoice) => {
    if (!diff || busy) return
    const rowKeys = diff.entries.filter((entry) => resolutionOf(entry, choices) === 'undecided').map(diffEntryKey)
    if (rowKeys.length === 0) return
    setBusy(true)
    setError('')
    try {
      const current = session ?? (await ensureSession())
      if (!current) return
      await postJson(`/api/bom/compare/sessions/${current.id}/decisions/batch`, { rowKeys, choice: choice === 'base' ? 'keep' : 'accept', origin: 'batch' })
    } catch (error_) {
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }

  // 导出：按记录里保存的两个文件与取舍合并；没定的差异会被拒绝。还没有记录时先建（两个文件进对象存储）
  const exportMerged = async () => {
    if (!result || exporting || undecided > 0) return
    setExporting(true)
    setError('')
    try {
      const current = session ?? (await ensureSession())
      if (!current) return
      const res = await fetch('/api/bom/compare/files/export', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sessionId: current.id }) })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string }
        throw new Error(data.message || `HTTP ${res.status}`)
      }
      const match = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('Content-Disposition') || '')
      const filename = match ? decodeURIComponent(match[1]) : 'bom-merged.xlsx'
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error_) {
      setError(messageOf(error_, t('fc.export.failed')))
    } finally {
      setExporting(false)
    }
  }

  const shownFields: readonly Field[] = allFields
    ? ['refdes', 'customerPartNumber', 'manufacturerPN', 'description', 'packageRaw', 'layer', 'qty']
    : ['refdes', 'manufacturerPN', 'description', 'packageRaw', 'qty']
  const columns: DiffColumn[] = shownFields.map((field) => ({
    key: field,
    label: t(`cmp.field.${field}`),
    mono: field === 'customerPartNumber' || field === 'manufacturerPN',
    num: field === 'qty',
    clamp: field === 'description' ? 200 : undefined,
  }))
  const visible = (diff?.entries ?? []).filter((entry) => !onlyDiff || entryNeedsChoice(entry))

  // 当前行（「上一处 / 下一处」与键盘走到的那一行；没用过键盘、也没点过行的时候没有）。
  // 定了一处之后，从这一行往后走到下一处没定的（绕回来找），都定了就停在原地。只用鼠标的人不会看到当前行
  const nav = useDiffNav(visible.map(diffEntryKey))
  const stepAfter = async (key: string, choice: DiffChoice) => {
    if (busy) return
    const start = visible.findIndex((entry) => diffEntryKey(entry) === key)
    const applied = { ...choices, [key]: choice }
    setBusy(true)
    setError('')
    try {
      // 还没有记录时先建：两个文件再传一次，存成记录
      const current = session ?? (await ensureSession())
      if (!current) return
      await postJson(`/api/bom/compare/sessions/${current.id}/decisions`, { rowKey: key, choice: choice === 'base' ? 'keep' : 'accept' })
      // 用过键盘、或点过表里的行（有当前行）才往下走：从这一行往后走到下一处没定的（绕回来找），都定了就停在原地
      if (nav.index === null || visible.length === 0) return
      for (let offset = 1; offset <= visible.length; offset += 1) {
        const at = (start + offset) % visible.length
        if (resolutionOf(visible[at], applied) === 'undecided') {
          nav.setKey(diffEntryKey(visible[at]))
          return
        }
      }
    } catch (error_) {
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }
  // 撤销这一处的取舍
  const reset = async (key: string) => {
    if (!session || busy) return
    const current = session.decisions[key]
    if (!current) return
    setBusy(true)
    setError('')
    try {
      await postJson(`/api/bom/compare/sessions/${session.id}/revert`, { decisionId: current.id })
    } catch (error_) {
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }
  const finalize = async () => {
    if (!session || busy) return
    if (!window.confirm(t('cs.finalizeConfirm'))) return
    setBusy(true)
    setError('')
    try {
      await postJson(`/api/bom/compare/sessions/${session.id}/finalize`, {})
    } catch (error_) {
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }

  const tableRows: DiffRow[] = visible.map((entry) => {
    const key = diffEntryKey(entry)
    const resolution = resolutionOf(entry, choices)
    const cellsOf = (side: SideRow) => Object.fromEntries(FIELDS.map((field) => [field, cellText(side, field)])) as Record<string, DiffCellValue>
    const leftCells = cellsOf(entry.base)
    const rightCells = cellsOf(entry.target)
    const leftTones: Record<string, DiffTone> = {}
    const rightTones: Record<string, DiffTone> = {}
    if (entry.kind === 'added') {
      for (const field of FIELDS) rightTones[field] = 'added'
    } else if (entry.kind === 'removed') {
      for (const field of FIELDS) leftTones[field] = 'removed'
    } else if (entry.kind !== 'unchanged') {
      for (const change of entry.changes) {
        leftTones[change.field] = 'removed'
        rightTones[change.field] = 'added'
        // 换了值的格子：两段文字差得不远时，把变了的那几个词单独标出来（像 Git Diff 一行之内的差异）
        const nodes = diffCellNodes(change.before, change.after)
        leftCells[change.field as Field] = nodes.left
        rightCells[change.field as Field] = nodes.right
      }
    }
    return {
      key,
      kind: entry.kind,
      left: { line: entry.base?.rowNo ?? '', mark: entry.kind === 'removed' ? '-' : undefined, cells: leftCells, tones: leftTones },
      right: { line: entry.target?.rowNo ?? '', mark: entry.kind === 'added' ? '+' : undefined, cells: rightCells, tones: rightTones },
      actions: entryNeedsChoice(entry) ? (
        <>
          <span className={`status ${resolution === 'undecided' ? 'warn' : resolution === 'base' ? 'info' : 'ok'}`}>{t(`fc.resolution.${resolution}`)}</span>
          {writable && (
            <>
              <button className={`button sm ${resolution === 'base' ? 'primary' : ''}`} data-testid={`fc-keep-${key}`} disabled={busy} onClick={() => void stepAfter(key, 'base')} title={t('fc.act.keepTitle')} type="button">
                {t('fc.act.keep')}
              </button>
              <button className={`button sm ${resolution === 'target' ? 'primary' : ''}`} data-testid={`fc-take-${key}`} disabled={busy} onClick={() => void stepAfter(key, 'target')} title={t('fc.act.takeTitle')} type="button">
                {t('fc.act.take')}
              </button>
              {resolution !== 'undecided' && (
                <button className="button sm" data-testid={`fc-reset-${key}`} disabled={busy} onClick={() => void reset(key)} title={t('fc.act.resetTitle')} type="button">
                  ↺
                </button>
              )}
            </>
          )}
        </>
      ) : null,
    }
  })
  // 取舍记录里一行的叫法：位号与料号（右侧有的按右侧，被删除的行按左侧）
  const rowLabels = useMemo(() => {
    const labels = new Map<string, string>()
    for (const entry of diff?.entries ?? []) {
      const side = entry.target ?? entry.base
      if (side) labels.set(diffEntryKey(entry), [cellText(side, 'refdes'), cellText(side, 'manufacturerPN')].filter(Boolean).join(' · '))
    }
    return labels
  }, [diff])
  const currentRow = nav.index === null ? undefined : tableRows[nav.index]
  // 键盘：↑↓ 走到上一处 / 下一处，1 / n 保留左侧、2 / y 采用右侧（焦点在输入框里时不响应）
  useDiffKeys((key, event) => {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (tableRows.length === 0) return
      event.preventDefault()
      nav.move(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (!currentRow || currentRow.kind === 'unchanged' || !writable) return
    if (key === '1' || key === 'n') void stepAfter(currentRow.key, 'base')
    else if (key === '2' || key === 'y') void stepAfter(currentRow.key, 'target')
  })

  const summary = diff?.summary
  const kpis = summary
    ? [
        { label: t('cmp.kind.unchanged'), value: summary.unchanged, warn: false },
        { label: t('cmp.kind.refdes_moved'), value: summary.refdesMoved, warn: false },
        { label: t('cmp.kind.changed'), value: summary.changed, warn: false },
        { label: t('cmp.kind.added'), value: summary.added, warn: false },
        { label: t('cmp.kind.removed'), value: summary.removed, warn: false },
        { label: t('fc.kpi.undecided'), value: undecided, warn: undecided > 0 },
      ]
    : []

  return (
    <div className="cmp-stack" data-testid="fc">
      {!canImport ? (
        <p className="cmp-hint">{t('fc.noImport')}</p>
      ) : (
        <form className="fc-form" data-testid="fc-form" onSubmit={run}>
          <label className="fc-picker">
            <span className="fc-picker-label">{t('fc.leftFile')}</span>
            <input data-testid="fc-left-file" onChange={(event) => pick('left')(event.target.files?.[0] ?? null)} type="file" accept=".xlsx,.xlsm" />
          </label>
          <label className="fc-picker">
            <span className="fc-picker-label">{t('fc.rightFile')}</span>
            <input data-testid="fc-right-file" onChange={(event) => pick('right')(event.target.files?.[0] ?? null)} type="file" accept=".xlsx,.xlsm" />
          </label>
          <button className="primary" data-testid="fc-run" disabled={busy || !left || !right} type="submit">
            {busy ? t('common.busy') : t('fc.run')}
          </button>
          <span className="fc-picker-note">{t('fc.formNote')}</span>
        </form>
      )}

      {error && (
        <p className="cmp-error" data-testid="fc-error" role="alert">
          {error}
        </p>
      )}

      {result && diff && summary && (
        <>
          <div className="fc-meta" data-testid="fc-meta">
            <span>{countText(locale, 'fc.meta.left', result.left.rowCount, { file: result.left.fileName, sheet: result.left.sheet, header: result.left.headerRow })}</span>
            <span>{countText(locale, 'fc.meta.right', result.right.rowCount, { file: result.right.fileName, sheet: result.right.sheet, header: result.right.headerRow })}</span>
            {(result.left.skipped > 0 || result.right.skipped > 0) && <span className="fc-meta-warnings">{replace(t('fc.meta.skipped'), { left: result.left.skipped, right: result.right.skipped })}</span>}
            {result.left.warnings.length + result.right.warnings.length > 0 && (
              <details>
                <summary className="fc-meta-warnings">{countText(locale, 'fc.meta.warnings', result.left.warnings.length + result.right.warnings.length)}</summary>
                {[...result.left.warnings.map((text) => `[${result.left.fileName}] ${text}`), ...result.right.warnings.map((text) => `[${result.right.fileName}] ${text}`)].map((text, index) => (
                  <div className="fc-meta-warnings" key={index}>
                    {text}
                  </div>
                ))}
              </details>
            )}
          </div>

          {/* 对比记录（清单第 191 节）：这份对比存成了记录——进度、没定的处数与定稿 */}
          <CompareSessionBar busy={busy} onFinalize={() => void finalize()} restartHref="/bom/compare?mode=files" session={session} />

          <div className="cmp-bar">
            <div className="cmp-chips" data-testid="fc-kpis">
              {kpis.map((kpi) => (
                <span className={`cmp-chip ${kpi.warn ? 'cmp-chip-warn' : ''}`} key={kpi.label}>
                  {kpi.label}
                  <span className="cmp-count">{kpi.value}</span>
                </span>
              ))}
            </div>
            <label className="cmp-toggle">
              <input checked={onlyDiff} data-testid="fc-only-diff" onChange={(event) => setOnlyDiff(event.target.checked)} type="checkbox" />
              {t('cmp.filter.diffOnly')}
            </label>
            <label className="cmp-toggle">
              <input checked={allFields} data-testid="fc-all-fields" onChange={(event) => setAllFields(event.target.checked)} type="checkbox" />
              {t('cmp.split.allFields')}
            </label>
            {undecided > 0 && writable && (
              <>
                <button className="button sm" data-testid="fc-keep-rest" disabled={busy} onClick={() => void decideRest('base')} type="button">
                  {t('fc.act.keepRest')}
                </button>
                <button className="button sm" data-testid="fc-take-rest" disabled={busy} onClick={() => void decideRest('target')} type="button">
                  {t('fc.act.takeRest')}
                </button>
              </>
            )}
            {canExport && (
              <button className="button sm cmp-push" data-testid="fc-export" disabled={exporting || undecided > 0} onClick={() => void exportMerged()} title={undecided > 0 ? t('fc.export.blocked') : undefined} type="button">
                {exporting ? t('common.busy') : t('fc.export.btn')}
              </button>
            )}
          </div>
          <div className="cmp-bar">
            <DiffNav count={visible.length} index={nav.index} next={t('diff.nav.next')} onMove={nav.move} position={t('diff.nav.position')} prev={t('diff.nav.prev')} start={t('diff.nav.start')} />
            <span className="cmp-hint">{t('diff.hint.fileKeys')}</span>
          </div>
          <p className="cmp-hint">{undecided > 0 ? countText(locale, 'fc.hint.undecided', undecided) : t('fc.hint.done')}</p>

          <ResizableTable storageKey="bom.compare.files" testId="fc-table">
            <DiffSplitTable
              actionsTitle={t('fc.col.action')}
              columns={columns}
              currentKey={nav.key}
              emptyText={onlyDiff ? t('fc.empty.diff') : t('rq.empty')}
              leftTitle={t('fc.side.left')}
              onRowClick={nav.setKey}
              rightTitle={t('fc.side.right')}
              rows={tableRows}
              testId="fc-table"
            />
          </ResizableTable>
          <CompareSessionHistory
            busy={busy}
            onRevert={(decisionId) => void reset(historyRowKeyOf(session, decisionId))}
            rowLabel={(key) => rowLabels.get(key) ?? ''}
            session={session}
          />
        </>
      )}

      <p className="cmp-hint">
        <Link href="/bom/compare">{t('fc.backToSaved')}</Link>
      </p>
    </div>
  )
}

// 取舍记录里的「撤销」给的是取舍的编号：找到它对应的那一行，再走行上的撤销
const historyRowKeyOf = (session: CompareSessionView | null, decisionId: string): string =>
  Object.values(session?.decisions ?? {}).find((item) => item.id === decisionId)?.rowKey ?? ''
