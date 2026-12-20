import { MATERIAL_FEE_CODE_HEADERS, MATERIAL_TOTAL_COST_HEADER } from '@autobom/importers/shared'
import ExcelJS from 'exceljs'
import type { Payload } from 'payload'

import type { Locale } from '@/i18n/config'
import { formatDateTime } from '@/lib/utils/datetime'
import { putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { reasonSummaryText } from '@/modules/matching'

import {
  LEGACY_INTERNAL_COLUMNS,
  LEGACY_SHEET_COLUMNS,
  REVIEW_SHEET_COLUMNS,
  REVIEW_WIDE_COLUMNS,
  exportHtmlLang,
  exportRowStatusText,
  exportText,
} from './exportLabels'
import { appendCustomSheetsToWorkbook, sanitizeSheetName, type TemplateCandidateInfo, type TemplateReviewInfo } from './exportTemplateEngine'
import type { ExportTemplateView } from './exportTemplateSchema'

type JsonRecord = Record<string, unknown>

export type ConversionCandidate = {
  material: string
  rank: number
  score: number
  matchSource: string
  reasonSummary?: string
  scoreBreakdown?: JsonRecord
}

type ConversionRow = {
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
  // 导出时这一行的状态（「人工确认结果」页用）
  currentStatus?: string | null
}

// 这一行最近一次的人工结论（导出所按的那次匹配运行里；没有结论时为空）
export type ConversionReview = {
  action: string
  comment: string
  reviewedAt: string
  // 确认的物料：来自候选或手工绑定；驳回、忽略、待处理、重新打开时为空
  material?: MaterialExportData | null
  // 确认人的显示名（用户名，没有就邮箱）
  reviewer: string
}

type MaterialExportData = {
  materialCode?: string | null
  normalizedName?: string | null
  manufacturerPN?: string | null
  manufacturer?: string | null
  lifecycleStatus?: string | null
  category?: string | null
  // 加工费与成本（第 197 节 A 路）：传统 30 列的「加工费用代码」「总成本」两列按物料上的字段写
  processingFeeCode?: { raw?: string | null; key?: string | null } | null
  libraryTotalCost?: number | null
}

type CreateConversionExportInput = {
  bomFile: {
    id: string
    versionLabel?: string | null
    hash?: string | null
    projectName?: string | null
  }
  rows: ConversionRow[]
  candidatesByRow: Map<string, ConversionCandidate[]>
  customerName: string
  uploadedBy?: string
  // 人工确认结果（阶段 3-3）：每行最近一次的结论，按行 ID
  reviewsByRow?: Map<string, ConversionReview>
  // 导出时还有多少行待处理（已匹配 / 待确认）：大于 0 时这是一份草稿结果，页尾注明
  openRows?: number
  // 自定义导出模板（v0.17.0）：为空时 100% 沿用系统默认 30 列「BOM转化结果」+「人工确认结果」
  template?: ExportTemplateView | null
  // 导出语言：表名、表头与写进单元格的取值按它取词。不传时是中文，导出与以前逐字相同
  locale?: Locale
  // 显示内部列（清单第 194 节）：不传（false）时传统 30 列里的六个内部列写成 Excel 隐藏列（数据还在文件里，可取消隐藏）；
  // true 时照常显示。模板工作表的列不受它控制——模板列有自己的 hidden 开关
  showInternalColumns?: boolean
  // 文件名后面追加的范围说明（清单第 193 节的按层导出：「-第 1 层」）。只导出某一层的文件与整份的分开存，下载时认得出是哪一份
  scopeSuffix?: string
}

// 标准 30 列与「人工确认结果」页的表头、表名按导出语言取（exportLabels.ts）。列在程序里用 c0、c1… 这样的键引用，
// 换语言只换表头那一行。物料扩展参数的键（品牌/规格、其他参数信息…）是物料库里的数据，不随语言变
const LEGACY_COLUMN_KEYS = LEGACY_SHEET_COLUMNS.map((_, index) => `c${index}`)
const LEGACY_COLUMN_OF = Object.fromEntries(LEGACY_SHEET_COLUMNS.map((column, index) => [column, LEGACY_COLUMN_KEYS[index]])) as Record<
  (typeof LEGACY_SHEET_COLUMNS)[number],
  string
>
const REVIEW_COLUMN_KEYS = REVIEW_SHEET_COLUMNS.map((_, index) => `r${index}`)
const REVIEW_COLUMN_OF = Object.fromEntries(REVIEW_SHEET_COLUMNS.map((column, index) => [column, REVIEW_COLUMN_KEYS[index]])) as Record<
  (typeof REVIEW_SHEET_COLUMNS)[number],
  string
>

const asRecord = (value: unknown): JsonRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {}

const text = (value: unknown) => {
  const normalized = String(value ?? '').trim()
  return normalized && normalized !== 'undefined' && normalized !== 'null' ? normalized : ''
}

const sourceValue = (record: JsonRecord, keys: string[]) => {
  for (const key of keys) {
    const value = text(record[key])
    if (value) return value
  }
  return ''
}

const sourceBaseName = (filename?: string | null) => {
  const name = filename || 'BOM'
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

type MarkerKind = 'pn' | 'full' | 'partial' | 'gear'

// 标记行（每个来源一行，后面跟着这个来源的候选）的文字与配色类别。认得的来源按导出语言取（exp.marker.*）；
// 评分明细里出现了不认识的写法时原样显示那一段，不丢信息
const markerOf = (candidate: ConversionCandidate, locale: Locale): { kind: MarkerKind; text: string } => {
  if (candidate.matchSource === 'pn') return { kind: 'pn', text: exportText(locale, 'exp.marker.pn') }
  const legacyRule = asRecord(candidate.scoreBreakdown).legacyRule
  if (typeof legacyRule !== 'string') return { kind: 'partial', text: exportText(locale, 'exp.marker.partial') }
  if (legacyRule === '全关参绝对精准匹配') return { kind: 'full', text: exportText(locale, 'exp.marker.full') }
  if (legacyRule === '非全关参相对精准匹配') return { kind: 'partial', text: exportText(locale, 'exp.marker.partial') }
  if (legacyRule === '以设定关参档位的查询结果') return { kind: 'gear', text: exportText(locale, 'exp.marker.gear') }
  return { kind: legacyRule.includes('档位') ? 'gear' : 'partial', text: legacyRule }
}

const rowFillColor = {
  noMatch: 'FFFFE4C7',
  pnMarker: 'FF86EFAC',
  pnCandidate: 'FFF0FDF4',
  parameterMarker: 'FF93C5FD',
  parameterCandidate: 'FFEFF6FF',
  gearMarker: 'FF67E8F9',
  gearCandidate: 'FFECFEFF',
}

const applyRowFill = (row: ExcelJS.Row, argb: string, bold = false) => {
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } }
    if (bold) cell.font = { ...(cell.font || {}), bold: true }
  })
}

