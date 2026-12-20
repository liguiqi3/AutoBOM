// 两个上传文件的对比（清单第 188 节）：先校验是不是 BOM，再按换版对比的同一套配对算差异；每一处差异定了取舍之后导出合并结果。
// 文件只在这一次请求里解析（临时目录），不进对象存储、不建任务、不写数据库；解析与标准化直接调 bomImporter 的实现，
// 与上传预览是同一条代码路径。合并只认核心包的 mergeBomDiff：页面按它算「还剩几处没定」，导出时这里再算一遍
import { diffBomVersions, entryNeedsChoice, mergeBomDiff, resolutionOf, type BomDiffEntry, type BomDiffResult, type BomDiffRowInput, type DiffChoice, type DiffResolution } from '@autobom/core'
import { previewBomFile, type BomPreviewResult, type BomPreviewRow } from '@autobom/importers'
import ExcelJS from 'exceljs'

import type { Locale } from '@/i18n/config'
import { translatorFor } from '@/i18n/language'
import { writeExcelTable } from '@/lib/utils/excel'
import { PublicError } from '@/lib/utils/errors'

const NOT_BOM = '这个文件不像 BOM：没有找到表头（要有位号列，以及描述列或原厂料号列）。'
const NO_ROWS = '这个文件里没有可对比的数据行。'
const UNREADABLE = '这个文件打不开，请确认是有效的 Excel 文件。'
const UNDECIDED = '还有差异没定：每一处先选「保留左侧」或「采用右侧」再导出。'
// 开放接口的取舍参数不合法（与应用里 /api/bom/compare/files/export 的同一句，apiMessages 已收录）
const BAD_CHOICES = '取舍数据不合法，请刷新页面重新选择。'
export const COMPARE_FILE_MESSAGES = { NOT_BOM, NO_ROWS, UNREADABLE, UNDECIDED } as const

export type CompareSide = 'left' | 'right'

export type CompareFileParse = {
  fileName: string
  // 实际解析的工作表与表头行
  sheet: string
  headerRow: number
  headers: string[]
  // 解析出来的数据行（规格过滤之后）
  rowCount: number
  skipped: number
  specSource: BomPreviewResult['specSource']
  warnings: string[]
  rows: BomDiffRowInput[]
}

// 校验没过：原因回给调用方，并带上是哪一侧的文件
export class CompareFileError extends PublicError {
  readonly side: CompareSide
  constructor(message: string, side: CompareSide) {
    super(message, 422)
    this.side = side
  }
}

// 行号在两个文件里都会重复，所以对比用的行标识带上前缀：左 L、右 R
export const compareRowPrefix = (side: CompareSide): string => (side === 'left' ? 'L' : 'R')

const LAYER_HEADERS = new Set(['pcb板层', '客户pcb板层', '所属pcb层', '层', 'layer'])
// 贴片面不在预览的标准字段里，按几个常见的列名从原始值里取
const layerOf = (raw: Record<string, unknown>): string => {
  for (const [key, value] of Object.entries(raw)) {
    if (!LAYER_HEADERS.has(key.trim().toLowerCase())) continue
    if (value !== null && value !== undefined && String(value).trim() !== '') return String(value)
  }
  return ''
}

const toDiffRow = (item: BomPreviewRow, rowId: string): BomDiffRowInput => ({
  rowId,
  rowNo: item.rowNo,
  refdes: item.refdes,
  customerPartNumber: item.customerPN,
  manufacturerPN: item.manufacturerPN,
  description: item.description,
  packageRaw: item.package,
  qty: item.qty,
  layer: layerOf(item.raw),
})

export const parseCompareFile = async (filePath: string, side: CompareSide, fileName: string): Promise<CompareFileParse> => {
  let preview: BomPreviewResult
  try {
    // 不截断：对比要用整份文件
    preview = await previewBomFile(filePath, { limit: Number.MAX_SAFE_INTEGER })
  } catch {
    throw new CompareFileError(UNREADABLE, side)
  }
  const sheet = preview.sheets.find((item) => item.name === preview.activeSheet)
  // 表头都认不出来就不当 BOM：位号列要有，描述列或原厂料号列至少有一个
  if (!sheet || sheet.headerRow === null) throw new CompareFileError(NOT_BOM, side)
  if (preview.rows.length === 0) throw new CompareFileError(NO_ROWS, side)
  const prefix = compareRowPrefix(side)
  const rows = preview.rows.map((item, index) => toDiffRow(item, `${prefix}${index}`))
  return {
    fileName,
    sheet: sheet.name,
    headerRow: sheet.headerRow,
    headers: sheet.headers,
    rowCount: rows.length,
    skipped: preview.totalSkipped,
    specSource: preview.specSource,
    warnings: preview.warnings.slice(0, 5),
    rows,
  }
}

export const diffCompareFiles = (left: CompareFileParse, right: CompareFileParse): BomDiffResult => diffBomVersions(left.rows, right.rows)

// 给页面的元信息（不带行）：行都在差异里
export const compareFileMeta = (file: CompareFileParse) => ({
  fileName: file.fileName,
  sheet: file.sheet,
  headerRow: file.headerRow,
  headers: file.headers.slice(0, 40),
  rowCount: file.rowCount,
  skipped: file.skipped,
  specSource: file.specSource,
  warnings: file.warnings,
})

export type CompareFileMeta = ReturnType<typeof compareFileMeta>

export const compareFileResponse = (left: CompareFileParse, right: CompareFileParse, diff: BomDiffResult) => ({
  left: compareFileMeta(left),
  right: compareFileMeta(right),
  diff,
})

