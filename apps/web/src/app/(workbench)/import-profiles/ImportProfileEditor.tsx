'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { translateOr } from '@/i18n/bilingual'
import { translate } from '@/i18n/dictionaries'
import { labelColon, listSeparator, parentheses } from '@/i18n/format'
import { useLocale, useT } from '@/i18n/I18nProvider'
import {
  IMPORT_FIELD_LABELS,
  IMPORT_ROW_FILTER_TYPES,
  IMPORT_TARGET_FIELDS,
  type BomPreviewResult,
  type ImportColumnMapping,
  type ImportDerivedField,
  type ImportProfileView,
  type ImportRowFilter,
  type ImportSpec,
  type ImportTargetField,
} from '@/modules/bom/client'

type CustomerOption = { id: string; name: string }
type Mode = 'create' | 'edit'

const makeId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`
// 还没选文件时的空表头：放在模块级，保证引用稳定（放进组件里每次渲染都是新数组）
const NO_HEADERS: string[] = []

// 两条最常用的行过滤，一键加上（设计器里仍可改来源列与关键字）
const PRESET_FILTERS: Array<{ key: 'skipTotal' | 'skipDnp'; build: (sources: string[]) => ImportRowFilter }> = [
  { key: 'skipTotal', build: (sources) => ({ id: makeId('f'), type: 'contains', sources, value: '合计|小计|总计|total|subtotal' }) },
  { key: 'skipDnp', build: (sources) => ({ id: makeId('f'), type: 'dnp', sources }) },
]

export const ImportProfileEditor = ({
  mode,
  profileId,
  initial,
  customers,
  canWrite,
}: {
  mode: Mode
  profileId?: string
  initial: { profileName: string; customerId: string | null; description: string; isDefault: boolean; spec: ImportSpec }
  customers: CustomerOption[]
  canWrite: boolean
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  // 目标字段的叫法在词典里（ip.targetField.*），词典里没有时退回导入规格自带的中英叫法
  const label = (field: ImportTargetField) =>
    translateOr(locale, `ip.targetField.${field}`, IMPORT_FIELD_LABELS[field].zh, IMPORT_FIELD_LABELS[field].en)

  const [profileName, setProfileName] = useState(initial.profileName)
  const [customerId, setCustomerId] = useState(initial.customerId ?? '')
  const [description, setDescription] = useState(initial.description)
  const [isDefault, setIsDefault] = useState(initial.isDefault)
  const [spec, setSpec] = useState<ImportSpec>(initial.spec)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<BomPreviewResult | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [sheetChoice, setSheetChoice] = useState<string>('__auto__')
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  const readOnly = !canWrite
  // 派生数组统一 memo：`spec.columns ?? []` 每次渲染都是新数组，直接当依赖会让下面的回调与 effect 帧帧重建
  const columns = useMemo(() => spec.columns ?? [], [spec.columns])
  const rowFilters = useMemo(() => spec.rowFilters ?? [], [spec.rowFilters])
  const derivedFields = useMemo(() => spec.derivedFields ?? [], [spec.derivedFields])
  const requiredFields = useMemo(() => spec.requiredFields ?? [], [spec.requiredFields])

  // 当前预览涉及的 sheet（规格指定了就按规格，否则按自动识别的那个）
  const activeSheet = preview?.sheets.find((sheet) => sheet.name === preview.activeSheet) ?? null
  // 下拉里能选的原始列：以当前 sheet 的表头为准；还没选文件时让用户手填（用 datalist 兼容两种情况）
  const headerOptions = useMemo(() => activeSheet?.headers ?? NO_HEADERS, [activeSheet])

  // 组装提交 / 预览用的规格：只依赖 spec 与工作表选择本身
  const buildSpec = useCallback((): ImportSpec => {
    const next: ImportSpec = { version: 1 }
    if (sheetChoice !== '__auto__') {
      next.sheet = { name: sheetChoice, headerRow: spec.sheet?.headerRow, dataOffset: spec.sheet?.dataOffset }
    } else if (spec.sheet?.pattern) {
      next.sheet = { ...spec.sheet }
    } else if (spec.sheet?.headerRow || spec.sheet?.dataOffset) {
      next.sheet = { headerRow: spec.sheet?.headerRow, dataOffset: spec.sheet?.dataOffset }
    }
    if (spec.columns && spec.columns.length > 0) next.columns = spec.columns
    if (spec.rowFilters && spec.rowFilters.length > 0) next.rowFilters = spec.rowFilters
    if (spec.derivedFields && spec.derivedFields.length > 0) next.derivedFields = spec.derivedFields
    if (spec.requiredFields && spec.requiredFields.length > 0) next.requiredFields = spec.requiredFields
    if (spec.preprocessRules) next.preprocessRules = spec.preprocessRules
    return next
  }, [sheetChoice, spec])

  const runPreview = useCallback(
    async (draft: ImportSpec, target: File | null, sheet: string) => {
      if (!target) return
      setPreviewBusy(true)
      setPreviewError('')
      try {
        const form = new FormData()
        form.set('file', target)
        form.set('spec', JSON.stringify(draft))
        if (customerId) form.set('customerId', customerId)
        const res = await fetch('/api/bom/import/preview', { method: 'POST', body: form })
        const data = (await res.json().catch(() => ({}))) as { preview?: BomPreviewResult; message?: string }
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
        if (data.preview) setPreview(data.preview)
        // 自动把下拉切到实际解析的那个 sheet
        if (sheet === '__auto__' && data.preview?.activeSheet) setSheetChoice(data.preview.activeSheet)
      } catch (err) {
        // 回调里按语言取词用 translate(locale, …)：locale 是稳定的字符串，t 每次渲染都是新函数、放不进依赖
        setPreviewError(err instanceof Error ? err.message : translate(locale, 'ed.previewFailed'))
      } finally {
        setPreviewBusy(false)
      }
    },
    [customerId, locale],
  )

  // 文件或规格变了就重新预览（防抖 400ms；没选文件时不请求）
  const firstRun = useRef(true)
  useEffect(() => {
    if (!file) return
    const timer = setTimeout(() => void runPreview(buildSpec(), file, sheetChoice), firstRun.current ? 0 : 400)
    firstRun.current = false
    return () => clearTimeout(timer)
  }, [file, buildSpec, sheetChoice, runPreview])

  const patchSpec = (patch: Partial<ImportSpec>) => setSpec((prev) => ({ ...prev, ...patch, version: 1 }))

  const adoptSuggestions = () => {
    if (!activeSheet) return
    const fresh = activeSheet.suggestedColumns.map((column) => ({ ...column, id: makeId('c') }))
    // 同一目标字段已有映射的以现有为准，建议只补空缺
    const existing = new Set(columns.map((column) => column.target))
    patchSpec({ columns: [...columns, ...fresh.filter((column) => !existing.has(column.target))] })
  }

  const handleSave = async () => {
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const url = mode === 'create' ? '/api/import-profiles' : `/api/import-profiles/${profileId}`
      const res = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileName, customerId: customerId || null, description, isDefault, spec: buildSpec() }),
      })
      const data = (await res.json().catch(() => ({}))) as { profile?: ImportProfileView; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setSaveMessage(t('ip.saved'))
      if (mode === 'create' && data.profile?.id) router.push(`/import-profiles/${data.profile.id}`)
      router.refresh()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('ed.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const updateColumn = (index: number, patch: Partial<ImportColumnMapping>) =>
    patchSpec({ columns: columns.map((column, i) => (i === index ? { ...column, ...patch } : column)) })
  const removeColumn = (index: number) => patchSpec({ columns: columns.filter((_, i) => i !== index) })
  const updateFilter = (index: number, patch: Partial<ImportRowFilter>) =>
    patchSpec({ rowFilters: rowFilters.map((filter, i) => (i === index ? { ...filter, ...patch } : filter)) })
  const removeFilter = (index: number) => patchSpec({ rowFilters: rowFilters.filter((_, i) => i !== index) })
  const updateDerived = (index: number, patch: Partial<ImportDerivedField>) =>
    patchSpec({ derivedFields: derivedFields.map((field, i) => (i === index ? { ...field, ...patch } : field)) })
  const removeDerived = (index: number) => patchSpec({ derivedFields: derivedFields.filter((_, i) => i !== index) })
  const toggleRequired = (field: ImportTargetField) =>
    patchSpec({ requiredFields: requiredFields.includes(field) ? requiredFields.filter((item) => item !== field) : [...requiredFields, field] })

  const addPresetFilter = (key: 'skipTotal' | 'skipDnp') => {
    const source = key === 'skipTotal' ? headerOptions.find((header) => /序号|编号|no\.?|item/i.test(header)) ?? headerOptions[0] : undefined
    const sources = key === 'skipDnp' ? headerOptions.filter((header) => /贴装|装配|备注|说明|dnp|mount|note|comment/i.test(header)) : source ? [source] : []
    patchSpec({ rowFilters: [...rowFilters, PRESET_FILTERS.find((item) => item.key === key)!.build(sources)] })
  }

  const listId = useMemo(() => `ip-headers-${makeId('l')}`, [])

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <Link className="muted" href="/import-profiles" style={{ fontSize: 13 }}>
            {t('ip.back')}
          </Link>
          <h1 style={{ marginTop: 4 }}>{profileName.trim() || t('ip.new')}</h1>
        </div>
        <div className="inline-actions">
          {!readOnly && (
            <button className="button primary" data-testid="ip-save" disabled={saving} onClick={() => void handleSave()} type="button">
              {saving ? t('ip.saving') : t('ip.save')}
            </button>
          )}
        </div>
      </div>

      {readOnly && <p className="muted">{t('ip.readOnlyHint')}</p>}
      {saveMessage && (
        <div className="panel" data-testid="ip-save-ok" style={{ borderLeft: '3px solid var(--ok)', padding: '10px 14px' }}>
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="panel" role="alert" style={{ borderLeft: '3px solid var(--danger)', color: 'var(--danger)', padding: '10px 14px' }}>
          {saveError}
        </div>
      )}

      {/* 1. 基本信息 */}
      <section className="panel">
        <div className="et-basic-grid">
          <div className="field">
            <label htmlFor="ip-name">{t('ip.field.name')} *</label>
            <input data-testid="ip-name" disabled={readOnly} id="ip-name" maxLength={80} onChange={(e) => setProfileName(e.target.value)} value={profileName} />
          </div>
          <div className="field">
            <label htmlFor="ip-customer">{t('ip.col.customer')} *</label>
            <select data-testid="ip-customer" disabled={readOnly} id="ip-customer" onChange={(e) => setCustomerId(e.target.value)} value={customerId}>
              <option value="">{t('import.pickCustomer')}</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="ip-desc">{t('ed.purpose')}</label>
            <input disabled={readOnly} id="ip-desc" maxLength={500} onChange={(e) => setDescription(e.target.value)} value={description} />
          </div>
        </div>
        <label className="et-check" style={{ marginTop: 10 }}>
          <input checked={isDefault} data-testid="ip-default" disabled={readOnly} onChange={(e) => setIsDefault(e.target.checked)} type="checkbox" />
          {t('ip.defaultLabel')}
        </label>
      </section>

      {/* 2. 试一试：选文件 → 实时预览 */}
      <section className="panel" data-testid="ip-preview-panel">
        <div className="et-list-bar">
          <div>
            <h3 style={{ margin: 0 }}>{t('ip.section.file')}</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
              {t('ip.file.hint')}
            </p>
          </div>
          <div className="inline-actions">
            <input
              accept=".xlsx,.xlsm"
              data-testid="ip-file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              ref={fileInput}
              style={{ display: 'none' }}
              type="file"
            />
            <button className="button sm" data-testid="ip-pick-file" disabled={previewBusy} onClick={() => fileInput.current?.click()} type="button">
              {previewBusy ? t('import.parsing') : file ? file.name : t('ip.pickFile')}
            </button>
            {file && (
              <button
                className="button sm"
                onClick={() => {
                  setFile(null)
                  setPreview(null)
                  if (fileInput.current) fileInput.current.value = ''
                }}
                type="button"
              >
                {t('ip.clear')}
              </button>
            )}
          </div>
        </div>

        <datalist id={listId}>
          {headerOptions.map((header) => (
            <option key={header} value={header} />
          ))}
        </datalist>

        {previewError && (
          <p className="ap-error" role="alert">
            {previewError}
          </p>
        )}

        {preview && (
          <>
            <div className="et-basic-grid">
              <div className="field">
                <label htmlFor="ip-sheet">{t('ip.sheet')}</label>
                <select data-testid="ip-sheet" disabled={readOnly} id="ip-sheet" onChange={(e) => setSheetChoice(e.target.value)} value={sheetChoice}>
                  <option value="__auto__">{t('ip.sheet.auto')}</option>
                  {preview.sheets.map((sheet) => (
                    <option key={sheet.name} value={sheet.name}>
                      {sheet.name}
                      {sheet.headerRow ? parentheses(locale, `${t('ip.headerRow')} ${sheet.headerRow}`) : parentheses(locale, t('ip.notDetected'))}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ip-header-row">{t('ip.headerRow')}</label>
                <input
                  data-testid="ip-header-row"
                  disabled={readOnly}
                  id="ip-header-row"
                  max={200}
                  min={1}
                  onChange={(e) => patchSpec({ sheet: { ...spec.sheet, headerRow: Number(e.target.value) || undefined } })}
                  placeholder={activeSheet?.headerRow ? String(activeSheet.headerRow) : t('ip.headerRow.auto')}
                  type="number"
                  value={spec.sheet?.headerRow ?? ''}
                />
              </div>
            </div>

            <p className="muted" data-testid="ip-preview-stats" style={{ fontSize: 13 }}>
              {t('ip.preview.stats')
                .replace('{parsed}', String(preview.totalParsed))
                .replace('{skipped}', String(preview.totalSkipped))
                .replace('{after}', String(preview.totalAfterFilter))}
              {preview.specSource === 'suggested' && <span className="badge info" style={{ marginLeft: 8 }}>{t('ip.preview.usingSuggestions')}</span>}
            </p>

            <ResizableTable storageKey="import-profiles.editor.preview">
              <table>
                <thead>
                  <tr>
                    <th>{t('field.rowNo')}</th>
                    <th>{t('field.refdes')}</th>
                    <th>{t('bom.col.customerCode')}</th>
                    <th>{t('field.manufacturerPN')}</th>
                    <th>{t('field.description')}</th>
                    <th>{t('field.qty')}</th>
                    <th>{t('field.package')}</th>
                    <th>{t('gov.col.category')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.length === 0 ? (
                    <tr>
                      <td className="muted" colSpan={8} style={{ padding: 18, textAlign: 'center' }}>
                        {activeSheet?.headerRow ? t('ip.preview.noRows') : t('ip.preview.noSheet')}
                      </td>
                    </tr>
                  ) : (
                    preview.rows.map((row) => (
                      <tr data-testid="ip-preview-row" key={row.rowNo}>
                        <td className="muted">{row.rowNo}</td>
                        <td>{row.refdes || <span className="muted">—</span>}</td>
                        <td>{row.customerPN || <span className="muted">—</span>}</td>
                        <td>{row.manufacturerPN || <span className="muted">—</span>}</td>
                        <td>{row.description || <span className="muted">—</span>}</td>
                        <td>{row.qty ?? <span className="muted">—</span>}</td>
                        <td>{row.package || <span className="muted">—</span>}</td>
                        <td>{row.category || <span className="muted">—</span>}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ResizableTable>

            {preview.skippedRows.length > 0 && (
              <p className="muted" data-testid="ip-skipped" style={{ fontSize: 12, marginTop: 8 }}>
                {t('ip.preview.skippedTitle')}
                {labelColon(locale)}
                {preview.skippedRows.map((item) => t('ip.preview.row').replace('{n}', String(item.rowNo))).join(listSeparator(locale))}
              </p>
            )}
            {preview.warnings.map((warning) => (
              <p className="ap-error" key={warning} role="alert">
                {warning}
              </p>
            ))}
          </>
        )}
      </section>

      {/* 3. 列映射 */}
      <section className="panel">
        <div className="et-list-bar">
          <h3 style={{ margin: 0 }}>{t('ip.section.columns')}</h3>
          {!readOnly && activeSheet && activeSheet.suggestedColumns.length > 0 && (
            <button className="button sm" data-testid="ip-adopt" onClick={adoptSuggestions} type="button">
              {t('ip.adoptSuggestions').replace('{n}', String(activeSheet.suggestedColumns.length))}
            </button>
          )}
        </div>
        {columns.length === 0 && (
          <p className="muted" style={{ fontSize: 13 }}>
            {activeSheet ? (activeSheet.suggestedColumns.length > 0 ? '' : t('ip.noSuggestions')) : t('ip.noMappingHint')}
          </p>
        )}
        <ResizableTable storageKey="import-profiles.editor.columns">
          <table className="et-col-table">
            <thead>
              <tr>
                <th style={{ minWidth: 150 }}>{t('ip.col.target')}</th>
                <th style={{ minWidth: 240 }}>{t('ip.col.sources')}</th>
                <th style={{ minWidth: 120 }}>{t('ip.col.mode')}</th>
                <th style={{ minWidth: 260 }}>{t('ip.col.clean')}</th>
                {!readOnly && <th style={{ width: 64 }} />}
              </tr>
            </thead>
            <tbody>
              {columns.map((column, index) => (
                <tr data-testid={`ip-col-${index}`} key={column.id}>
                  <td>
                    <select disabled={readOnly} onChange={(e) => updateColumn(index, { target: e.target.value as ImportTargetField })} value={column.target}>
                      {IMPORT_TARGET_FIELDS.map((field) => (
                        <option key={field} value={field}>
                          {label(field)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      disabled={readOnly}
                      list={listId}
                      onChange={(e) => updateColumn(index, { sources: e.target.value.split('|').map((item) => item.trim()).filter(Boolean) })}
                      placeholder={t('ip.ph.sources')}
                      value={column.sources.join('|')}
                    />
                  </td>
                  <td>
                    <select disabled={readOnly} onChange={(e) => updateColumn(index, { mode: e.target.value as 'priority' | 'concat' })} value={column.mode ?? 'priority'}>
                      <option value="priority">{t('ip.mode.priority')}</option>
                      <option value="concat">{t('ip.mode.concat')}</option>
                    </select>
                  </td>
                  <td>
                    <div className="inline-actions" style={{ gap: 4 }}>
                      <input disabled={readOnly} onChange={(e) => updateColumn(index, { find: e.target.value || undefined })} placeholder={t('ip.ph.find')} style={{ minWidth: 0, width: '100%' }} value={column.find ?? ''} />
                      <span className="muted">→</span>
                      <input disabled={readOnly} onChange={(e) => updateColumn(index, { replace: e.target.value })} placeholder={t('ip.ph.replace')} style={{ minWidth: 0, width: '100%' }} value={column.replace ?? ''} />
                    </div>
                  </td>
                  {!readOnly && (
                    <td>
                      <button className="button sm danger" onClick={() => removeColumn(index)} type="button">
                        {t('ip.deleteShort')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
        {!readOnly && (
          <div style={{ marginTop: 10 }}>
            <button
              className="button sm"
              data-testid="ip-add-col"
              onClick={() => patchSpec({ columns: [...columns, { id: makeId('c'), target: 'manufacturerPN', sources: headerOptions.slice(0, 1), mode: 'priority' }] })}
              type="button"
            >
              {t('ip.addColumn')}
            </button>
          </div>
        )}
      </section>

      {/* 4. 行过滤 */}
      <section className="panel">
        <div className="et-list-bar">
          <h3 style={{ margin: 0 }}>{t('ip.section.filters')}</h3>
          {!readOnly && (
            <div className="inline-actions">
              <button className="button sm" data-testid="ip-skip-total" onClick={() => addPresetFilter('skipTotal')} type="button">
                {t('ip.filter.skipTotal')}
              </button>
              <button className="button sm" data-testid="ip-skip-dnp" onClick={() => addPresetFilter('skipDnp')} type="button">
                {t('ip.filter.skipDnp')}
              </button>
            </div>
          )}
        </div>
        <ResizableTable storageKey="import-profiles.editor.filters">
          <table className="et-col-table">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>{t('ip.filter.type')}</th>
                <th style={{ minWidth: 240 }}>{t('ip.filter.colSources')}</th>
                <th style={{ minWidth: 200 }}>{t('ip.filter.keywords')}</th>
                {!readOnly && <th style={{ width: 64 }} />}
              </tr>
            </thead>
            <tbody>
              {rowFilters.length === 0 ? (
                <tr>
                  <td className="muted" colSpan={readOnly ? 3 : 4} style={{ padding: 14, textAlign: 'center' }}>
                    {t('ip.filter.empty')}
                  </td>
                </tr>
              ) : (
                rowFilters.map((filter, index) => (
                  <tr data-testid={`ip-filter-${index}`} key={filter.id}>
                    <td>
                      <select disabled={readOnly} onChange={(e) => updateFilter(index, { type: e.target.value as ImportRowFilter['type'] })} value={filter.type}>
                        {IMPORT_ROW_FILTER_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {t(`ip.ft.${type}`)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        disabled={readOnly}
                        list={listId}
                        onChange={(e) => updateFilter(index, { sources: e.target.value.split('|').map((item) => item.trim()).filter(Boolean) })}
                        placeholder={t('ip.ph.sourcesShort')}
                        value={(filter.sources ?? []).join('|')}
                      />
                    </td>
                    <td>
                      <input disabled={readOnly} onChange={(e) => updateFilter(index, { value: e.target.value || undefined })} value={filter.value ?? ''} />
                    </td>
                    {!readOnly && (
                      <td>
                        <button className="button sm danger" onClick={() => removeFilter(index)} type="button">
                          {t('ip.deleteShort')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ResizableTable>
        {!readOnly && (
          <div style={{ marginTop: 10 }}>
            <button
              className="button sm"
              data-testid="ip-add-filter"
              onClick={() => patchSpec({ rowFilters: [...rowFilters, { id: makeId('f'), type: 'contains', sources: [], value: '' }] })}
              type="button"
            >
              {t('ip.addFilter')}
            </button>
          </div>
        )}
      </section>

      {/* 5. 推导字段 */}
      <section className="panel">
        <div className="et-list-bar">
          <h3 style={{ margin: 0 }}>{t('ip.section.derived')}</h3>
          {!readOnly && (
            <button
              className="button sm"
              data-testid="ip-derived-qty"
              disabled={derivedFields.some((field) => field.type === 'refdes_count')}
              onClick={() => {
                const refdesSource = columns.find((column) => column.target === 'refdes')?.sources[0] ?? headerOptions.find((header) => /位号|refdes/i.test(header)) ?? ''
                patchSpec({ derivedFields: [...derivedFields, { id: makeId('d'), type: 'refdes_count', target: 'qty', source: refdesSource || undefined }] })
              }}
              type="button"
            >
              {t('ip.derived.refdesCount')}
            </button>
          )}
        </div>
        {derivedFields.length > 0 && (
          <ResizableTable storageKey="import-profiles.editor.derived">
            <table className="et-col-table">
              <thead>
                <tr>
                  <th>{t('ip.derived.colRule')}</th>
                  <th>{t('ip.derived.colTarget')}</th>
                  <th>{t('ip.derived.colSource')}</th>
                  {!readOnly && <th style={{ width: 64 }} />}
                </tr>
              </thead>
              <tbody>
                {derivedFields.map((field, index) => (
                  <tr data-testid={`ip-derived-${index}`} key={field.id}>
                    <td>{field.type === 'refdes_count' ? t('ip.derived.refdesCount') : field.type}</td>
                    <td>
                      <select disabled={readOnly} onChange={(e) => updateDerived(index, { target: e.target.value as ImportTargetField })} value={field.target}>
                        {IMPORT_TARGET_FIELDS.map((target) => (
                          <option key={target} value={target}>
                            {label(target)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input disabled={readOnly} list={listId} onChange={(e) => updateDerived(index, { source: e.target.value || undefined })} value={field.source ?? ''} />
                    </td>
                    {!readOnly && (
                      <td>
                        <button className="button sm danger" onClick={() => removeDerived(index)} type="button">
                          {t('ip.deleteShort')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        )}
      </section>

      {/* 6. 必填字段 */}
      <section className="panel">
        <h3>{t('ip.section.required')}</h3>
        <div className="et-check-row">
          {IMPORT_TARGET_FIELDS.map((field) => (
            <label className="et-check" key={field}>
              <input checked={requiredFields.includes(field)} data-testid={`ip-required-${field}`} disabled={readOnly} onChange={() => toggleRequired(field)} type="checkbox" />
              {label(field)}
            </label>
          ))}
        </div>
      </section>
    </div>
  )
}
