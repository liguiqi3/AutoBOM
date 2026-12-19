'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import type { Locale } from '@/i18n/config'
import { translateOr } from '@/i18n/bilingual'
import { countText, translate } from '@/i18n/dictionaries'
import { labelColon, parentheses } from '@/i18n/format'
import { useLocale, useT } from '@/i18n/I18nProvider'
import {
  EXPORT_ALIGNMENTS,
  EXPORT_FIELD_CATALOG,
  EXPORT_FIELD_GROUPS,
  EXPORT_FILENAME_VARIABLES,
  EXPORT_ROW_MODES,
  EXPORT_ROW_STATUSES,
  EXPORT_SORT_OPTIONS,
  isInternalExportSource,
  type ExportColumnConfig,
  type ExportPreviewResult,
  type ExportRowMode,
  type ExportRowStatus,
  type ExportSheetConfig,
  type ExportSortBy,
  type ExportTemplateInput,
} from '@/modules/bom/client'

type CustomerOption = { id: string; name: string }
type BomOption = { id: string; label: string; customerName: string }

// 数据源目录、文件名变量、行模式、排序、行状态这些叫法都在词典里（et.field.* / et.var.* / et.rowMode.* / et.sort.* / status.*）；
// 目录项词典里还没有时退回模块自带的中英叫法
const fieldLabel = (locale: Locale, opt: { key: string; labelZh: string; labelEn: string }) =>
  translateOr(locale, `et.field.${opt.key}`, opt.labelZh, opt.labelEn)

