import { UNMATCHED_REASON_META, type UnmatchedReason } from '@autobom/core'

import { LOCALES, LOCALE_META, type Locale } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { translatorFor } from '@/i18n/language'
import { unmatchedReasonText } from '@/modules/matching'

import {
  EXPORT_TEMPLATE_PRESETS,
  isInternalExportSource,
  type ExportColumnConfig,
  type ExportSheetConfig,
  type ExportTemplateInput,
  type ExportTemplatePreset,
} from './exportTemplateSchema'

// 导出文件里的文字按「导出语言」取。不传语言时是中文，导出与以前逐字相同（中文原文是老版本导出格式的一侧，下游可能认得这些表头）。
// 走词典的有：标准 30 列与人工确认结果页的表头、表名、标记行、写进单元格的取值与草稿说明；模板引擎的行状态、确认动作、
// 匹配来源、交付来源与汇总表；预置模板的工作表名、表头、默认值与文件名里的词。
// 模板里使用者自己写的文字是数据，原样导出——除非它恰好与上面这些内置说法在某一种语言里相同，那时按导出语言换成同一种说法

export const exportText = (locale: Locale, key: string, params?: Record<string, string | number>): string => translatorFor(locale)(key, params)

// 标准 30 列「BOM转化结果」的表头（exp.col.*；位号、数量两列沿用工作台的说法）。列在程序里一律用键引用，换语言只换表头那一行
export const LEGACY_SHEET_COLUMNS = [
  'exp.col.no',
  'exp.col.customer',
  'exp.col.customerCode',
  'field.refdes',
  'field.qty',
  'exp.col.unit',
  'exp.col.repeat',
  'exp.col.category',
  'exp.col.signature',
  'exp.col.params',
  'exp.col.customerGrade',
  'exp.col.layer',
  'exp.col.customerPackage',
  'exp.col.mfrPn',
  'exp.col.materialCode',
  'exp.col.materialName2',
  'exp.col.brandSpec',
  'exp.col.otherParams',
  'exp.col.mfrPartNumber',
  'exp.col.mfrName2',
  'exp.col.lifecycle',
  'exp.col.aml',
  'exp.col.totalCost',
  'exp.col.substituteGroup',
  'exp.col.materialGroup',
  'exp.col.processingCode',
  'exp.col.jumperLength',
  'exp.col.projectType',
  'exp.col.itemVersion',
  'exp.col.substituteRate',
] as const

// 内部列（清单第 194 节，维护人框选的「自用列」）：传统 30 列里给平台自己人看的六列——客户名、标准化性能参数、厂商PN列、
// 物料编号、物料名称(第二页)、品牌/规格。导出的 Excel 里默认写成隐藏列：数据还在文件里，接文件的人可以取消隐藏（不是删除）；
// outlineLevel 让 Excel 能一键展开。导出请求带 showInternalColumns: true 时不隐藏
export const LEGACY_INTERNAL_COLUMNS = [
  'exp.col.customer',
  'exp.col.signature',
  'exp.col.mfrPn',
  'exp.col.materialCode',
  'exp.col.materialName2',
  'exp.col.brandSpec',
] as const

// 内部数据源的清单与判断函数定义在 exportTemplateSchema.ts（那里零 Node / Payload 依赖，浏览器端的设计器也要用；
// 本文件经 @/modules/matching 引了服务端的依赖，进不了浏览器包），这里再导出一份入口，服务端照常从这里取
export { INTERNAL_EXPORT_SOURCES, isInternalExportSource } from './exportTemplateSchema'

// 「人工确认结果」页的表头；描述、名称与备注三列宽一些
export const REVIEW_SHEET_COLUMNS = [
  'exp.col.no',
  'field.refdes',
  'exp.col.description',
  'exp.col.rowStatus',
  'exp.col.materialCode',
  'exp.col.materialName',
  'exp.col.mfrPartNumber',
  'exp.col.source',
  'exp.col.reviewer',
  'exp.col.reviewedAt',
  'exp.col.comment',
] as const
export const REVIEW_WIDE_COLUMNS: ReadonlySet<string> = new Set(['exp.col.description', 'exp.col.materialName', 'exp.col.comment'])