// 表头：深青底、白字、居中（两页同一个样式）
const styleHeaderRow = (sheet: ExcelJS.Worksheet) => {
  const header = sheet.getRow(1)
  header.height = 24
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B87' } }
  header.alignment = { vertical: 'middle', horizontal: 'center' }
}

const markerColors = (kind: MarkerKind) => {
  if (kind === 'pn') return { marker: rowFillColor.pnMarker, candidate: rowFillColor.pnCandidate }
  if (kind === 'gear') return { marker: rowFillColor.gearMarker, candidate: rowFillColor.gearCandidate }
  return { marker: rowFillColor.parameterMarker, candidate: rowFillColor.parameterCandidate }
}

const materialCache = new Map<string, Promise<{ material: MaterialExportData; parameters: JsonRecord }>>()

const loadMaterialBundle = (payload: Payload, materialId: string) => {
  if (!materialCache.has(materialId)) {
    materialCache.set(
      materialId,
      (async () => {
        const [material, parameters] = await Promise.all([
          payload.findByID({ collection: 'materials', id: materialId, overrideAccess: true }),
          payload.find({
            collection: 'material-parameters',
            where: { material: { equals: materialId } },
            limit: 1,
            overrideAccess: true,
          }),
        ])
        return {
          material: material as MaterialExportData,
          parameters: asRecord(parameters.docs[0]?.extraParameters),
        }
      })(),
    )
  }
  return materialCache.get(materialId)!
}