const makeId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`

const fieldMetaOf = (key: string) => EXPORT_FIELD_CATALOG.find((item) => item.key === key)

// 「隐藏此列」的默认值（清单第 194 节）：数据源是内部数据源时默认隐藏，其余不隐藏
const internalDefaultHidden = (source: string) => isInternalExportSource(source)

export const ExportTemplateEditor = ({
  mode,
  templateId,
  initialValue,
  customers,
  boms,
  canWrite,
  canWriteGlobal,
}: {
  mode: 'create' | 'edit'
  templateId?: string
  initialValue: ExportTemplateInput
  customers: CustomerOption[]
  boms: BomOption[]
  canWrite: boolean
  canWriteGlobal: boolean
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()

  const [form, setForm] = useState<ExportTemplateInput>(initialValue)
  const [activeSheetIdx, setActiveSheetIdx] = useState(0)
  const [previewBomId, setPreviewBomId] = useState('')
  const [preview, setPreview] = useState<ExportPreviewResult | null>(null)
  const [previewSheetIdx, setPreviewSheetIdx] = useState(0)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState('')

  const readOnly = !canWrite || (!form.customerId && !canWriteGlobal && mode === 'edit')
  const activeSheet = form.sheets[activeSheetIdx] ?? form.sheets[0]

  // 分组的叫法按语言取（t 每次渲染都是新函数，放不进依赖；locale 是稳定的字符串）
  const groupedFields = useMemo(
    () =>
      EXPORT_FIELD_GROUPS.map((group) => ({
        group,
        label: translate(locale, `et.group.${group}`),
        items: EXPORT_FIELD_CATALOG.filter((item) => item.group === group),
      })),
    [locale],
  )

  const runPreview = useCallback(
    async (draft: ExportTemplateInput, bomFileId: string) => {
      setPreviewBusy(true)
      setPreviewError('')
      try {
        const res = await fetch('/api/export-templates/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ template: draft, bomFileId: bomFileId || undefined }),
        })
        const data = (await res.json().catch(() => ({}))) as { preview?: ExportPreviewResult; message?: string }
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
        if (data.preview) {
          setPreview(data.preview)
          setPreviewSheetIdx((idx) => (idx < data.preview!.sheets.length ? idx : 0))
        }
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : translate(locale, 'ed.previewFailed'))
      } finally {
        setPreviewBusy(false)
      }
    },
    [locale],
  )

  // 打开页面时自动用内置示例渲染一次，所见即所得（异步回调里更新状态，避免 effect 内同步 setState）
  useEffect(() => {
    let active = true
    void fetch('/api/export-templates/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: initialValue }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { preview?: ExportPreviewResult } | null) => {
        if (active && data?.preview) setPreview(data.preview)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [initialValue])

  const updateSheet = (index: number, patch: Partial<ExportSheetConfig>) => {
    setForm((prev) => ({
      ...prev,
      sheets: prev.sheets.map((s, i) => (i === index ? { ...s, ...patch } : s)),
    }))
  }

  const addSheet = () => {
    const next: ExportSheetConfig = {
      id: makeId('sheet'),
      // 新工作表的名称与三列默认表头按界面语言给：它们是用户接下来要改的起点，不是存下来的固定数据
      name: t('et.sheetDefaultName').replace('{n}', String(form.sheets.length + 1)),
      rowMode: 'one_per_row',
      excludeStatuses: ['ignored'],
      sortBy: 'rowNo',
      freezeHeader: true,
      autoFilter: true,
      zebraStripes: true,
      columns: [
        { id: makeId('col'), header: t('field.rowNo'), source: 'row.rowNo', width: 8, align: 'center' },
        { id: makeId('col'), header: t('field.refdes'), source: 'row.refdes', width: 20 },
        { id: makeId('col'), header: t('field.materialCode'), source: 'resolved.materialCode', width: 18 },
      ],
    }
    setForm((prev) => ({ ...prev, sheets: [...prev.sheets, next] }))
    setActiveSheetIdx(form.sheets.length)
  }

  const removeSheet = (index: number) => {
    if (form.sheets.length <= 1) return
    setForm((prev) => ({ ...prev, sheets: prev.sheets.filter((_, i) => i !== index) }))
    setActiveSheetIdx((prev) => Math.max(0, Math.min(prev, form.sheets.length - 2)))
  }

  const updateColumn = (colIdx: number, patch: Partial<ExportColumnConfig>) => {
    if (!activeSheet) return
    updateSheet(activeSheetIdx, {
      columns: activeSheet.columns.map((c, i) => (i === colIdx ? { ...c, ...patch } : c)),
    })
  }

  const addColumn = () => {
    if (!activeSheet) return
    const next: ExportColumnConfig = {
      id: makeId('col'),
      header: t('et.colDefaultHeader').replace('{n}', String(activeSheet.columns.length + 1)),
      source: 'resolved.materialCode',
      // 内部数据源的列默认隐藏（清单第 194 节）：新列的默认数据源 resolved.materialCode 是内部的，勾上；换成别的数据源时跟着走
      hidden: internalDefaultHidden('resolved.materialCode'),
      width: 18,
    }
    updateSheet(activeSheetIdx, { columns: [...activeSheet.columns, next] })
  }

  const moveColumn = (colIdx: number, delta: -1 | 1) => {
    if (!activeSheet) return
    const target = colIdx + delta
    if (target < 0 || target >= activeSheet.columns.length) return
    const list = [...activeSheet.columns]
    const [moved] = list.splice(colIdx, 1)
    list.splice(target, 0, moved)
    updateSheet(activeSheetIdx, { columns: list })
  }

  const removeColumn = (colIdx: number) => {
    if (!activeSheet) return
    updateSheet(activeSheetIdx, { columns: activeSheet.columns.filter((_, i) => i !== colIdx) })
  }

  const toggleExcludedStatus = (status: ExportRowStatus) => {
    if (!activeSheet) return
    const set = new Set(activeSheet.excludeStatuses ?? [])
    if (set.has(status)) set.delete(status)
    else set.add(status)
    updateSheet(activeSheetIdx, { excludeStatuses: [...set] })
  }

  const handleSave = async () => {
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const url = mode === 'create' ? '/api/export-templates' : `/api/export-templates/${templateId}`
      const method = mode === 'create' ? 'POST' : 'PATCH'
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = (await res.json().catch(() => ({}))) as { template?: { id: string }; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setSaveMessage(t('et.saved'))
      if (mode === 'create' && data.template?.id) {
        router.push(`/export-templates/${data.template.id}`)
      }
      router.refresh()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('ed.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const activePreviewSheet = preview?.sheets[previewSheetIdx] ?? preview?.sheets[0]

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <Link className="muted" href="/export-templates" style={{ fontSize: 13 }}>
            {t('et.backToList')}
          </Link>
          <h1 style={{ marginTop: 4 }}>{form.name.trim() || t('et.newBlank')}</h1>
        </div>
        <div className="inline-actions">
          <button
            className="button"
            data-testid="et-preview-btn"
            disabled={previewBusy}
            onClick={() => void runPreview(form, previewBomId)}
            type="button"
          >
            {previewBusy ? t('et.previewLoading') : t('et.preview')}
          </button>
          {!readOnly && (
            <button
              className="button primary"
              data-testid="et-save-btn"
              disabled={saving}
              onClick={() => void handleSave()}
              type="button"
            >
              {saving ? t('et.saving') : t('et.save')}
            </button>
          )}
        </div>
      </div>

      {readOnly && <p className="muted">{t('et.readOnlyHint')}</p>}
      {saveMessage && (
        <div className="panel" data-testid="et-save-ok" style={{ borderLeft: '3px solid var(--ok)', padding: '10px 14px' }}>
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="panel" role="alert" style={{ borderLeft: '3px solid var(--danger)', color: 'var(--danger)', padding: '10px 14px' }}>
          {saveError}
        </div>
      )}

      {/* 1. 基本信息与工作簿选项 */}
      <section className="panel">
        <h3>{t('et.section.basic')}</h3>
        <div className="et-basic-grid">
          <div className="field">
            <label htmlFor="et-name">{t('et.col.name')} *</label>
            <input
              data-testid="et-name"
              disabled={readOnly}
              id="et-name"
              maxLength={80}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              value={form.name}
            />
          </div>
          <div className="field">
            <label htmlFor="et-code">{t('et.field.code')}</label>
            <input
              data-testid="et-code"
              disabled={readOnly}
              id="et-code"
              maxLength={60}
              onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value }))}
              placeholder="erp-delivery"
              value={form.code || ''}
            />
          </div>
          <div className="field">
            <label htmlFor="et-customer">{t('mp.field.customer')}</label>
            <select
              data-testid="et-customer"
              disabled={readOnly}
              id="et-customer"
              onChange={(e) => setForm((prev) => ({ ...prev, customerId: e.target.value || null }))}
              value={form.customerId || ''}
            >
              {canWriteGlobal && <option value="">{t('et.scopeGlobal')}</option>}
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="et-status">{t('et.col.status')}</label>
            <select
              disabled={readOnly}
              id="et-status"
              onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value as 'active' | 'archived' }))}
              value={form.status || 'active'}
            >
              <option value="active">{t('ed.statusActive')}</option>
              <option value="archived">{t('ed.statusArchived')}</option>
            </select>
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="et-filename">{t('et.col.filename')}</label>
            <input
              data-testid="et-filename"
              disabled={readOnly}
              id="et-filename"
              maxLength={160}
              onChange={(e) => setForm((prev) => ({ ...prev, fileNamePattern: e.target.value }))}
              value={form.fileNamePattern || ''}
            />
            <div className="et-token-row">
              {EXPORT_FILENAME_VARIABLES.map((v) => {
                const label = translateOr(locale, `et.var.${v.token.slice(1, -1)}`, v.labelZh, v.labelEn)
                return (
                  <button
                    className="et-token-chip"
                    disabled={readOnly}
                    key={v.token}
                    onClick={() =>
                      setForm((prev) => ({ ...prev, fileNamePattern: `${prev.fileNamePattern || ''}${v.token}` }))
                    }
                    title={label}
                    type="button"
                  >
                    + {v.token}
                    {parentheses(locale, label)}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="et-desc">{t('ed.purpose')}</label>
            <input
              disabled={readOnly}
              id="et-desc"
              maxLength={500}
              onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
              value={form.description || ''}
            />
          </div>
        </div>
        <div className="et-check-row">
          <label className="et-check">
            <input
              checked={Boolean(form.isDefault)}
              data-testid="et-default"
              disabled={readOnly}
              onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
              type="checkbox"
            />
            {t('et.isDefault')}
          </label>
          <label className="et-check">
            <input
              checked={Boolean(form.includeLegacySheet)}
              disabled={readOnly}
              onChange={(e) => setForm((prev) => ({ ...prev, includeLegacySheet: e.target.checked }))}
              type="checkbox"
            />
            {t('et.includeLegacySheet')}
          </label>
          <label className="et-check">
            <input
              checked={form.includeReviewSheet !== false}
              disabled={readOnly}
              onChange={(e) => setForm((prev) => ({ ...prev, includeReviewSheet: e.target.checked }))}
              type="checkbox"
            />
            {t('et.includeReviewSheet')}
          </label>
        </div>
      </section>

      {/* 2. 工作表与列可视化设计 */}
      <section className="panel">
        <div className="et-list-bar">
          <h3 style={{ margin: 0 }}>{t('et.section.sheets')}</h3>
          {!readOnly && (
            <button className="button sm" data-testid="et-add-sheet" onClick={addSheet} type="button">
              {t('et.addSheet')}
            </button>
          )}
        </div>

        <div className="et-sheet-tabs">
          {form.sheets.map((sheet, idx) => (
            <div className={`et-sheet-tab ${idx === activeSheetIdx ? 'is-active' : ''}`} key={sheet.id}>
              <button onClick={() => setActiveSheetIdx(idx)} type="button">
                {sheet.name}
                <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>
                  {sheet.rowMode === 'summary' ? t('qd.tabs.summary') : countText(locale, 'et.sheetColCount', sheet.columns.length)}
                </span>
              </button>
              {!readOnly && form.sheets.length > 1 && (
                <button
                  aria-label={t('et.deleteSheet')}
                  className="et-sheet-del"
                  onClick={() => removeSheet(idx)}
                  title={t('et.deleteSheet')}
                  type="button"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>

        {activeSheet && (
          <div className="et-sheet-body">
            <div className="et-basic-grid">
              <div className="field">
                <label>{t('et.sheetName')}</label>
                <input
                  data-testid="et-sheet-name"
                  disabled={readOnly}
                  maxLength={31}
                  onChange={(e) => updateSheet(activeSheetIdx, { name: e.target.value })}
                  value={activeSheet.name}
                />
              </div>
              <div className="field">
                <label>{t('et.rowMode')}</label>
                <select
                  data-testid="et-sheet-mode"
                  disabled={readOnly}
                  onChange={(e) => updateSheet(activeSheetIdx, { rowMode: e.target.value as ExportRowMode })}
                  value={activeSheet.rowMode}
                >
                  {EXPORT_ROW_MODES.map((m) => (
                    <option key={m} value={m}>
                      {t(`et.rowMode.${m}`)}
                    </option>
                  ))}
                </select>
              </div>
              {activeSheet.rowMode !== 'summary' && (
                <div className="field">
                  <label>{t('et.sortBy')}</label>
                  <select
                    disabled={readOnly}
                    onChange={(e) => updateSheet(activeSheetIdx, { sortBy: e.target.value as ExportSortBy })}
                    value={activeSheet.sortBy || 'rowNo'}
                  >
                    {EXPORT_SORT_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {t(`et.sort.${s}`)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {activeSheet.rowMode === 'expand_candidates' && (
                <div className="field">
                  <label>{t('et.maxCandidates')}</label>
                  <input
                    disabled={readOnly}
                    max={20}
                    min={1}
                    onChange={(e) => updateSheet(activeSheetIdx, { maxCandidates: Math.max(1, Math.min(20, Number(e.target.value) || 5)) })}
                    type="number"
                    value={activeSheet.maxCandidates ?? 5}
                  />
                </div>
              )}
            </div>

            {activeSheet.rowMode !== 'summary' && (
              <>
                <div className="et-check-row" style={{ marginTop: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>{t('et.excludeStatuses')}{labelColon(locale)}</span>
                  {EXPORT_ROW_STATUSES.map((st) => (
                    <label className="et-check" key={st}>
                      <input
                        checked={(activeSheet.excludeStatuses ?? []).includes(st)}
                        disabled={readOnly}
                        onChange={() => toggleExcludedStatus(st)}
                        type="checkbox"
                      />
                      {t(`status.${st}`)}
                    </label>
                  ))}
                </div>
                <div className="et-check-row">
                  <label className="et-check">
                    <input
                      checked={activeSheet.freezeHeader !== false}
                      disabled={readOnly}
                      onChange={(e) => updateSheet(activeSheetIdx, { freezeHeader: e.target.checked })}
                      type="checkbox"
                    />
                    {t('et.freezeHeader')}
                  </label>
                  <label className="et-check">
                    <input
                      checked={Boolean(activeSheet.autoFilter)}
                      disabled={readOnly}
                      onChange={(e) => updateSheet(activeSheetIdx, { autoFilter: e.target.checked })}
                      type="checkbox"
                    />
                    {t('et.autoFilter')}
                  </label>
                  <label className="et-check">
                    <input
                      checked={activeSheet.zebraStripes !== false}
                      disabled={readOnly}
                      onChange={(e) => updateSheet(activeSheetIdx, { zebraStripes: e.target.checked })}
                      type="checkbox"
                    />
                    {t('et.zebraStripes')}
                  </label>
                </div>

                <ResizableTable storageKey="export-templates.editor.columns" style={{ marginTop: 12 }}>
                  <table className="et-col-table">
                    <thead>
                      <tr>
                        <th style={{ width: 64 }}>{t('et.col.order')}</th>
                        <th style={{ minWidth: 130 }}>{t('et.col.header')}</th>
                        <th style={{ minWidth: 210 }}>{t('et.col.source')}</th>
                        <th style={{ minWidth: 170 }}>{t('et.col.extra')}</th>
                        <th style={{ minWidth: 180 }}>{t('et.col.fallback')}</th>
                        <th style={{ width: 110 }}>{t('et.col.defaultValue')}</th>
                        <th style={{ width: 70 }}>{t('et.col.width')}</th>
                        <th style={{ width: 82 }}>{t('et.col.align')}</th>
                        {/* 内部列开关（清单第 194 节）：勾上的列在导出的 Excel 里是隐藏列，数据还在文件里，可取消隐藏 */}
                        <th style={{ width: 72 }}>{t('et.col.hidden')}</th>
                        {!readOnly && <th style={{ width: 64 }}>{t('et.action.delete')}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {activeSheet.columns.map((col, colIdx) => {
                        const meta = fieldMetaOf(col.source)
                        return (
                          <tr data-testid={`et-col-row-${colIdx}`} key={col.id}>
                            <td>
                              <div className="inline-actions" style={{ gap: 2 }}>
                                <button
                                  className="button sm"
                                  disabled={readOnly || colIdx === 0}
                                  onClick={() => moveColumn(colIdx, -1)}
                                  title={t('et.moveUp')}
                                  type="button"
                                >
                                  ↑
                                </button>
                                <button
                                  className="button sm"
                                  disabled={readOnly || colIdx === activeSheet.columns.length - 1}
                                  onClick={() => moveColumn(colIdx, 1)}
                                  title={t('et.moveDown')}
                                  type="button"
                                >
                                  ↓
                                </button>
                              </div>
                            </td>
                            <td>
                              <input
                                data-testid={`et-col-header-${colIdx}`}
                                disabled={readOnly}
                                onChange={(e) => updateColumn(colIdx, { header: e.target.value })}
                                value={col.header}
                              />
                            </td>
                            <td>
                              <select
                                data-testid={`et-col-source-${colIdx}`}
                                disabled={readOnly}
                                onChange={(e) => {
                                  const nextSource = e.target.value
                                  // 换数据源时「隐藏此列」跟着内部数据源的默认走（清单第 194 节）；
                                  // 使用者自己勾过（勾的值与旧数据源的默认不同）时不动
                                  const untouched = col.hidden === undefined || col.hidden === internalDefaultHidden(col.source)
                                  updateColumn(colIdx, { source: nextSource, ...(untouched ? { hidden: internalDefaultHidden(nextSource) } : {}) })
                                }}
                                value={col.source}
                              >
                                {groupedFields.map((g) => (
                                  <optgroup key={g.group} label={g.label}>
                                    {g.items.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {fieldLabel(locale, opt)}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                              </select>
                            </td>
                            <td>
                              {meta?.extra === 'rawKey' && (
                                <input
                                  disabled={readOnly}
                                  onChange={(e) => updateColumn(colIdx, { rawKey: e.target.value })}
                                  placeholder={t('et.ph.rawKey')}
                                  value={col.rawKey || ''}
                                />
                              )}
                              {meta?.extra === 'paramKey' && (
                                <input
                                  disabled={readOnly}
                                  onChange={(e) => updateColumn(colIdx, { paramKey: e.target.value })}
                                  placeholder={t('et.ph.paramKey')}
                                  value={col.paramKey || ''}
                                />
                              )}
                              {meta?.extra === 'constant' && (
                                <input
                                  disabled={readOnly}
                                  onChange={(e) => updateColumn(colIdx, { constant: e.target.value })}
                                  placeholder={t('et.ph.constant')}
                                  value={col.constant || ''}
                                />
                              )}
                              {meta?.extra === 'template' && (
                                <input
                                  disabled={readOnly}
                                  onChange={(e) => updateColumn(colIdx, { template: e.target.value })}
                                  placeholder="{resolved.manufacturer} / {resolved.manufacturerPN}"
                                  value={col.template || ''}
                                />
                              )}
                              {meta?.extra === 'candidateRank' && activeSheet.rowMode !== 'expand_candidates' && (
                                <input
                                  disabled={readOnly}
                                  max={20}
                                  min={1}
                                  onChange={(e) => updateColumn(colIdx, { candidateRank: Math.max(1, Number(e.target.value) || 1) })}
                                  title={t('et.ph.candidateRank')}
                                  type="number"
                                  value={col.candidateRank ?? 1}
                                />
                              )}
                              {(!meta?.extra || (meta.extra === 'candidateRank' && activeSheet.rowMode === 'expand_candidates')) && (
                                <span className="muted" style={{ fontSize: 12 }}>—</span>
                              )}
                            </td>
                            <td>
                              <select
                                disabled={readOnly}
                                onChange={(e) => updateColumn(colIdx, { fallback: e.target.value || undefined })}
                                value={col.fallback || ''}
                              >
                                <option value="">{t('et.noFallback')}</option>
                                {groupedFields.map((g) => (
                                  <optgroup key={g.group} label={g.label}>
                                    {g.items.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {fieldLabel(locale, opt)}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                              </select>
                            </td>
                            <td>
                              <input
                                disabled={readOnly}
                                onChange={(e) => updateColumn(colIdx, { defaultValue: e.target.value })}
                                placeholder={t('et.ph.optional')}
                                value={col.defaultValue || ''}
                              />
                            </td>
                            <td>
                              <input
                                disabled={readOnly}
                                max={80}
                                min={6}
                                onChange={(e) => updateColumn(colIdx, { width: Math.max(6, Math.min(80, Number(e.target.value) || 16)) })}
                                type="number"
                                value={col.width ?? 16}
                              />
                            </td>
                            <td>
                              <select
                                disabled={readOnly}
                                onChange={(e) => updateColumn(colIdx, { align: e.target.value as 'left' | 'center' | 'right' })}
                                value={col.align || 'left'}
                              >
                                {EXPORT_ALIGNMENTS.map((a) => (
                                  <option key={a} value={a}>
                                    {t(`et.align.${a}`)}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              {/* 显示的是有效值：模板里没写 hidden 的列按「数据源是内部的就隐藏」理解；勾选写入显式值 */}
                              <input
                                aria-label={t('et.col.hidden')}
                                checked={col.hidden ?? internalDefaultHidden(col.source)}
                                data-testid={`et-col-hidden-${colIdx}`}
                                disabled={readOnly}
                                onChange={(e) => updateColumn(colIdx, { hidden: e.target.checked })}
                                title={t('et.col.hidden')}
                                type="checkbox"
                              />
                            </td>
                            {!readOnly && (
                              <td>
                                <button className="button sm danger" onClick={() => removeColumn(colIdx)} type="button">
                                  {t('et.deleteShort')}
                                </button>
                              </td>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ResizableTable>

                {!readOnly && (
                  <div style={{ marginTop: 10 }}>
                    <button className="button sm" data-testid="et-add-col" onClick={addColumn} type="button">
                      {t('et.addColumn')}
                    </button>
                  </div>
                )}
              </>
            )}

            {activeSheet.rowMode === 'summary' && (
              <p className="muted" style={{ marginTop: 10 }}>
                {t('et.summaryHint')}
              </p>
            )}
          </div>
        )}
      </section>

      {/* 3. 实时预览面板 */}
      <section className="panel" data-testid="et-preview-panel">
        <div className="et-list-bar">
          <div>
            <h3 style={{ margin: 0 }}>{t('et.preview')}</h3>
            {preview && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {t('et.outputFilename')}
                {labelColon(locale)}
                <code data-testid="et-preview-filename">{preview.filename}</code>
              </div>
            )}
          </div>
          <div className="inline-actions">
            <select
              aria-label={t('et.previewSource')}
              onChange={(e) => {
                setPreviewBomId(e.target.value)
                void runPreview(form, e.target.value)
              }}
              value={previewBomId}
            >
              <option value="">{t('et.previewSampleMock')}</option>
              {boms.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                  {parentheses(locale, b.customerName)}
                </option>
              ))}
            </select>
            <button className="button sm" disabled={previewBusy} onClick={() => void runPreview(form, previewBomId)} type="button">
              {t('et.refreshPreview')}
            </button>
          </div>
        </div>

        {previewError && (
          <p className="ap-error" role="alert">
            {previewError}
          </p>
        )}

        {preview && (
          <>
            <div className="et-sheet-tabs" style={{ marginTop: 10 }}>
              {preview.sheets.map((s, idx) => (
                <div className={`et-sheet-tab ${idx === previewSheetIdx ? 'is-active' : ''}`} key={`${s.id}-${idx}`}>
                  <button onClick={() => setPreviewSheetIdx(idx)} type="button">
                    {countText(locale, 'et.previewSheetRows', s.totalRows, { name: s.name })}
                  </button>
                </div>
              ))}
            </div>
            {activePreviewSheet && (
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table>
                  <thead>
                    <tr>
                      {activePreviewSheet.headers.map((h, i) => (
                        <th key={`${h}-${i}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activePreviewSheet.rows.length === 0 ? (
                      <tr>
                        <td className="muted" colSpan={Math.max(1, activePreviewSheet.headers.length)} style={{ textAlign: 'center', padding: 18 }}>
                          {t('et.previewEmpty')}
                        </td>
                      </tr>
                    ) : (
                      activePreviewSheet.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cell === '' ? <span className="muted">—</span> : String(cell)}</td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
