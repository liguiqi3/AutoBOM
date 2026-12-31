import { translatorFor } from '@/i18n/language'

import type { DailyQualityTrendPoint, QualityBreakdownRow, ReplenishmentSuggestion } from './analytics'

// 匹配质量趋势与补料建议的导出（v2.40.0）：质量页签增加「逐日匹配质量趋势」，补料建议与趋势都可以导出成 CSV
// （表头按界面语言取，词典 rpt.trend.daily.* / rpt.col.* / rpt.export.*）。纯函数在这里，路由只负责鉴权、取数、写响应头。

export type QualityExportLabels = {
  headerDate: string
  headerBoms: string
  headerRows: string
  headerMatched: string
  headerNeedsReview: string
  headerManual: string
  headerRate: string
  suggestionHeaderSignature: string
  suggestionHeaderDescription: string
  suggestionHeaderPackage: string
  suggestionHeaderOccurrences: string
  suggestionHeaderBoms: string
  suggestionHeaderReason: string
  suggestionHeaderLastSeen: string
}

export const qualityExportLabels = (locale?: string | null): QualityExportLabels => {
  const t = translatorFor(locale)
  return {
    headerDate: t('rpt.trend.daily.date'),
    headerBoms: t('rpt.trend.daily.boms'),
    headerRows: t('rpt.trend.daily.rows'),
    headerMatched: t('rpt.trend.daily.matched'),
    headerNeedsReview: t('rpt.trend.daily.needsReview'),
    headerManual: t('rpt.trend.daily.manual'),
    headerRate: t('rpt.trend.daily.matchRate'),
    suggestionHeaderSignature: t('rpt.col.signature'),
    suggestionHeaderDescription: t('rpt.col.sampleDesc'),
    suggestionHeaderPackage: t('rpt.col.samplePackage'),
    suggestionHeaderOccurrences: t('rpt.col.occurrences'),
    suggestionHeaderBoms: t('rpt.col.bomCount'),
    suggestionHeaderReason: t('rpt.col.reason'),
    suggestionHeaderLastSeen: t('rpt.export.lastSeen'),
  }
}

// 表格软件会把以 = + - @ 开头的文本当公式执行：导出前补一个单引号
const FORMULA_PREFIX = /^[=+\-@\t\r]/

export const csvCell = (value: string | number | boolean | null | undefined): string => {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'string' ? value : String(value)
  if (typeof value === 'string' && FORMULA_PREFIX.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const csvDocument = (
  header: string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string => ['\uFEFF' + header.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n') + '\r\n'

export const qualityTrendCsv = (points: ReadonlyArray<DailyQualityTrendPoint>, labels: QualityExportLabels): string =>
  csvDocument(
    [labels.headerDate, labels.headerBoms, labels.headerRows, labels.headerMatched, labels.headerNeedsReview, labels.headerManual, labels.headerRate],
    points.map((point) => [
      point.date,
      point.boms,
      point.rows,
      point.matchedRows,
      point.needsReviewRows,
      point.manualOverrideCount,
      point.matchRatePct,
    ]),
  )

export const replenishmentCsv = (items: ReadonlyArray<ReplenishmentSuggestion>, labels: QualityExportLabels): string =>
  csvDocument(
    [
      labels.suggestionHeaderSignature,
      labels.suggestionHeaderDescription,
      labels.suggestionHeaderPackage,
      labels.suggestionHeaderOccurrences,
      labels.suggestionHeaderBoms,
      labels.suggestionHeaderReason,
      labels.suggestionHeaderLastSeen,
    ],
    items.map((item) => [
      item.signature,
      item.sampleDescription,
      item.samplePackage,
      item.occurrences,
      item.bomCount,
      item.reason ?? '',
      item.lastSeenAt ?? '',
    ]),
  )

// 按客户 / 按规则版本拆分（v2.41.0）
export type QualityBreakdownLabels = {
  headerName: string
  headerBoms: string
  headerRows: string
  headerMatched: string
  headerRate: string
}

export const qualityBreakdownLabels = (locale?: string | null): QualityBreakdownLabels => {
  const t = translatorFor(locale)
  return {
    headerName: t('rpt.breakdown.name'),
    headerBoms: t('rpt.trend.daily.boms'),
    headerRows: t('rpt.trend.daily.rows'),
    headerMatched: t('rpt.trend.daily.matched'),
    headerRate: t('rpt.trend.daily.matchRate'),
  }
}

export const qualityBreakdownCsv = (rows: ReadonlyArray<QualityBreakdownRow>, labels: QualityBreakdownLabels): string =>
  csvDocument(
    [labels.headerName, labels.headerBoms, labels.headerRows, labels.headerMatched, labels.headerRate],
    rows.map((row) => [row.name, row.boms, row.rows, row.matchedRows, row.matchRatePct]),
  )