// 取舍数据（开放接口的合并导出用）：JSON 文本，对象，键是差异的行标识，值只有 base（保留左侧）/ target（采用右侧）两种；
// 别的写法一律按不合法处理（与应用里 /api/bom/compare/files/export 的 readChoices 同一个口径，纯函数便于单测）
export const parseCompareChoices = (raw: string): Record<string, DiffChoice> => {
  let parsed: unknown
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch {
    throw new PublicError(BAD_CHOICES, 422)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new PublicError(BAD_CHOICES, 422)
  const out: Record<string, DiffChoice> = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (value !== 'base' && value !== 'target') throw new PublicError(BAD_CHOICES, 422)
    out[key] = value
  }
  return out
}

export type CompareFilesExportInput = {
  left: CompareFileParse
  right: CompareFileParse
  diff: BomDiffResult
  choices: Record<string, DiffChoice>
  // 导出语言：不传时是中文
  locale?: Locale
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
// Excel 的单元格不能以 = + - @ 开头（会被当成公式）：料号与描述原样写进去，这里只防这一种
const safeText = (value: unknown) => {
  const out = text(value)
  return /^[=+\-@]/.test(out) ? `'${out}` : out
}
const num = (value: number | null | undefined): number | '' => (typeof value === 'number' && Number.isFinite(value) ? value : '')

const FIELD_COLUMNS: Array<{ key: keyof Pick<BomDiffRowInput, 'refdes' | 'customerPartNumber' | 'manufacturerPN' | 'description' | 'packageRaw' | 'qty' | 'layer'>; width: number }> = [
  { key: 'refdes', width: 18 },
  { key: 'customerPartNumber', width: 22 },
  { key: 'manufacturerPN', width: 26 },
  { key: 'description', width: 42 },
  { key: 'packageRaw', width: 12 },
  { key: 'qty', width: 10 },
  { key: 'layer', width: 10 },
]
const RESOLUTION_KEYS: Record<DiffResolution, string> = {
  unchanged: 'fc.resolution.unchanged',
  target: 'fc.resolution.target',
  base: 'fc.resolution.base',
  undecided: 'fc.resolution.undecided',
}

// 合并结果的 Excel：第一张表是合并后的 BOM（每一行标明是怎么来的），第二张表是差异明细
export const createCompareFilesWorkbook = async (input: CompareFilesExportInput): Promise<{ buffer: Buffer; filename: string }> => {
  const { rows, summary } = mergeBomDiff(input.diff, input.choices)
  // 导出只在每一处差异都定了之后：没定的那几行按哪一侧算都没凭据
  if (summary.undecided > 0) throw new PublicError(UNDECIDED, 422)
  const say = translatorFor(input.locale ?? 'zh')
  const stampFormatter = new Intl.DateTimeFormat(input.locale ?? 'zh', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()

  // ---- 合并结果 ----
  const merged = workbook.addWorksheet(say('fc.sheet.merged'))
  const info: Array<[string, string]> = [
    [say('fc.leftFile'), `${input.left.fileName} · ${say('fc.sheetName')} ${input.left.sheet}`],
    [say('fc.rightFile'), `${input.right.fileName} · ${say('fc.sheetName')} ${input.right.sheet}`],
    [say('fc.export.generatedAt'), stampFormatter.format(new Date())],
    [say('fc.export.summaryLine'), `${summary.total} / ${summary.unchanged} / ${summary.taken} / ${summary.kept}`],
  ]
  info.forEach(([name, value], index) => {
    const row = merged.getRow(index + 1)
    row.getCell(1).value = name
    row.getCell(1).font = { bold: true }
    row.getCell(2).value = safeText(value)
  })
  const headers = [say('fc.col.sourceRow'), ...FIELD_COLUMNS.map((column) => say(`cmp.field.${column.key}`)), say('fc.col.resolution'), say('fc.col.baseRow'), say('fc.col.targetRow')]
  const widths = [12, ...FIELD_COLUMNS.map((column) => column.width), 18, 12, 12]
  const table = rows.map((item) => [
    item.rowNo,
    ...FIELD_COLUMNS.map((column) => (column.key === 'qty' ? num(item.qty) : safeText(item[column.key]))),
    say(RESOLUTION_KEYS[item.resolution]),
    item.baseRowNo === null ? '' : item.baseRowNo,
    item.targetRowNo === null ? '' : item.targetRowNo,
  ])
  writeExcelTable(merged, info.length + 2, headers, table, widths, '#,##0')

  // ---- 差异明细（只列要人定的那几类）----
  const changes = workbook.addWorksheet(say('fc.sheet.changes'))
  const changeHeaders = [say('cmp.col.kind'), say('fc.col.baseRow'), say('fc.col.targetRow'), say('fc.col.resolution'), say('cmp.col.changes'), say('cmp.col.addedRefdes'), say('cmp.col.removedRefdes')]
  const changeRows = input.diff.entries.filter(entryNeedsChoice).map((entry: BomDiffEntry) => [
    say(`cmp.kind.${entry.kind}`),
    entry.base?.rowNo ?? '',
    entry.target?.rowNo ?? '',
    say(RESOLUTION_KEYS[resolutionOf(entry, input.choices)]),
    entry.changes.map((change) => `${say(`cmp.field.${change.field}`)}: ${change.before || '—'} → ${change.after || '—'}`).join('\n'),
    entry.addedRefdes.join(', '),
    entry.removedRefdes.join(', '),
  ])
  writeExcelTable(changes, 1, changeHeaders, changeRows, [16, 12, 12, 18, 56, 24, 24], '#,##0')
  changeRows.forEach((values, index) => {
    changes.getRow(index + 2).alignment = { vertical: 'top', wrapText: true }
  })

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  const stamp = stampFormatter.format(new Date()).replace(/[^0-9]/g, '')
  return { buffer, filename: `${say('fc.export.name')}-${stamp}.xlsx` }
}