// 每个 BOM 行在标准 30 列里的「底行」：位号、数量、原始封装这些来自 BOM 行自己的值；物料信息留给后面的标记行与候选行
const baseOutput = (row: ConversionRow, customerName: string): Record<string, string | number> => {
  const normalized = asRecord(row.normalizedData)
  const hints = asRecord(normalized.parameterHints)
  const raw = asRecord(row.rawData)
  const signature = text(normalized.parameterSignature) || row.description || ''
  const values: Record<(typeof LEGACY_SHEET_COLUMNS)[number], string | number> = {
    'exp.col.no': row.rowNo,
    'exp.col.customer': customerName,
    'exp.col.customerCode': row.customerPartNumber || 'BOM_No_Client_PN',
    'field.refdes': row.refdes || '',
    'field.qty': row.qty ?? '',
    'exp.col.unit': sourceValue(raw, ['单位', '单位列', 'Unit']),
    'exp.col.repeat': 1,
    'exp.col.category': text(normalized.category),
    'exp.col.signature': signature,
    'exp.col.params': Object.values(hints).filter(Boolean).join(' ') || signature,
    'exp.col.customerGrade': text(normalized.customerGrade) || sourceValue(raw, ['客户物料等级', '物料等级']),
    'exp.col.layer': row.layer || '',
    'exp.col.customerPackage': row.packageRaw || '',
    'exp.col.mfrPn': (Array.isArray(normalized.manufacturerPNs) ? normalized.manufacturerPNs.join('\n') : '') || row.manufacturerPN || '',
    'exp.col.materialCode': '',
    'exp.col.materialName2': '',
    'exp.col.brandSpec': '',
    'exp.col.otherParams': '',
    'exp.col.mfrPartNumber': '',
    'exp.col.mfrName2': '',
    'exp.col.lifecycle': '',
    'exp.col.aml': '',
    'exp.col.totalCost': '',
    'exp.col.substituteGroup': '',
    'exp.col.materialGroup': '',
    'exp.col.processingCode': '',
    'exp.col.jumperLength': '',
    'exp.col.projectType': '',
    'exp.col.itemVersion': '',
    'exp.col.substituteRate': '',
  }
  return Object.fromEntries(LEGACY_SHEET_COLUMNS.map((column) => [LEGACY_COLUMN_OF[column], values[column]]))
}

