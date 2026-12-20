// 贴片坐标（Pick and Place）解析：认 Altium Designer 导出的三种文件 ——
// CSV、TXT（空白或制表符分隔、表头前可以有若干行 `## …` 注释）、XLSX（单表）。
// 输出的坐标一律换算成 mm（mil / inch 来源按文件头声明的单位换算），层归一成 top / bottom，
// Y 方向保持 AD 的原样（Y 向上为正）；翻成 InteractiveHtmlBom 的 Y 向下在 buildPcbdata 里做。
import { inputError } from '../shared/inputError'
import { getFileExtension } from '../shared/workbookSupport'
import { round6 } from './drawing'
import {
  buildHeaderIndex,
  cellToText,
  decodeTextBuffer,
  findColumn,
  MILS_PER_INCH,
  normalizeHeaderKey,
  parseCoordinate,
  parseCsv,
  parseWhitespaceLine,
  readUnitFromText,
  readWorkbookFromBuffer,
  splitRefs,
  unitFactor,
  unitFromWord,
  type UnitDeclaration,
} from './textTable'

export type SolderLayer = 'top' | 'bottom'

export interface SolderPlacement {
  ref: string
  footprint: string
  x: number
  y: number
  layer: SolderLayer
  rotation: number
  comment?: string
}

export interface PickAndPlaceResult {
  placements: SolderPlacement[]
  // 源文件声明的单位族（mm / mil）；inch 来源没有对应的取值，坐标已换算成 mm 时按 'mm' 报告并给 warning。
  // 注意：placements 里的 x / y 无论源单位是什么都已换算成 mm
  units: 'mm' | 'mil'
  sourceFormat: 'csv' | 'txt' | 'xlsx'
  warnings: string[]
}

export type PickAndPlaceProbe = { matched: boolean; reason?: string }

// ── 表头同义名（已归一化的小写键；匹配也按优先级，长名在前）──
const REF_HEADERS = ['designator', 'refdes', 'ref', 'reference', '位号', '元件标号']
const FOOTPRINT_HEADERS = ['footprint', 'package', 'footprintlib', '封装']
const X_HEADERS = ['midx', 'centerx', 'compx', '中心x', '中点x', 'x']
const Y_HEADERS = ['midy', 'centery', 'compy', '中心y', '中点y', 'y']
const LAYER_HEADERS = ['layer', 'layername', 'side', 'tb', 'layer1', '层', '层别', '贴装层']
const ROTATION_HEADERS = ['rotation', 'rot', '旋转', '角度']
const COMMENT_HEADERS = ['comment', 'value', '注释', '值', '值/注释']
const UNITS_HEADERS = ['units', '单位']

const LAYER_TOP_VALUES = new Set(['t', 'top', 'toplayer', 'topside', 'f', 'front', '顶层', '顶面', '前面'])
const LAYER_BOTTOM_VALUES = new Set(['b', 'bottom', 'bottomlayer', 'bottomside', 'back', '底层', '底面', '背面'])

const typeFromExtension = (fileName: string): 'csv' | 'txt' | 'xlsx' | undefined => {
  const ext = getFileExtension(fileName)
  if (ext === '.csv') return 'csv'
  if (ext === '.txt') return 'txt'
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx'
  return undefined
}

type ParsedTable = {
  headers: string[]
  rows: Array<{ rowNo: number; cells: string[] }>
  units: UnitDeclaration
}

// 表头行 = 第一行同时含位号列与 X、Y 列的行；表头之前的行当文件头（扫 Units 声明）
const isHeaderRow = (cells: string[]): boolean => {
  const index = buildHeaderIndex(cells)
  return (
    findColumn(index, REF_HEADERS) !== undefined &&
    findColumn(index, X_HEADERS) !== undefined &&
    findColumn(index, Y_HEADERS) !== undefined
  )
}

const headerRowOf = (rows: string[][]): number => rows.findIndex(isHeaderRow)

const readUnitsFromLeadingText = (lines: string[]): UnitDeclaration => {
  for (const line of lines) {
    const unit = readUnitFromText(line)
    if (unit) return unit
  }
  return undefined
}