// 行状态、确认动作与匹配来源的代码 → 词典键（与工作台的状态标记、复核按钮同一个说法）。不认识的代码原样显示
const ROW_STATUS_KEYS: Record<string, string> = {
  unprocessed: 'status.unprocessed',
  parsed: 'status.parsed',
  matched: 'status.matched',
  needs_review: 'status.needs_review',
  confirmed: 'status.confirmed',
  rejected: 'status.rejected',
  ignored: 'status.ignored',
}
const REVIEW_ACTION_KEYS: Record<string, string> = {
  confirm_candidate: 'review.confirm_candidate',
  manual_bind: 'review.manual_bind',
  reject_all: 'review.reject_all',
  mark_pending: 'review.mark_pending',
  ignore_row: 'review.ignore_row',
  reopen: 'review.reopen',
}
const MATCH_SOURCE_KEYS: Record<string, string> = {
  pn: 'source.pn',
  precise: 'source.precise',
  gear: 'source.gear',
  rule: 'source.rule',
  truth: 'source.truth',
}
const byCode = (table: Record<string, string>, code: string | null | undefined, locale: Locale): string => {
  if (!code) return ''
  const key = Object.hasOwn(table, code) ? table[code] : undefined
  return key ? translate(locale, key) : code
}
export const exportRowStatusText = (status: string | null | undefined, locale: Locale): string => byCode(ROW_STATUS_KEYS, status, locale)
export const exportReviewActionText = (action: string | null | undefined, locale: Locale): string => byCode(REVIEW_ACTION_KEYS, action, locale)
export const exportMatchSourceText = (source: string | null | undefined, locale: Locale): string => byCode(MATCH_SOURCE_KEYS, source, locale)
// 未匹配原因的代码 → 叫法。核心包的原因（只带中英两种）按导出语言取词典里的同一种说法；no_candidate 是应用这一层
// 在没有诊断信息时用的兜底代码（开放接口、连接器、交付包），不在核心包的清单里，单独取词；认不出的代码原样显示
const FALLBACK_REASON_KEYS: Record<string, string> = { no_candidate: 'exp.value.noCandidate' }
export const exportUnmatchedReasonText = (reason: string, locale: Locale): string => {
  if (Object.hasOwn(FALLBACK_REASON_KEYS, reason)) return translate(locale, FALLBACK_REASON_KEYS[reason])
  return Object.hasOwn(UNMATCHED_REASON_META, reason) ? unmatchedReasonText(reason as UnmatchedReason, locale) : reason
}

// 从预设建模板：名称与说明、工作表名、表头、默认值与文件名里的词都按界面语言写进模板（之后就是使用者自己的数据）
export const presetTemplate = (preset: ExportTemplatePreset, locale: Locale): Omit<ExportTemplateInput, 'customerId'> => ({
  name: exportText(locale, `et.preset.${preset.id}.name`),
  description: exportText(locale, `et.preset.${preset.id}.about`),
  code: '',
  isDefault: false,
  status: 'active',
  fileNamePattern: preset.fileNamePatternKey ? exportText(locale, preset.fileNamePatternKey) : preset.fileNamePattern ?? '{bomName}_{template}_{date}',
  includeLegacySheet: preset.includeLegacySheet,
  includeReviewSheet: preset.includeReviewSheet,
  sheets: preset.sheets.map((sheet) => ({
    id: sheet.id,
    name: exportText(locale, sheet.nameKey),
    rowMode: sheet.rowMode,
    ...(sheet.excludeStatuses ? { excludeStatuses: [...sheet.excludeStatuses] } : {}),
    sortBy: sheet.sortBy,
    freezeHeader: sheet.freezeHeader,
    autoFilter: sheet.autoFilter,
    zebraStripes: sheet.zebraStripes,
    maxCandidates: sheet.maxCandidates,
    columns: sheet.columns.map((column) => ({
      id: column.id,
      header: exportText(locale, column.headerKey),
      source: column.source,
      fallback: column.fallback,
      defaultValue: column.defaultValueKey ? exportText(locale, column.defaultValueKey) : column.defaultValue,
      template: column.template,
      width: column.width,
      align: column.align,
      numberFormat: column.numberFormat,
      // 内部数据源的列默认隐藏（清单第 194 节）；预置里写了 hidden 的原样带过来
      hidden: column.hidden ?? isInternalExportSource(column.source),
    })) as ExportColumnConfig[],
  })) as ExportSheetConfig[],
})