const appendLegacySheet = async (payload: Payload, workbook: ExcelJS.Workbook, input: CreateConversionExportInput, usedNames: Set<string>, locale: Locale) => {
  const worksheet = workbook.addWorksheet(sanitizeSheetName(exportText(locale, 'exp.conversionName'), usedNames), { views: [{ state: 'frozen', ySplit: 1 }] })

  worksheet.columns = LEGACY_SHEET_COLUMNS.map((column, index) => {
    const header = exportText(locale, column)
    // 内部列（清单第 194 节）：默认写成隐藏列——数据还在文件里，接文件的人可以取消隐藏；outlineLevel 让 Excel 能一键展开。
    // showInternalColumns: true（导出面板勾了「显示内部列」）时不隐藏
    const hideInternal = !input.showInternalColumns && (LEGACY_INTERNAL_COLUMNS as readonly string[]).includes(column)
    return {
      header,
      key: LEGACY_COLUMN_KEYS[index],
      width: Math.min(Math.max(header.length + 4, 12), 28),
      ...(hideInternal ? { hidden: true, outlineLevel: 1 } : {}),
    }
  })

  const say = (key: (typeof LEGACY_SHEET_COLUMNS)[number] | 'exp.value.noLocalMatch' | 'exp.value.manualCheck' | 'exp.value.manualReview' | 'exp.value.manualVerify' | 'exp.value.na' | 'exp.value.noData') => exportText(locale, key)

  for (const row of input.rows) {
    const base = baseOutput(row, input.customerName)
    worksheet.addRow(base)
    const candidates = input.candidatesByRow.get(row.id) || []

    if (candidates.length === 0) {
      const noMatchRow = worksheet.addRow({
        ...base,
        [LEGACY_COLUMN_OF['exp.col.materialCode']]: say('exp.value.noLocalMatch'),
        [LEGACY_COLUMN_OF['exp.col.materialName2']]: say('exp.value.manualCheck'),
        [LEGACY_COLUMN_OF['exp.col.brandSpec']]: say('exp.value.manualReview'),
        [LEGACY_COLUMN_OF['exp.col.mfrName2']]: say('exp.value.na'),
        [LEGACY_COLUMN_OF['exp.col.lifecycle']]: say('exp.value.na'),
      })
      applyRowFill(noMatchRow, rowFillColor.noMatch, true)
      continue
    }

    const grouped = new Map<string, { kind: MarkerKind; candidates: ConversionCandidate[] }>()
    for (const candidate of candidates) {
      const marker = markerOf(candidate, locale)
      const group = grouped.get(marker.text)
      if (group) group.candidates.push(candidate)
      else grouped.set(marker.text, { kind: marker.kind, candidates: [candidate] })
    }

    for (const [marker, group] of grouped) {
      const colors = markerColors(group.kind)
      const markerRow = worksheet.addRow({
        ...base,
        [LEGACY_COLUMN_OF['exp.col.signature']]: marker,
        [LEGACY_COLUMN_OF['exp.col.params']]: marker,
        [LEGACY_COLUMN_OF['exp.col.materialCode']]: marker,
        [LEGACY_COLUMN_OF['exp.col.materialName2']]: marker,
        [LEGACY_COLUMN_OF['exp.col.brandSpec']]: reasonSummaryText(group.candidates[0]?.reasonSummary, locale) || marker,
        [LEGACY_COLUMN_OF['exp.col.mfrName2']]: say('exp.value.manualVerify'),
        [LEGACY_COLUMN_OF['exp.col.lifecycle']]: say('exp.value.na'),
      })
      applyRowFill(markerRow, colors.marker, true)

      for (const candidate of group.candidates) {
        const { material, parameters } = await loadMaterialBundle(payload, candidate.material)
        const candidateRow = worksheet.addRow({
          ...base,
          [LEGACY_COLUMN_OF['exp.col.materialCode']]: material.materialCode || '',
          [LEGACY_COLUMN_OF['exp.col.materialName2']]: material.normalizedName || '',
          [LEGACY_COLUMN_OF['exp.col.brandSpec']]: text(parameters['品牌/规格']) || reasonSummaryText(candidate.reasonSummary, locale) || '',
          [LEGACY_COLUMN_OF['exp.col.otherParams']]: text(parameters['其他参数信息']),
          [LEGACY_COLUMN_OF['exp.col.mfrPartNumber']]: material.manufacturerPN || text(parameters['制造商零件编号']),
          [LEGACY_COLUMN_OF['exp.col.mfrName2']]: material.manufacturer || text(parameters['制造厂名称(第二页)']),
          [LEGACY_COLUMN_OF['exp.col.lifecycle']]: material.lifecycleStatus || text(parameters['生命周期阶段']),
          [LEGACY_COLUMN_OF['exp.col.aml']]: text(parameters['AML等级(第二页)']),
          // 「总成本」写物料库里的原值（libraryTotalCost；没有就留空）。之前这里写的是候选名次（rank），是错的。
          // 不要写「采购成本 + 加工费」：这份导出是拿来回灌物料库的，写拆完的新总成本会让采购成本每回灌一次涨 0.3 元。
          // 升级窗口的退路（评审 P2-5）：迁移之后、成本回填跑完之前，存量行的新字段还是空——这两列退回读
          // 参数 JSON（旧行为），回填之后读新字段。列名候选与读取器、回填是同一份（导入器包 shared）
          [LEGACY_COLUMN_OF['exp.col.totalCost']]: material.libraryTotalCost ?? sourceValue(parameters, [MATERIAL_TOTAL_COST_HEADER]),
          [LEGACY_COLUMN_OF['exp.col.substituteGroup']]: text(parameters['替代组编号(第二页)']),
          [LEGACY_COLUMN_OF['exp.col.materialGroup']]: material.category || text(parameters['物料组(第三页)']),
          // 「加工费用代码」读物料上的 processingFeeCode.raw（第 197 节 A 路；之前读的是参数 JSON，
          // 存量行由成本回填把那一格搬到字段上）；存量行还没回填时同样退回参数 JSON
          [LEGACY_COLUMN_OF['exp.col.processingCode']]: material.processingFeeCode?.raw || sourceValue(parameters, [...MATERIAL_FEE_CODE_HEADERS]),
          [LEGACY_COLUMN_OF['exp.col.projectType']]: 'L',
          [LEGACY_COLUMN_OF['exp.col.itemVersion']]: say('exp.value.noData'),
          [LEGACY_COLUMN_OF['exp.col.substituteRate']]: candidate.rank === 1 ? '100' : '',
        })
        applyRowFill(candidateRow, colors.candidate)
      }
    }
  }

  styleHeaderRow(worksheet)

  worksheet.eachRow((excelRow, rowNumber) => {
    excelRow.alignment = { vertical: 'middle', wrapText: rowNumber === 1 ? false : true }
    excelRow.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        right: { style: 'thin', color: { argb: 'FFE5E7EB' } },
      }
    })
  })
}