const parseCsvTable = (text: string): ParsedTable => {
  const rows = parseCsv(text)
  const headerIndex = headerRowOf(rows)
  if (headerIndex < 0) {
    return { headers: [], rows: [], units: readUnitsFromLeadingText(rows.map((row) => row.join(' '))) }
  }
  return {
    headers: rows[headerIndex],
    rows: rows.slice(headerIndex + 1).map((cells, offset) => ({ rowNo: offset + 1, cells })),
    units: readUnitsFromLeadingText(rows.slice(0, headerIndex).map((row) => row.join(' '))),
  }
}

const parseTextTable = (buffer: Buffer, delimiter: 'csv' | 'txt'): ParsedTable => {
  const text = decodeTextBuffer(buffer)
  if (delimiter === 'csv') return parseCsvTable(text)

  // TXT 的单位声明通常写在 ## 注释里，而注释行不进表格行：按原始行扫，注释行也要看
  const rawLines = text.split(/\r\n|\n|\r/)

  const tableRows: string[][] = []
  let headerTableIndex = -1
  let headerRawIndex = -1
  rawLines.forEach((line, rawIndex) => {
    const cells = parseWhitespaceLine(line)
    if (!cells) return
    if (headerTableIndex < 0 && isHeaderRow(cells)) {
      headerTableIndex = tableRows.length
      headerRawIndex = rawIndex
    }
    tableRows.push(cells)
  })
  if (headerTableIndex < 0) {
    // 有的 CAD 导出文件名是 .txt、内容却是逗号分隔的（按空白分列整行只是一格）：按 CSV 再读一遍，
    // 仍没有表头才报找不到。只在没有空白分列表头时退回去，制表符文件里的逗号（注释、注释值）不受影响
    if (text.includes(',')) {
      const asCsv = parseCsvTable(text)
      if (asCsv.headers.length > 0) return asCsv
    }
    return { headers: [], rows: [], units: readUnitsFromLeadingText(rawLines) }
  }
  return {
    headers: tableRows[headerTableIndex],
    rows: tableRows.slice(headerTableIndex + 1).map((cells, offset) => ({ rowNo: offset + 1, cells })),
    units: readUnitsFromLeadingText(rawLines.slice(0, headerRawIndex)),
  }
}

const readUnitsFromWorksheet = (
  workbook: import('exceljs').Workbook,
  headerRowNumber: number,
): UnitDeclaration => {
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return undefined
  for (let rowNo = 1; rowNo < headerRowNumber; rowNo += 1) {
    const row = worksheet.getRow(rowNo)
    const values = row.values as Array<unknown>
    // 两种写法都认：一格写完「Units: mm」；或一格是「Units」、邻格是值
    for (let col = 1; col < values.length; col += 1) {
      const text = cellToText(values[col])
      const inline = readUnitFromText(text)
      if (inline) return inline
      const key = normalizeHeaderKey(text)
      if (UNITS_HEADERS.includes(key)) {
        const next = cellToText(values[col + 1] ?? values[col + 2])
        const unit = unitFromWord(next.trim())
        if (unit) return unit
      }
    }
  }
  return undefined
}

const parseXlsxTable = async (buffer: Buffer): Promise<ParsedTable> => {
  const workbook = await readWorkbookFromBuffer(buffer)
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return { headers: [], rows: [], units: undefined }

  const grid: Array<{ rowNo: number; cells: string[] }> = []
  worksheet.eachRow((row, rowNo) => {
    const cells: string[] = []
    row.eachCell({ includeEmpty: true }, (cell, colNo) => {
      cells[colNo - 1] = cellToText(cell.value)
    })
    grid.push({ rowNo, cells: cells.map((cell) => cell ?? '') })
  })

  const headerIndex = headerRowOf(grid.map((row) => row.cells))
  if (headerIndex < 0) return { headers: [], rows: [], units: undefined }

  return {
    headers: grid[headerIndex].cells,
    rows: grid.slice(headerIndex + 1).map((row, offset) => ({ rowNo: row.rowNo, cells: row.cells })),
    units: readUnitsFromWorksheet(workbook, grid[headerIndex].rowNo),
  }
}

