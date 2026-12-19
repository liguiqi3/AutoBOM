import { CONFIDENCE_META, UNMATCHED_REASON_META, classifyConfidence, layerNumbersOf, type ConfidenceLevel, type UnmatchedReason } from '@autobom/core'
import ExcelJS from 'exceljs'

import type { Locale } from '@/i18n/config'
import { listSeparator } from '@/i18n/format'
import { formatDateTime } from '@/lib/utils/datetime'
import { confidenceText, reasonSummaryText, unmatchedReasonText } from '@/modules/matching'

import {
  exportHtmlLang,
  exportMatchSourceText,
  exportReviewActionText,
  exportRowStatusText,
  exportText,
  isInternalExportSource,
  localizeExportTemplate,
} from './exportLabels'
import { layerLabel } from './rowLayers'
import type {
  ExportColumnConfig,
  ExportPreviewResult,
  ExportPreviewSheet,
  ExportSheetConfig,
  ExportSortBy,
  ExportTemplateInput,
} from './exportTemplateSchema'

// 纯函数导出模板求值与 Excel 渲染引擎（零数据库依赖，可独立单测）。
// 导出 Worker 与工作台实时预览共用同一份 evaluateExportTemplate，保证预览与下载出来的 Excel 完全一致。

export type TemplateMaterialInfo = {
  materialCode?: string | null
  normalizedName?: string | null
  manufacturerPN?: string | null
  manufacturer?: string | null
  lifecycleStatus?: string | null
  category?: string | null
  parameters?: Record<string, unknown>
}

export type TemplateCandidateInfo = {
  materialId: string
  rank: number
  score: number
  matchSource: string
  reasonSummary?: string
  material?: TemplateMaterialInfo | null
}

export type TemplateReviewInfo = {
  action: string
  comment: string
  reviewedAt: string
  reviewer: string
  material?: TemplateMaterialInfo | null
}

export type TemplateRowInfo = {
  id: string
  rowNo: number
  rawData?: unknown
  customerPartNumber?: string | null
  manufacturerPN?: string | null
  description?: string | null
  refdes?: string | null
  qty?: number | null
  packageRaw?: string | null
  layer?: string | null
  normalizedData?: unknown
  currentStatus?: string | null
}

export type TemplateEvaluationInput = {
  bomName: string
  customerName: string
  projectName?: string
  exportDate?: Date
  openRows?: number
  rows: TemplateRowInfo[]
  candidatesByRow: Map<string, TemplateCandidateInfo[]>
  reviewsByRow?: Map<string, TemplateReviewInfo>
}

// 行状态、确认动作、匹配来源的叫法不写在这里：按导出语言从词典取（exportLabels.ts），与工作台的状态标记、复核按钮是同一个说法

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const cleanStr = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  const s = String(value).trim()
  return s && s !== 'undefined' && s !== 'null' ? s : ''
}

const baseFilename = (name: string) => {
  const cleaned = name.trim() || 'BOM'
  const dot = cleaned.lastIndexOf('.')
  return dot > 0 ? cleaned.slice(0, dot) : cleaned
}