// 「哪种语言里的哪种内置说法」→ 词典键。存下来的模板只有文字（不分语言），导出时靠它认出预置模板的工作表名、表头与默认值
const TEMPLATE_TEXT_KEYS: readonly string[] = [
  ...LEGACY_SHEET_COLUMNS,
  ...REVIEW_SHEET_COLUMNS,
  'et.blank.sheetName',
  'et.blank.pendingValue',
  'et.blank.headerManufacturerPN',
  'et.field.row.rowNo',
  'et.field.row.customerPN',
  'et.field.row.manufacturerPN',
  'et.field.row.description',
  'et.field.review.comment',
  'et.field.candidate.rank',
  'et.field.norm.category',
  'mat.col.lifecycle',
  'field.score',
  'exp.col.lineNo',
  'exp.col.customerPn',
  'exp.col.usage',
  'exp.col.internalCode',
  'exp.col.manufacturer',
  'exp.col.matchSource',
  'exp.col.currentStatus',
  'exp.col.brandMfrPn',
  'exp.col.matchMethod',
  'exp.col.matchBasis',
  'exp.value.pendingCode',
  'exp.value.noCandidate',
  'exp.value.noLocalMatch',
]
let templateTextIndex: Map<string, string> | null = null
const indexTemplateTexts = (): Map<string, string> => {
  if (templateTextIndex) return templateTextIndex
  const index = new Map<string, string>()
  const keys = new Set<string>(TEMPLATE_TEXT_KEYS)
  for (const preset of EXPORT_TEMPLATE_PRESETS) {
    if (preset.fileNamePatternKey) keys.add(preset.fileNamePatternKey)
    for (const sheet of preset.sheets) {
      keys.add(sheet.nameKey)
      for (const column of sheet.columns) {
        keys.add(column.headerKey)
        if (column.defaultValueKey) keys.add(column.defaultValueKey)
      }
    }
  }
  for (const key of keys) {
    for (const locale of LOCALES) index.set(translate(locale, key), key)
  }
  templateTextIndex = index
  return index
}
const localizeText = (text: string | undefined, locale: Locale): string | undefined => {
  if (!text) return text
  const key = indexTemplateTexts().get(text)
  return key ? translate(locale, key) : text
}

// 导出前把模板里的内置说法换成导出语言：工作表名、表头、默认值与文件名模板。模板名称是使用者起的名字，不动
export const localizeExportTemplate = <T extends Pick<ExportTemplateInput, 'name' | 'fileNamePattern' | 'sheets'>>(
  template: T,
  locale: Locale,
): T => ({
  ...template,
  fileNamePattern: localizeText(template.fileNamePattern, locale),
  sheets: template.sheets.map((sheet) => ({
    ...sheet,
    name: localizeText(sheet.name, locale) ?? sheet.name,
    columns: sheet.columns.map((column) => ({
      ...column,
      header: localizeText(column.header, locale) ?? column.header,
      defaultValue: localizeText(column.defaultValue, locale),
    })) as ExportColumnConfig[],
  })) as ExportSheetConfig[],
})

// 排序与日期格式用的 BCP 47 语言标记（ja、fr、de、ko 这些词典里的短代码在这里补全）
export const exportHtmlLang = (locale: Locale): string => LOCALE_META[locale].htmlLang