// ── probe ──
// 靠扩展名快速分流，再看内容里有没有像贴片坐标表的表头（位号 + X + Y 列同时出现）
export const probePickAndPlace = async (fileName: string, buffer: Buffer): Promise<PickAndPlaceProbe> => {
  const type = typeFromExtension(fileName)
  if (!type) return { matched: false, reason: `不支持的贴片坐标文件扩展名：${fileName}（认 .csv / .txt / .xlsx / .xlsm）` }

  try {
    if (type === 'xlsx') {
      const workbook = await readWorkbookFromBuffer(buffer)
      const worksheet = workbook.worksheets[0]
      if (!worksheet) return { matched: false, reason: '工作簿里没有工作表' }
      const grid: string[][] = []
      worksheet.eachRow((row) => {
        const cells: string[] = []
        row.eachCell({ includeEmpty: true }, (cell, colNo) => {
          cells[colNo - 1] = cellToText(cell.value)
        })
        grid.push(cells)
      })
      if (headerRowOf(grid) >= 0) return { matched: true }
      return { matched: false, reason: '第一个工作表里找不到贴片坐标表头（需要同时有位号与 X、Y 列）' }
    }
    const table = parseTextTable(buffer, type)
    if (table.headers.length > 0) return { matched: true }
    return { matched: false, reason: '找不到贴片坐标表头（需要同时有位号与 X、Y 列）' }
  } catch {
    return { matched: false, reason: '文件读不出来：内容不是有效的表格' }
  }
}