const formatCompactDate = (date: Date) => {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

// 清洗文件名里的非法路径字符与控制字符，避免 Windows/Linux 路径穿越或下载失败
export const renderExportFileName = (
  pattern: string | undefined,
  vars: { bomName: string; customerName: string; templateName: string; date?: Date },
): string => {
  const date = vars.date ?? new Date()
  const raw = (pattern?.trim() || '{bomName}_{template}_{date}')
    .replaceAll('{bomName}', baseFilename(vars.bomName))
    .replaceAll('{customer}', vars.customerName.trim() || 'customer')
    .replaceAll('{template}', vars.templateName.trim() || 'export')
    .replaceAll('{date}', formatCompactDate(date))
  const safe = raw
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  const finalBase = safe || 'BOM_export'
  return finalBase.toLowerCase().endsWith('.xlsx') ? finalBase : `${finalBase}.xlsx`
}

// 清洗 Excel 工作表名：去非法字符、截断到 31 字符、同工作簿内去重
export const sanitizeSheetName = (name: string, used: Set<string>): string => {
  const base = (name.replace(/[\\/?*[\]:]+/g, '_').trim() || 'Sheet').slice(0, 31)
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  for (let i = 2; i < 100; i += 1) {
    const suffix = `_${i}`
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }
  const fallback = `Sheet_${used.size + 1}`
  used.add(fallback)
  return fallback
}

type CellContext = {
  row: TemplateRowInfo
  candidates: TemplateCandidateInfo[]
  activeCandidate: TemplateCandidateInfo | null
  review: TemplateReviewInfo | null
  meta: { customerName: string; bomName: string; projectName: string; exportDate: string }
}

const resolveSingleSource = (
  key: string,
  ctx: CellContext,
  opts: Pick<ExportColumnConfig, 'rawKey' | 'paramKey' | 'constant' | 'template' | 'candidateRank'>,
  locale: Locale,
): string | number => {
  const { row, candidates, review, meta } = ctx
  const normalized = asRecord(row.normalizedData)
  const hints = asRecord(normalized.parameterHints)
  const raw = asRecord(row.rawData)

  // 取候选：展开候选模式下用当前候选；单行模式下按 candidateRank（默认第 1）
  const pickCandidate = () => {
    if (ctx.activeCandidate) return ctx.activeCandidate
    const wantedRank = opts.candidateRank ?? 1
    return candidates.find((c) => c.rank === wantedRank) ?? candidates[wantedRank - 1] ?? null
  }
  const topCandidate = candidates[0] ?? null
  const reviewMaterial = review?.material ?? null
  const resolvedMaterial = reviewMaterial ?? topCandidate?.material ?? null

  switch (key) {
    case 'row.rowNo':
      return row.rowNo
    case 'row.refdes':
      return cleanStr(row.refdes)
    case 'row.customerPN':
      return cleanStr(row.customerPartNumber)
    case 'row.manufacturerPN':
      return cleanStr(row.manufacturerPN)
    case 'row.description':
      return cleanStr(row.description)
    case 'row.qty':
      return typeof row.qty === 'number' && Number.isFinite(row.qty) ? row.qty : ''
    case 'row.packageRaw':
      return cleanStr(row.packageRaw)
    case 'row.layer':
      return cleanStr(row.layer)
    // 层号（清单第 193 节）：按核心包的认法从「层」一栏归出来。只在一层上时是数字（表格里能按数值排与筛），写在几层上时用顿号或逗号分开；
    // 没有归出层号的两个数据源都是空——大多数 BOM 没有「层」一栏，不在每一行都写一句「未标层」
    case 'row.layerNo': {
      const layerNos = layerNumbersOf(row.layer)
      return layerNos.length === 1 ? layerNos[0] : layerNos.join(listSeparator(locale))
    }
    case 'row.layerLabel': {
      const layerNos = layerNumbersOf(row.layer)
      return layerNos.length === 0 ? '' : layerLabel(layerNos, locale, (key, params) => exportText(locale, key, params))
    }
    case 'row.status':
      return exportRowStatusText(row.currentStatus, locale) || cleanStr(row.currentStatus)
    case 'row.statusCode':
      return cleanStr(row.currentStatus)
    case 'row.unmatchedReason': {
      const diag = asRecord(normalized.matchingDiagnostics)
      const code = cleanStr(diag.unmatchedReason) as UnmatchedReason
      return code && Object.hasOwn(UNMATCHED_REASON_META, code) ? unmatchedReasonText(code, locale) : ''
    }

    case 'raw.column': {
      const colKey = opts.rawKey?.trim() || ''
      return colKey ? cleanStr(raw[colKey]) : ''
    }
    case 'norm.category':
      return cleanStr(normalized.category)
    case 'norm.package':
      return cleanStr(normalized.package) || cleanStr(hints.package)
    case 'norm.signature':
      return cleanStr(normalized.parameterSignature) || cleanStr(row.description)
    case 'norm.hints':
      return Object.values(hints)
        .map((v) => cleanStr(v))
        .filter(Boolean)
        .join(' ')
    case 'norm.manufacturerPNs':
      return Array.isArray(normalized.manufacturerPNs)
        ? normalized.manufacturerPNs.map((v) => cleanStr(v)).filter(Boolean).join(', ')
        : cleanStr(row.manufacturerPN)

    case 'resolved.materialCode':
      return cleanStr(resolvedMaterial?.materialCode)
    case 'resolved.materialName':
      return cleanStr(resolvedMaterial?.normalizedName)
    case 'resolved.manufacturerPN':
      return cleanStr(resolvedMaterial?.manufacturerPN)
    case 'resolved.manufacturer':
      return cleanStr(resolvedMaterial?.manufacturer)
    case 'resolved.lifecycleStatus':
      return cleanStr(resolvedMaterial?.lifecycleStatus)
    case 'resolved.category':
      return cleanStr(resolvedMaterial?.category)
    case 'resolved.source': {
      if (review?.action === 'manual_bind' && reviewMaterial) return exportText(locale, 'review.manual_bind')
      if (review?.action === 'confirm_candidate' && reviewMaterial) return exportText(locale, 'exp.value.confirmed')
      if (topCandidate) {
        const source = exportMatchSourceText(topCandidate.matchSource, locale) || topCandidate.matchSource
        return exportText(locale, 'exp.value.candidate', { source })
      }
      return exportText(locale, 'exp.value.unmatched')
    }
    case 'resolved.score':
      return topCandidate ? topCandidate.score : ''
    case 'resolved.confidence': {
      const diag = asRecord(normalized.matchingDiagnostics)
      const stored = cleanStr(diag.topConfidence) as ConfidenceLevel
      const level =
        stored && stored in CONFIDENCE_META
          ? stored
          : topCandidate
            ? classifyConfidence({ matchSource: topCandidate.matchSource as 'pn' | 'precise' | 'gear' | 'rule' | 'truth', score: topCandidate.score, scoreBreakdown: {} })
            : null
      return level ? confidenceText(level, locale) : ''
    }
    case 'resolved.reason':
      return cleanStr(reasonSummaryText(topCandidate?.reasonSummary, locale))

    case 'review.materialCode':
      return cleanStr(reviewMaterial?.materialCode)
    case 'review.materialName':
      return cleanStr(reviewMaterial?.normalizedName)
    case 'review.manufacturerPN':
      return cleanStr(reviewMaterial?.manufacturerPN)
    case 'review.action':
      return review ? exportReviewActionText(review.action, locale) || review.action : ''
    case 'review.reviewer':
      return cleanStr(review?.reviewer)
    case 'review.reviewedAt':
      return review?.reviewedAt ? formatDateTime(review.reviewedAt, exportHtmlLang(locale)) : ''
    case 'review.comment':
      return cleanStr(review?.comment)

    case 'candidate.rank': {
      const c = pickCandidate()
      return c ? c.rank : ''
    }
    case 'candidate.materialCode':
      return cleanStr(pickCandidate()?.material?.materialCode)
    case 'candidate.materialName':
      return cleanStr(pickCandidate()?.material?.normalizedName)
    case 'candidate.manufacturerPN':
      return cleanStr(pickCandidate()?.material?.manufacturerPN)
    case 'candidate.manufacturer':
      return cleanStr(pickCandidate()?.material?.manufacturer)
    case 'candidate.lifecycleStatus':
      return cleanStr(pickCandidate()?.material?.lifecycleStatus)
    case 'candidate.score': {
      const c = pickCandidate()
      return c ? c.score : ''
    }
    case 'candidate.matchSource': {
      const c = pickCandidate()
      return c ? exportMatchSourceText(c.matchSource, locale) || c.matchSource : ''
    }
    case 'candidate.reason':
      return cleanStr(reasonSummaryText(pickCandidate()?.reasonSummary, locale))
    case 'candidate.param': {
      const paramKey = opts.paramKey?.trim() || ''
      if (!paramKey) return ''
      const params = pickCandidate()?.material?.parameters ?? resolvedMaterial?.parameters ?? {}
      return cleanStr(params[paramKey])
    }

    case 'meta.customerName':
      return meta.customerName
    case 'meta.bomName':
      return meta.bomName
    case 'meta.projectName':
      return meta.projectName
    case 'meta.exportDate':
      return meta.exportDate
    case 'meta.candidateCount':
      return candidates.length

    case 'custom.constant':
      return opts.constant ?? ''
    case 'custom.template': {
      const expr = opts.template || ''
      if (!expr) return ''
      // 把 {field.key} 依次替换成对应数据源的文本值（避免递归展开 custom.template）
      const rendered = expr.replace(/\{([a-zA-Z0-9_.]+)\}/g, (_, token: string) => {
        if (token === 'custom.template') return ''
        const resolved = resolveSingleSource(token, ctx, opts, locale)
        return resolved === '' ? '' : String(resolved)
      })
      // 清理首尾孤立的分隔符（例如某一边为空时 " / RC0402" → "RC0402"）
      return rendered.replace(/^\s*[/|·-]\s*|\s*[/|·-]\s*$/g, '').trim()
    }
    default:
      return ''
  }
}

const evaluateColumn = (col: ExportColumnConfig, ctx: CellContext, locale: Locale): string | number => {
  const primary = resolveSingleSource(col.source, ctx, col, locale)
  if (primary !== '') return primary
  if (col.fallback) {
    const fallback = resolveSingleSource(col.fallback, ctx, col, locale)
    if (fallback !== '') return fallback
  }
  return col.defaultValue ?? ''
}

const sortRows = (rows: TemplateRowInfo[], sortBy: ExportSortBy = 'rowNo', locale: Locale = 'zh'): TemplateRowInfo[] => {
  const list = [...rows]
  if (sortBy === 'rowNo') return list.sort((a, b) => a.rowNo - b.rowNo)
  if (sortBy === 'refdes') return list.sort((a, b) => cleanStr(a.refdes).localeCompare(cleanStr(b.refdes), exportHtmlLang(locale), { numeric: true }) || a.rowNo - b.rowNo)
  if (sortBy === 'category') {
    const cat = (r: TemplateRowInfo) => cleanStr(asRecord(r.normalizedData).category)
    return list.sort((a, b) => cat(a).localeCompare(cat(b), exportHtmlLang(locale)) || a.rowNo - b.rowNo)
  }
  if (sortBy === 'status') return list.sort((a, b) => cleanStr(a.currentStatus).localeCompare(cleanStr(b.currentStatus)) || a.rowNo - b.rowNo)
  if (sortBy === 'qty_desc') return list.sort((a, b) => (b.qty ?? -1) - (a.qty ?? -1) || a.rowNo - b.rowNo)
  return list
}

const buildSummaryTable = (
  input: TemplateEvaluationInput,
  exportDate: string,
  locale: Locale,
): { headers: string[]; rows: Array<Array<string | number>> } => {
  const total = input.rows.length
  const counts = new Map<string, number>()
  let withCandidates = 0
  let totalQty = 0
  for (const row of input.rows) {
    const st = row.currentStatus || 'unprocessed'
    counts.set(st, (counts.get(st) || 0) + 1)
    if ((input.candidatesByRow.get(row.id) || []).length > 0) withCandidates += 1
    if (typeof row.qty === 'number' && Number.isFinite(row.qty)) totalQty += row.qty
  }
  const confirmed = counts.get('confirmed') || 0
  const matched = counts.get('matched') || 0
  const needsReview = counts.get('needs_review') || 0
  const rejected = counts.get('rejected') || 0
  const ignored = counts.get('ignored') || 0
  const rate = total > 0 ? `${(((confirmed + matched) / total) * 100).toFixed(1)}%` : '0.0%'
  const coverage = total > 0 ? `${((withCandidates / total) * 100).toFixed(1)}%` : '0.0%'
  const say = (key: string, params?: Record<string, string | number>) => exportText(locale, `exp.sum.${key}`, params)

  return {
    headers: [say('item'), say('value'), say('note')],
    rows: [
      [say('customer'), input.customerName, ''],
      [say('bom'), input.bomName, input.projectName ? say('project', { name: input.projectName }) : ''],
      [say('exportDate'), exportDate, ''],
      [say('rows'), total, say('totalQty', { n: totalQty })],
      [say('withCandidates'), withCandidates, say('coverage', { rate: coverage })],
      [say('confirmed'), confirmed, say('confirmedNote')],
      [say('matched'), matched, say('matchedNote')],
      [say('needsReview'), needsReview, say('needsReviewNote')],
      [say('rejected'), rejected, ''],
      [say('ignored'), ignored, say('ignoredNote')],
      [say('rate'), rate, say('rateNote')],
    ],
  }
}

export const evaluateExportTemplate = (
  template: Pick<ExportTemplateInput, 'name' | 'fileNamePattern' | 'sheets'>,
  input: TemplateEvaluationInput,
  // locale：导出语言。不传时是中文，求值结果与以前逐字相同
  options: { maxRowsPerSheet?: number; sampleSource?: 'bom' | 'mock'; locale?: Locale } = {},
): ExportPreviewResult => {
  const locale = options.locale ?? 'zh'
  const exportDateObj = input.exportDate ?? new Date()
  const exportDate = formatDateTime(exportDateObj.toISOString(), exportHtmlLang(locale))
  // 模板里的内置说法（工作表名、表头、默认值、文件名模板）换成导出语言；使用者自己写的文字原样保留
  const localized = localizeExportTemplate(template, locale)
  const meta = {
    customerName: input.customerName,
    bomName: input.bomName,
    projectName: input.projectName || '',
    exportDate,
  }
  const usedNames = new Set<string>()
  const sheets: ExportPreviewSheet[] = []

  for (const sheet of localized.sheets) {
    const sheetName = sanitizeSheetName(sheet.name, usedNames)
    if (sheet.rowMode === 'summary') {
      const summary = buildSummaryTable(input, exportDate, locale)
      sheets.push({
        id: sheet.id,
        name: sheetName,
        rowMode: 'summary',
        headers: summary.headers,
        rows: summary.rows,
        totalRows: summary.rows.length,
      })
      continue
    }

    const excluded = new Set(sheet.excludeStatuses ?? [])
    let filtered = sortRows(
      input.rows.filter((row) => !excluded.has((row.currentStatus || 'unprocessed') as never)),
      sheet.sortBy,
      locale,
    )
    if (sheet.rowMode === 'unmatched_only') {
      filtered = filtered.filter((row) => {
        const review = input.reviewsByRow?.get(row.id)
        const hasConfirmed = Boolean(review?.material)
        const hasCandidates = (input.candidatesByRow.get(row.id) || []).length > 0
        return !hasConfirmed && (!hasCandidates || row.currentStatus === 'needs_review' || row.currentStatus === 'rejected')
      })
    }

    const evaluatedRows: Array<Array<string | number>> = []
    const maxCandidates = sheet.maxCandidates ?? 5
    for (const row of filtered) {
      const candidates = input.candidatesByRow.get(row.id) || []
      const review = input.reviewsByRow?.get(row.id) ?? null
      if (sheet.rowMode === 'expand_candidates') {
        const slice = candidates.slice(0, maxCandidates)
        if (slice.length === 0) {
          const ctx: CellContext = { row, candidates, activeCandidate: null, review, meta }
          evaluatedRows.push(sheet.columns.map((col) => evaluateColumn(col, ctx, locale)))
        } else {
          for (const candidate of slice) {
            const ctx: CellContext = { row, candidates, activeCandidate: candidate, review, meta }
            evaluatedRows.push(sheet.columns.map((col) => evaluateColumn(col, ctx, locale)))
          }
        }
      } else {
        const ctx: CellContext = { row, candidates, activeCandidate: null, review, meta }
        evaluatedRows.push(sheet.columns.map((col) => evaluateColumn(col, ctx, locale)))
      }
    }

    const totalRows = evaluatedRows.length
    const rows = options.maxRowsPerSheet ? evaluatedRows.slice(0, options.maxRowsPerSheet) : evaluatedRows
    sheets.push({
      id: sheet.id,
      name: sheetName,
      rowMode: sheet.rowMode,
      headers: sheet.columns.map((col) => col.header),
      rows,
      totalRows,
    })
  }

  return {
    filename: renderExportFileName(localized.fileNamePattern, {
      bomName: input.bomName,
      customerName: input.customerName,
      templateName: template.name,
      date: exportDateObj,
    }),
    sheets,
    sampleSource: options.sampleSource ?? 'bom',
    bomLabel: input.bomName,
  }
}

// 将评估结果写入 ExcelJS 工作簿（带深青表头、冻结首行、自动筛选、对齐、数字格式、斑马纹、草稿提示）
export const appendCustomSheetsToWorkbook = (
  workbook: ExcelJS.Workbook,
  template: Pick<ExportTemplateInput, 'name' | 'fileNamePattern' | 'sheets'>,
  input: TemplateEvaluationInput,
  usedNames: Set<string>,
  // 导出语言：不传时是中文
  locale: Locale = 'zh',
) => {
  const evaluated = evaluateExportTemplate(template, input, { locale })
  evaluated.sheets.forEach((sheetData, index) => {
    const config: ExportSheetConfig | undefined = template.sheets[index]
    const safeName = sanitizeSheetName(sheetData.name, usedNames)
    const freeze = config?.freezeHeader !== false
    const ws = workbook.addWorksheet(safeName, freeze ? { views: [{ state: 'frozen', ySplit: 1 }] } : undefined)

    if (sheetData.rowMode === 'summary') {
      ws.columns = [
        { header: exportText(locale, 'exp.sum.item'), key: 'c0', width: 22 },
        { header: exportText(locale, 'exp.sum.value'), key: 'c1', width: 28 },
        { header: exportText(locale, 'exp.sum.note'), key: 'c2', width: 36 },
      ]
    } else {
      ws.columns = (config?.columns ?? []).map((col, colIdx) => {
        // 内部列开关（清单第 194 节）：模板里写明的 hidden 优先；老模板没写这个字段时按「数据源是内部的就隐藏」理解。
        // 隐藏列带上 outlineLevel，Excel 里可以一键展开；数据照常写进文件
        const hideColumn = col.hidden ?? isInternalExportSource(col.source)
        return {
          header: col.header,
          key: `c${colIdx}`,
          width: col.width ?? Math.min(Math.max(col.header.length * 2 + 4, 12), 36),
          ...(hideColumn ? { hidden: true, outlineLevel: 1 } : {}),
        }
      })
    }

    sheetData.rows.forEach((values, rowIdx) => {
      const record: Record<string, string | number> = {}
      values.forEach((val, colIdx) => {
        record[`c${colIdx}`] = val
      })
      const excelRow = ws.addRow(record)
      if (config?.zebraStripes !== false && rowIdx % 2 === 1) {
        excelRow.eachCell({ includeEmpty: true }, (cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }
        })
      }
      if (config?.columns) {
        config.columns.forEach((col, colIdx) => {
          const cell = excelRow.getCell(colIdx + 1)
          if (col.align) cell.alignment = { vertical: 'middle', horizontal: col.align, wrapText: true }
          if (col.numberFormat && typeof values[colIdx] === 'number') cell.numFmt = col.numberFormat
        })
      }
    })

    // 统一深青表头与细灰边框
    const headerRow = ws.getRow(1)
    headerRow.height = 24
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B87' } }
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' }

    ws.eachRow((excelRow, rowNumber) => {
      if (rowNumber > 1) {
        excelRow.eachCell({ includeEmpty: true }, (cell) => {
          if (!cell.alignment) cell.alignment = { vertical: 'middle', wrapText: true }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
            bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
            left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
            right: { style: 'thin', color: { argb: 'FFE5E7EB' } },
          }
        })
      }
    })

    if (config?.autoFilter && sheetData.headers.length > 0 && sheetData.rows.length > 0) {
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: sheetData.headers.length },
      }
    }

    if (input.openRows && input.openRows > 0 && sheetData.rowMode !== 'summary') {
      ws.addRow({})
      const note = ws.addRow({ c0: exportText(locale, 'exp.review.draftNote', { n: input.openRows }) })
      note.getCell(1).font = { bold: true, color: { argb: 'FFB45309' } }
    }
  })

  return evaluated.filename
}