const appendReviewSheet = (workbook: ExcelJS.Workbook, input: CreateConversionExportInput, usedNames: Set<string>, locale: Locale) => {
  // 人工确认结果：导出所按的那次匹配运行里，每一行最近一次的结论；没有结论的行只列状态
  const reviewSheet = workbook.addWorksheet(sanitizeSheetName(exportText(locale, 'exp.sheet.review'), usedNames), { views: [{ state: 'frozen', ySplit: 1 }] })
  reviewSheet.columns = REVIEW_SHEET_COLUMNS.map((column, index) => ({
    header: exportText(locale, column),
    key: REVIEW_COLUMN_KEYS[index],
    width: column === 'exp.col.no' ? 8 : REVIEW_WIDE_COLUMNS.has(column) ? 36 : 16,
  }))
  for (const row of input.rows) {
    const review = input.reviewsByRow?.get(row.id)
    const material = review?.material
    const source =
      review?.action === 'confirm_candidate' ? exportText(locale, 'exp.source.candidate') : review?.action === 'manual_bind' ? exportText(locale, 'review.manual_bind') : ''
    reviewSheet.addRow({
      [REVIEW_COLUMN_OF['exp.col.no']]: row.rowNo,
      [REVIEW_COLUMN_OF['field.refdes']]: row.refdes || '',
      [REVIEW_COLUMN_OF['exp.col.description']]: row.description || '',
      [REVIEW_COLUMN_OF['exp.col.rowStatus']]: exportRowStatusText(row.currentStatus, locale),
      [REVIEW_COLUMN_OF['exp.col.materialCode']]: material?.materialCode || '',
      [REVIEW_COLUMN_OF['exp.col.materialName']]: material?.normalizedName || '',
      [REVIEW_COLUMN_OF['exp.col.mfrPartNumber']]: material?.manufacturerPN || '',
      [REVIEW_COLUMN_OF['exp.col.source']]: source,
      [REVIEW_COLUMN_OF['exp.col.reviewer']]: review?.reviewer || '',
      [REVIEW_COLUMN_OF['exp.col.reviewedAt']]: review ? formatDateTime(review.reviewedAt, exportHtmlLang(locale)) : '',
      [REVIEW_COLUMN_OF['exp.col.comment']]: review?.comment || '',
    })
  }
  styleHeaderRow(reviewSheet)
  if (input.openRows && input.openRows > 0) {
    reviewSheet.addRow({})
    const note = reviewSheet.addRow({ [REVIEW_COLUMN_OF['exp.col.no']]: exportText(locale, 'exp.review.draftNote', { n: input.openRows }) })
    note.getCell(1).font = { bold: true, color: { argb: 'FFB45309' } }
  }
}