// ── parse ──
export const parsePickAndPlace = async (buffer: Buffer, fileName: string): Promise<PickAndPlaceResult> => {
  const type = typeFromExtension(fileName)
  if (!type) {
    throw inputError(`不支持的贴片坐标文件扩展名：${fileName}（认 .csv / .txt / .xlsx / .xlsm）`)
  }

  const table = type === 'xlsx' ? await parseXlsxTable(buffer) : parseTextTable(buffer, type)
  if (table.headers.length === 0) {
    throw inputError('找不到贴片坐标表头：文件里需要同时有位号与 X、Y 列（表头列名认 Designator / RefDes / 位号 等，Mid X / Center-X / X 等）')
  }

  const headerIndex = buildHeaderIndex(table.headers)
  const refColumn = findColumn(headerIndex, REF_HEADERS)
  const footprintColumn = findColumn(headerIndex, FOOTPRINT_HEADERS)
  const xColumn = findColumn(headerIndex, X_HEADERS)
  const yColumn = findColumn(headerIndex, Y_HEADERS)
  const layerColumn = findColumn(headerIndex, LAYER_HEADERS)
  const rotationColumn = findColumn(headerIndex, ROTATION_HEADERS)
  const commentColumn = findColumn(headerIndex, COMMENT_HEADERS)
  const unitsColumn = findColumn(headerIndex, UNITS_HEADERS)

  if (refColumn === undefined || xColumn === undefined || yColumn === undefined) {
    throw inputError('贴片坐标表头不完整：位号列与中心 X、Y 列都要有')
  }

  // 单位：文件头声明为缺省，行内（units 列）可逐行覆盖。缺省 mm 并给 warning
  const warnings: string[] = []
  let declaredUnit: UnitDeclaration = table.units
  if (!declaredUnit) {
    declaredUnit = 'mm'
    warnings.push('文件头里没有找到单位声明（Units / 单位），坐标按 mm 处理')
  }
  // 封装列可有可无：没有时整份文件的封装按空处理，板上按 BOM 行的封装估算外形（没有 BOM 时是占位框），提示一次；
  // 有封装列而某一格为空的行仍是没放的器件，按行跳过
  if (footprintColumn === undefined) {
    warnings.push('坐标表里没有封装列：元器件的封装取 BOM 表里的（没有 BOM 或 BOM 表里找不到这一位号时按空处理，板子上按占位框画出）')
  }

  const cell = (row: { rowNo: number; cells: string[] }, column: number | undefined): string =>
    column === undefined ? '' : (row.cells[column] ?? '').trim()

  const placements: SolderPlacement[] = []
  const seenRefs = new Map<string, string>()
  const unplacedRows: string[] = []
  const unrecognizedLayers = new Map<string, number>()
  // 警告里的行号按格式写明口径：CSV / TXT 的行号是表头后的第几个数据行，XLSX 是工作表里的真实行号
  const rowLabel = type === 'xlsx' ? (row: { rowNo: number }) => `工作表第 ${row.rowNo} 行` : (row: { rowNo: number }) => `表头后第 ${row.rowNo} 行`

  for (const row of table.rows) {
    const refText = cell(row, refColumn)
    const footprint = cell(row, footprintColumn)
    const xText = cell(row, xColumn)
    const yText = cell(row, yColumn)
    if (refText === '' || (footprintColumn !== undefined && footprint === '')) {
      if (refText === '' && footprint === '' && xText === '' && yText === '') continue
      unplacedRows.push(`${rowLabel(row)}（位号或封装为空）`)
      continue
    }

    const xRaw = parseCoordinate(xText)
    const yRaw = parseCoordinate(yText)
    if (xRaw === undefined || yRaw === undefined) {
      unplacedRows.push(`${rowLabel(row)}（坐标不是数值：X=${xText || '空'} Y=${yText || '空'}）`)
      continue
    }

    // 行内 units 列（少见，但 AD 的导出配置里可以带）优先于文件头
    const rowUnitWord = cell(row, unitsColumn)
    const rowUnit = rowUnitWord ? readUnitFromText(`units ${rowUnitWord}`) : undefined
    const unit: Exclude<UnitDeclaration, undefined> = rowUnit ?? declaredUnit
    const factor = unitFactor(unit)

    const rotation = parseCoordinate(cell(row, rotationColumn)) ?? 0

    const layerWord = normalizeHeaderKey(cell(row, layerColumn))
    let layer: SolderLayer = 'top'
    if (layerColumn === undefined || layerWord === '') {
      // AD 导出一般都有层列；没有时按顶层，整份文件提示一次
      if (!warnings.some((warning) => warning.includes('层列'))) {
        warnings.push('层列缺失或为空，这些元器件按顶层（top）处理')
      }
    } else if (LAYER_TOP_VALUES.has(layerWord)) {
      layer = 'top'
    } else if (LAYER_BOTTOM_VALUES.has(layerWord)) {
      layer = 'bottom'
    } else {
      const count = unrecognizedLayers.get(layerWord) ?? 0
      unrecognizedLayers.set(layerWord, count + 1)
      layer = 'top'
    }

    const comment = cell(row, commentColumn) || undefined
    // 位号格里可能写了多个（逗号 / 分号 / 空白分隔）：坐标文件通常一行一个，多个时拆成多行同一个位置
    const refs = splitRefs(refText)
    for (const ref of refs) {
      const existing = seenRefs.get(ref)
      if (existing !== undefined) {
        warnings.push(`位号 ${ref} 重复（${existing}已给出，保留第一条位置）`)
        continue
      }
      seenRefs.set(ref, rowLabel(row))
      placements.push({
        ref,
        footprint,
        // 换算成 mm，收敛到 6 位小数（mil / inch 换算的浮点尾巴没有意义）
        x: round6(xRaw * factor),
        y: round6(yRaw * factor),
        layer,
        rotation,
        ...(comment !== undefined ? { comment } : {}),
      })
    }
  }

  if (unplacedRows.length > 0) {
    warnings.push(`跳过 ${unplacedRows.length} 行没有位号 / 封装 / 坐标的行：${unplacedRows.slice(0, 5).join('；')}${unplacedRows.length > 5 ? '……' : ''}`)
  }
  if (unrecognizedLayers.size > 0) {
    const detail = [...unrecognizedLayers.entries()].map(([value, count]) => `${value}×${count}`).join('、')
    warnings.push(`层列有无法识别的取值（${detail}），这些元器件按顶层（top）处理`)
  }

  // units 报源文件声明的单位族；inch 没有对应的取值，坐标已换算成 mm，按 'mm' 报告并说明
  let units: PickAndPlaceResult['units']
  if (declaredUnit === 'mil') {
    units = 'mil'
  } else {
    units = 'mm'
    if (declaredUnit === 'inch') {
      warnings.push(`源文件声明的单位是 inch（1 inch = ${MILS_PER_INCH} mil），坐标已换算成 mm`)
    }
  }

  return { placements, units, sourceFormat: type, warnings }
}