// 模板设计器在未选真实 BOM 时的内置制造业示例数据：包含已确认、已匹配、待确认（无候选）与已忽略（DNP）四种状态。
// 示例里的描述、类别、原始列名、依据、备注按界面语言取（et.sample.*），像一份用这种语言写的 BOM；料号、参数、封装各语言相同
export const buildSamplePreviewInput = (locale: Locale = 'zh'): TemplateEvaluationInput => {
  const say = (key: string) => exportText(locale, `et.sample.${key}`)
  const [unit, grade, remark] = [say('col.unit'), say('col.grade'), say('col.remark')]
  const rows: TemplateRowInfo[] = [
    {
      id: 'sample-1',
      rowNo: 1,
      customerPartNumber: 'CUST-RES-10K',
      manufacturerPN: 'RC0603FR-0710KL',
      description: say('desc.resistor'),
      refdes: 'R1,R2,R5',
      qty: 3,
      packageRaw: '0603',
      layer: 'TOP',
      currentStatus: 'confirmed',
      rawData: { [unit]: 'PCS', [grade]: 'A', [remark]: say('remark.rc') },
      normalizedData: {
        category: say('cat.resistor'),
        package: '0603',
        parameterSignature: '10kOhm ±1% 0603',
        parameterHints: { resistance: '10kOhm', tolerance: '±1%', package: '0603' },
        manufacturerPNs: ['RC0603FR-0710KL'],
      },
    },
    {
      id: 'sample-2',
      rowNo: 2,
      customerPartNumber: 'CUST-CAP-100N',
      manufacturerPN: 'CL10B104KB8NNNC',
      description: say('desc.capacitor'),
      refdes: 'C1,C3,C8,C12',
      qty: 4,
      packageRaw: '0603',
      layer: 'TOP',
      currentStatus: 'matched',
      rawData: { [unit]: 'PCS', [grade]: 'A' },
      normalizedData: {
        category: say('cat.capacitor'),
        package: '0603',
        parameterSignature: '100nF 50V X7R 0603',
        parameterHints: { capacitance: '100nF', voltage: '50V', package: '0603' },
        manufacturerPNs: ['CL10B104KB8NNNC'],
      },
    },
    {
      id: 'sample-3',
      rowNo: 3,
      customerPartNumber: 'CUST-MCU-01',
      manufacturerPN: 'STM32G431CBU6',
      description: 'ARM Cortex-M4 32-bit MCU UFQFPN48',
      refdes: 'U1',
      qty: 1,
      packageRaw: 'UFQFPN48',
      layer: 'TOP',
      currentStatus: 'needs_review',
      rawData: { [unit]: 'PCS', [grade]: 'S' },
      normalizedData: {
        category: say('cat.mcu'),
        package: 'UFQFPN48',
        parameterSignature: 'STM32G431CBU6 UFQFPN48',
        manufacturerPNs: ['STM32G431CBU6'],
      },
    },
    {
      id: 'sample-4',
      rowNo: 4,
      customerPartNumber: 'CUST-TP-01',
      manufacturerPN: '',
      description: say('desc.testpoint'),
      refdes: 'TP1,TP2',
      qty: 2,
      packageRaw: 'PAD',
      layer: 'BOT',
      currentStatus: 'ignored',
      rawData: { [unit]: 'PCS', [remark]: 'DNP' },
      normalizedData: { category: say('cat.testpoint'), package: 'PAD' },
    },
  ]

  const candidatesByRow = new Map<string, TemplateCandidateInfo[]>([
    [
      'sample-1',
      [
        {
          materialId: 'm1',
          rank: 1,
          score: 98,
          matchSource: 'pn',
          reasonSummary: say('reason.pnExact'),
          material: {
            materialCode: '10100027170',
            normalizedName: say('mat.resistor'),
            manufacturerPN: 'RC0603FR-0710KL',
            manufacturer: 'YAGEO',
            lifecycleStatus: 'Active',
            category: say('cat.resistor'),
            parameters: { 'AML等级(第二页)': '1', '品牌/规格': 'YAGEO 10K 1% 0603' },
          },
        },
        {
          materialId: 'm2',
          rank: 2,
          score: 92,
          matchSource: 'precise',
          reasonSummary: say('reason.substitute'),
          material: {
            materialCode: '10100027238',
            normalizedName: say('mat.resistor'),
            manufacturerPN: 'CR0603-FX-1002ELF',
            manufacturer: 'UNI-ROYAL',
            lifecycleStatus: 'Active',
            category: say('cat.resistor'),
          },
        },
      ],
    ],
    [
      'sample-2',
      [
        {
          materialId: 'm3',
          rank: 1,
          score: 96,
          matchSource: 'precise',
          reasonSummary: say('reason.capacitor'),
          material: {
            materialCode: '10200018820',
            normalizedName: say('mat.capacitor'),
            manufacturerPN: 'CL10B104KB8NNNC',
            manufacturer: 'Samsung',
            lifecycleStatus: 'Active',
            category: say('cat.capacitor'),
          },
        },
      ],
    ],
    ['sample-3', []],
    ['sample-4', []],
  ])

  const reviewsByRow = new Map<string, TemplateReviewInfo>([
    [
      'sample-1',
      {
        action: 'confirm_candidate',
        comment: say('comment'),
        reviewedAt: '2026-12-02T02:00:00.000Z',
        reviewer: 'engineer',
        material: {
          materialCode: '10100027170',
          normalizedName: say('mat.resistor'),
          manufacturerPN: 'RC0603FR-0710KL',
          manufacturer: 'YAGEO',
          lifecycleStatus: 'Active',
          category: say('cat.resistor'),
        },
      },
    ],
  ])

  return {
    bomName: 'CTRL-5KW-REV2.xlsx',
    customerName: say('customer'),
    projectName: 'INV-5KW',
    rows,
    candidatesByRow,
    reviewsByRow,
    openRows: 2,
  }
}