export const createBomConversionExport = async (payload: Payload, input: CreateConversionExportInput) => {
  materialCache.clear()
  const locale = input.locale ?? 'zh'
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()
  const usedNames = new Set<string>()
  let filename = `${sourceBaseName(input.bomFile.versionLabel)}-${exportText(locale, 'exp.conversionName')}.xlsx`

  if (input.template) {
    // 预加载所有候选涉及的物料与扩展参数，供纯函数模板求值器一次读取
    const enrichedCandidates = new Map<string, TemplateCandidateInfo[]>()
    for (const [rowId, list] of input.candidatesByRow) {
      const enriched: TemplateCandidateInfo[] = []
      for (const candidate of list) {
        const bundle = await loadMaterialBundle(payload, candidate.material).catch(() => null)
        enriched.push({
          materialId: candidate.material,
          rank: candidate.rank,
          score: candidate.score,
          matchSource: candidate.matchSource,
          reasonSummary: candidate.reasonSummary,
          material: bundle ? { ...bundle.material, parameters: bundle.parameters } : null,
        })
      }
      enrichedCandidates.set(rowId, enriched)
    }
    const reviewsMap = new Map<string, TemplateReviewInfo>()
    for (const [rowId, review] of input.reviewsByRow ?? []) {
      reviewsMap.set(rowId, {
        action: review.action,
        comment: review.comment,
        reviewedAt: review.reviewedAt,
        reviewer: review.reviewer,
        material: review.material ?? null,
      })
    }
    filename = appendCustomSheetsToWorkbook(
      workbook,
      input.template,
      {
        bomName: input.bomFile.versionLabel || input.bomFile.id,
        customerName: input.customerName,
        projectName: input.bomFile.projectName || '',
        openRows: input.openRows,
        rows: input.rows,
        candidatesByRow: enrichedCandidates,
        reviewsByRow: reviewsMap,
      },
      usedNames,
      locale,
    )
    if (input.template.includeLegacySheet) await appendLegacySheet(payload, workbook, input, usedNames, locale)
    if (input.template.includeReviewSheet) appendReviewSheet(workbook, input, usedNames, locale)
  } else {
    await appendLegacySheet(payload, workbook, input, usedNames, locale)
    appendReviewSheet(workbook, input, usedNames, locale)
  }
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  const stored = await putObject({
    type: 'export',
    originalFilename: filename,
    buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })

  // 同一秒内、内容相同的两次导出字节完全相同（工作簿里的创建时间精确到秒），存储键因此相同：按 key 复用文件库里的记录
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  return ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    // 范围说明插在扩展名前面（「xxx-转化结果-第 1 层.xlsx」）
    originalFilename: input.scopeSuffix ? filename.replace(/\.xlsx$/i, `${input.scopeSuffix}.xlsx`) : filename,
    mimeType,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: input.uploadedBy,
    sourceType: 'export',
  })
}
