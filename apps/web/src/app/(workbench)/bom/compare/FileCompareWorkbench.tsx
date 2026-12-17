'use client'
import Link from 'next/link'
import { useState, type FormEvent } from 'react'

import { DiffSplitTable, type DiffColumn, type DiffRow, type DiffTone } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { countText } from '@/i18n/dictionaries'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { diffEntryKey, entryNeedsChoice, resolutionOf, type BomDiffResult, type DiffChoice, type CompareFileMeta } from '@/modules/bom/client'


// 两个上传文件的对比（清单第 188 节）：选左右两个 Excel，先校验是不是 BOM，再并排看差异；
// 每一处差异由人定「保留左侧」还是「采用右侧」，都定了之后导出合并结果。文件只在请求里解析，不保存、不建任务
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

export const FileCompareWorkbench = ({ canImport, canExport }: { canImport: boolean; canExport: boolean }) => {
  const t = useT()
  const locale = useLocale()
  const [left, setLeft] = useState<File | null>(null)
  const [right, setRight] = useState<File | null>(null)
  const [result, setResult] = useState<{ left: CompareFileMeta; right: CompareFileMeta; diff: BomDiffResult } | null>(null)
  const [choices, setChoices] = useState<Record<string, DiffChoice>>({})
  const [onlyDiff, setOnlyDiff] = useState(true)
  // 每侧默认五个字段（两张表收得进一屏）；勾「全部字段」再加上客户料号与贴片面
  const [allFields, setAllFields] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')

  // 换了文件之后旧结果就不作数了
  const pick = (side: 'left' | 'right') => (file: File | null) => {
    if (side === 'left') setLeft(file)
    else setRight(file)
    setResult(null)
    setChoices({})
    setError('')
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
      const res = await fetch('/api/bom/compare/files', { method: 'POST', body: form })
      const data = (await res.json().catch(() => ({}))) as { left?: CompareFileMeta; right?: CompareFileMeta; diff?: BomDiffResult; message?: string; side?: string }
      if (!res.ok || !data.diff || !data.left || !data.right) {
        const side = data.side === 'left' ? t('fc.side.left') : data.side === 'right' ? t('fc.side.right') : ''
        const message = data.message || `HTTP ${res.status}`
        throw new Error(side ? replace(t('fc.sideError'), { side, message }) : message)
      }
      setResult({ left: data.left, right: data.right, diff: data.diff })
      setChoices({})
    } catch (error_) {
      setResult(null)
      setError(messageOf(error_, t('fc.failed')))
    } finally {
      setBusy(false)
    }
  }

  const diff = result?.diff ?? null
  const undecided = diff ? diff.entries.filter((entry) => resolutionOf(entry, choices) === 'undecided').length : 0
  const choose = (key: string, choice: DiffChoice | undefined) =>
    setChoices((previous) => {
      const next = { ...previous }
      if (choice) next[key] = choice
      else delete next[key]
      return next
    })
  // 没定的差异统一按一侧处理；已经定了的不动
  const decideRest = (choice: DiffChoice) =>
    setChoices((previous) => {
      const next = { ...previous }
      for (const entry of diff?.entries ?? []) if (resolutionOf(entry, next) === 'undecided') next[diffEntryKey(entry)] = choice
      return next
    })

  // 导出：还是那两个文件加上取舍，服务器重新解析并合并；没定的差异会被拒绝
  const exportMerged = async () => {
    if (!left || !right || !result || exporting || undecided > 0) return
    setExporting(true)
    setError('')
    try {
      const form = new FormData()
      form.append('left', left)
      form.append('right', right)
      form.append('decisions', JSON.stringify(choices))
      const res = await fetch('/api/bom/compare/files/export', { method: 'POST', body: form })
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
  const tableRows: DiffRow[] = visible.map((entry) => {
    const key = diffEntryKey(entry)
    const resolution = resolutionOf(entry, choices)
    const cellsOf = (side: SideRow) => Object.fromEntries(FIELDS.map((field) => [field, cellText(side, field)])) as Record<string, string>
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
      }
    }
    return {
      key,
      kind: entry.kind,
      left: { line: entry.base?.rowNo ?? '', mark: entry.kind === 'removed' ? '-' : undefined, cells: cellsOf(entry.base), tones: leftTones },
      right: { line: entry.target?.rowNo ?? '', mark: entry.kind === 'added' ? '+' : undefined, cells: cellsOf(entry.target), tones: rightTones },
      actions: entryNeedsChoice(entry) ? (
        <>
          <span className={`status ${resolution === 'undecided' ? 'warn' : resolution === 'base' ? 'info' : 'ok'}`}>{t(`fc.resolution.${resolution}`)}</span>
          <button className={`button sm ${resolution === 'base' ? 'primary' : ''}`} data-testid={`fc-keep-${key}`} onClick={() => choose(key, 'base')} title={t('fc.act.keepTitle')} type="button">
            {t('fc.act.keep')}
          </button>
          <button className={`button sm ${resolution === 'target' ? 'primary' : ''}`} data-testid={`fc-take-${key}`} onClick={() => choose(key, 'target')} title={t('fc.act.takeTitle')} type="button">
            {t('fc.act.take')}
          </button>
          {resolution !== 'undecided' && (
            <button className="button sm" data-testid={`fc-reset-${key}`} onClick={() => choose(key, undefined)} title={t('fc.act.resetTitle')} type="button">
              ↺
            </button>
          )}
        </>
      ) : null,
    }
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
            {undecided > 0 && (
              <>
                <button className="button sm" data-testid="fc-keep-rest" onClick={() => decideRest('base')} type="button">
                  {t('fc.act.keepRest')}
                </button>
                <button className="button sm" data-testid="fc-take-rest" onClick={() => decideRest('target')} type="button">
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
          <p className="cmp-hint">{undecided > 0 ? countText(locale, 'fc.hint.undecided', undecided) : t('fc.hint.done')}</p>

          <ResizableTable storageKey="bom.compare.files" testId="fc-table">
            <DiffSplitTable
              actionsTitle={t('fc.col.action')}
              columns={columns}
              emptyText={onlyDiff ? t('fc.empty.diff') : t('rq.empty')}
              leftTitle={t('fc.side.left')}
              rightTitle={t('fc.side.right')}
              rows={tableRows}
              testId="fc-table"
            />
          </ResizableTable>
        </>
      )}

      <p className="cmp-hint">
        <Link href="/bom/compare">{t('fc.backToSaved')}</Link>
      </p>
    </div>
  )
}
