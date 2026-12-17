import path from 'path'

import ExcelJS from 'exceljs'

import { cellValueToPrimitive, findHeaderRow, readWorkbook } from '../../shared/excel'
import { inputError } from '../../shared/inputError'
import { applyImportSpec, isEmptyImportSpec, materializeSpecValues, suggestColumnsFromHeaders, type ImportSpec } from '../../shared/importSpec'
import { normalizeHeader } from '../../shared/normalizers'
import { looksLikeBomHeader, normalize, parse, type BomParseOptions } from './index'

// 上传前实时解析预览（v0.18.0）：与正式导入同一套代码路径——表头识别、列名归一、合并单元格填充、标准化都直接调
// bomImporter 自己的实现，预览里看到的就是 Worker 会导入的。只读探测，不写任何东西

export type BomPreviewSheet = {
  name: string
  // 识别到的表头行（前 30 行里最像表头的那一行）；识别不到为 null
  headerRow: number | null
  headers: string[]
  // 按表头自动建议的列映射（用户可以一键采纳）
  suggestedColumns: ReturnType<typeof suggestColumnsFromHeaders>
  dataRowCount: number
}

export type BomPreviewRow = {
  rowNo: number
  refdes: string
  customerPN: string
  manufacturerPN: string
  description: string
  qty: number | null
  package: string
  category: string
  // 按规格解析后的原始值（设计器里对照「原始列 → 标准字段」用）
  raw: Record<string, unknown>
}

export type BomPreviewResult = {
  fileName: string
  sheets: BomPreviewSheet[]
  // 按规格（sheet 名称 / 正则）或默认顺序（客户BOM 优先）实际会被解析的 sheet
  activeSheet: string | null
  // 这次预览用的规格来源：用户给的 / 自动套用的建议映射 / 没有
  specSource: 'explicit' | 'suggested' | 'none'
  // 与 Worker 完全相同的 parse 调用得到的行数，以及规格过滤后的行数
  totalParsed: number
  totalSkipped: number
  totalAfterFilter: number
  rows: BomPreviewRow[]
  skippedRows: Array<{ rowNo: number; filterId: string }>
  warnings: string[]
}

// 表头探测直接用 parse 的同一个判定（looksLikeBomHeader）：预览里识别到的表头行就是 Worker 将来用的那一行
const headerRowOf = (worksheet: ExcelJS.Worksheet): number | undefined => findHeaderRow(worksheet, looksLikeBomHeader)

const headersOf = (worksheet: ExcelJS.Worksheet, headerRow: number): string[] => {
  const values = (worksheet.getRow(headerRow).values as unknown[]) ?? []
  const seen = new Map<string, number>()
  const out: string[] = []
  values.forEach((value, index) => {
    if (index === 0) return
    const header = normalizeHeader(cellValueToPrimitive(value))
    if (!header) return
    const count = (seen.get(header) ?? 0) + 1
    seen.set(header, count)
    out.push(count > 1 ? `${header}__${count}` : header)
  })
  return out
}

export const probeWorkbook = async (filePath: string): Promise<{ sheets: BomPreviewSheet[]; workbook: ExcelJS.Workbook }> => {
  const workbook = await readWorkbook(filePath)
  const sheets: BomPreviewSheet[] = workbook.worksheets.map((worksheet) => {
    const headerRow = headerRowOf(worksheet) ?? null
    return {
      name: worksheet.name,
      headerRow,
      headers: headerRow ? headersOf(worksheet, headerRow) : [],
      suggestedColumns: headerRow ? suggestColumnsFromHeaders(headersOf(worksheet, headerRow)) : [],
      dataRowCount: headerRow ? Math.max(0, worksheet.rowCount - headerRow) : 0,
    }
  })
  return { sheets, workbook }
}

// 预览：按与 Worker 相同的 parse 选项解析整份文件（不截断，行数要准），套规格，再取前 limit 行给人看。
// 没给规格时默认套用「建议列映射」（suggested = true），让用户一打开就看到配置能带来的效果；要看看不配置的原始结果时传 useSuggestions: false
export const previewBomFile = async (
  filePath: string,
  options: { arrangement?: BomParseOptions['arrangement']; spec?: ImportSpec; limit?: number; useSuggestions?: boolean } = {},
): Promise<BomPreviewResult> => {
  const fileName = path.basename(filePath)
  const { sheets } = await probeWorkbook(filePath)
  if (sheets.length === 0) throw inputError('文件里没有工作表。')

  const explicitSpec = options.spec
  const sheetName = explicitSpec?.sheet?.name
  // 规格用正则选 sheet 时，这里先把名字算出来交给 parse（parse 只认名称）
  let resolvedSheetName = sheetName
  if (!resolvedSheetName && explicitSpec?.sheet?.pattern) {
    try {
      const regex = new RegExp(explicitSpec.sheet.pattern, 'i')
      resolvedSheetName = sheets.find((sheet) => regex.test(sheet.name))?.name
    } catch {
      resolvedSheetName = undefined
    }
  }

  const activeSheetName =
    resolvedSheetName ?? (sheets.some((sheet) => sheet.name === '客户BOM') ? '客户BOM' : sheets.find((sheet) => sheet.headerRow)?.name ?? sheets[0].name)

  // 没给规格、或给的是空规格（只有 { version: 1 }，设计器刚打开新建页就是这个）且没显式关掉建议时：
  // 把当前 sheet 的建议列映射当规格用，让用户一选文件就看到配置生效后的效果
  const hasExplicitRules = !isEmptyImportSpec(explicitSpec)
  const useSuggestions = options.useSuggestions !== false && !hasExplicitRules
  const suggested = useSuggestions ? (sheets.find((sheet) => sheet.name === activeSheetName)?.suggestedColumns ?? []) : []
  const spec: ImportSpec | undefined = hasExplicitRules ? explicitSpec : suggested.length > 0 ? { version: 1, columns: suggested } : undefined

  const parsed = await parse(filePath, {
    arrangement: options.arrangement || '列',
    sheetName: resolvedSheetName,
    headerRow: spec?.sheet?.headerRow,
  })
  const applied = applyImportSpec(parsed, spec)
  const landed = materializeSpecValues(applied.records)
  const normalized = normalize(landed)
  const skippedByRow = new Map(applied.skipped.map((item) => [item.rowNo, item.filterId]))
  const limit = options.limit ?? 30

  const rows: BomPreviewRow[] = normalized.slice(0, limit).map((record) => ({
    rowNo: record.rowNo,
    refdes: record.normalized.refdes ?? '',
    customerPN: record.normalized.customerPartNumber ?? '',
    manufacturerPN: record.normalized.manufacturerPN ?? '',
    description: record.normalized.description ?? '',
    qty: record.normalized.qty ?? null,
    package: record.normalized.packageRaw ?? '',
    category: String(record.normalized.normalizedData.category ?? ''),
    raw: Object.fromEntries(Object.entries(record.raw).filter(([key]) => !key.startsWith('__'))),
  }))

  const activeSheet = activeSheetName

  return {
    fileName,
    sheets,
    activeSheet,
    // 这次预览用的是什么规格：explicit = 用户给的；suggested = 自动套用的建议映射；none = 没有规格（原始解析结果）
    specSource: hasExplicitRules ? ('explicit' as const) : suggested.length > 0 ? ('suggested' as const) : ('none' as const),
    totalParsed: parsed.length,
    totalSkipped: skippedByRow.size,
    totalAfterFilter: applied.records.length,
    rows,
    skippedRows: applied.skipped.slice(0, limit),
    warnings: applied.warnings,
  }
}
