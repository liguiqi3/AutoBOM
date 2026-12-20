// 焊接 BOM 解析：XLSX / CSV / TXT。位号列认一格多个位号（逗号、分号、空白分隔）与
// 范围写法（R1-R5、R1~R5、R1…R5，展开限制见 textTable.expandRefRanges）；
// 数量列没有时按位号数计；其余列原样放进 extra。同一份 BOM 里一个位号只属于一行。
import { inputError } from '../shared/inputError'
import { getFileExtension } from '../shared/workbookSupport'
import {
  buildHeaderIndex,
  cellToText,
  decodeTextBuffer,
  expandRefRanges,
  findColumn,
  normalizeHeaderKey,
  parseCoordinate,
  parseCsv,
  parseWhitespaceTable,
  readWorkbookFromBuffer,
  splitRefs,
} from './textTable'

export interface SolderBomRow {
  refs: string[]
  value: string
  footprint?: string
  quantity: number
  comment?: string
  extra: Record<string, string>
}

export type SolderBomResult = { rows: SolderBomRow[]; warnings: string[] }

const REF_HEADERS = ['designator', 'refdes', 'ref', 'reference', '位号', '元件标号', '元件编号']
// 值列先认明确的值/名称写法，没有时退而认 Comment / 注释（AD 的 BOM 里 Comment 就是值）
const VALUE_HEADERS = ['value', 'name', 'partname', '值', '规格', '描述', '型号']
const COMMENT_HEADERS = ['comment', '注释']
const FOOTPRINT_HEADERS = ['footprint', 'package', '封装', '封装列']
const QUANTITY_HEADERS = ['qty', 'quantity', '数量', '用量', '数量列']

type BomTable = {
  headers: string[]
  rows: Array<{ rowNo: number; cells: string[] }>
}

const headerRowOf = (rows: string[][]): number => {
  for (let i = 0; i < rows.length; i += 1) {
    const index = buildHeaderIndex(rows[i])
    if (findColumn(index, REF_HEADERS) !== undefined) return i
  }
  return -1
}

const parseTextTable = (buffer: Buffer, delimiter: 'csv' | 'txt'): BomTable => {
  const text = decodeTextBuffer(buffer)
  const rows = delimiter === 'csv' ? parseCsv(text) : parseWhitespaceTable(text)
  const headerIndex = headerRowOf(rows)
  if (headerIndex < 0) return { headers: [], rows: [] }
  return {
    headers: rows[headerIndex],
    rows: rows.slice(headerIndex + 1).map((cells, offset) => ({ rowNo: offset + 1, cells })),
  }
}

const parseXlsxTable = async (buffer: Buffer): Promise<BomTable> => {
  const workbook = await readWorkbookFromBuffer(buffer)
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return { headers: [], rows: [] }

  const grid: Array<{ rowNo: number; cells: string[] }> = []
  worksheet.eachRow((row, rowNo) => {
    const cells: string[] = []
    row.eachCell({ includeEmpty: true }, (cell, colNo) => {
      cells[colNo - 1] = cellToText(cell.value)
    })
    grid.push({ rowNo, cells: cells.map((cell) => cell ?? '') })
  })

  const headerIndex = headerRowOf(grid.map((row) => row.cells))
  if (headerIndex < 0) return { headers: [], rows: [] }
  return {
    headers: grid[headerIndex].cells,
    rows: grid.slice(headerIndex + 1).map((row) => ({ rowNo: row.rowNo, cells: row.cells })),
  }
}

export const parseSolderBom = async (buffer: Buffer, fileName: string): Promise<SolderBomResult> => {
  const ext = getFileExtension(fileName)
  let table: BomTable
  if (ext === '.csv') {
    table = parseTextTable(buffer, 'csv')
  } else if (ext === '.txt') {
    table = parseTextTable(buffer, 'txt')
  } else if (ext === '.xlsx' || ext === '.xlsm') {
    table = await parseXlsxTable(buffer)
  } else {
    throw inputError(`不支持的焊接 BOM 文件扩展名：${fileName}（认 .csv / .txt / .xlsx / .xlsm）`)
  }

  if (table.headers.length === 0) {
    // 表头行按「含有位号列」识别，走到这里就是整份文件里没有位号列
    throw inputError('找不到焊接 BOM 表头：文件里需要有一列位号（表头列名认 Designator / RefDes / Ref / 位号 等）')
  }

  const headerIndex = buildHeaderIndex(table.headers)
  // 表头行就是按位号列认出来的，到这里 refColumn 必然存在
  const refColumn = findColumn(headerIndex, REF_HEADERS) as number
  // 值列：先认 Value / 值 / 规格 等；没有时 Comment / 注释 列就当值列
  let valueColumn = findColumn(headerIndex, VALUE_HEADERS)
  const commentColumn = findColumn(headerIndex, COMMENT_HEADERS)
  const separateCommentColumn = valueColumn !== undefined && commentColumn !== undefined && commentColumn !== valueColumn ? commentColumn : undefined
  if (valueColumn === undefined && commentColumn !== undefined) valueColumn = commentColumn
  const footprintColumn = findColumn(headerIndex, FOOTPRINT_HEADERS)
  const quantityColumn = findColumn(headerIndex, QUANTITY_HEADERS)

  const warnings: string[] = []
  if (valueColumn === undefined) {
    warnings.push('没有找到值列（Comment / Value / 值 / 规格 等），值按空字符串处理')
  }
  // 警告里的行号按格式写明口径：CSV / TXT 的行号是表头后的第几个数据行，XLSX / XLSM 是工作表里的真实行号
  const rowLabel = ext === '.xlsx' || ext === '.xlsm' ? (row: { rowNo: number }) => `工作表第 ${row.rowNo} 行` : (row: { rowNo: number }) => `表头后第 ${row.rowNo} 行`

  const cell = (row: { rowNo: number; cells: string[] }, column: number | undefined): string =>
    column === undefined ? '' : (row.cells[column] ?? '').trim()

  const rows: SolderBomRow[] = []
  const refOwner = new Map<string, { rowLabel: string; value: string }>()
  const unplaceable: string[] = []

  for (const row of table.rows) {
    const refText = cell(row, refColumn)
    const value = cell(row, valueColumn)
    const footprint = cell(row, footprintColumn) || undefined
    // 有独立的 Comment / 注释 列时，comment 才与 value 分开
    const comment = separateCommentColumn === undefined ? undefined : cell(row, separateCommentColumn) || undefined
    const extra: Record<string, string> = {}
    // 其余列原样放进 extra（表头保留原文；没有表头的列跳过）
    table.headers.forEach((header, column) => {
      if (
        column === refColumn ||
        column === valueColumn ||
        column === separateCommentColumn ||
        column === footprintColumn ||
        column === quantityColumn
      ) {
        return
      }
      const key = header.trim()
      if (!key) return
      const text = cell(row, column)
      if (text === '') return
      extra[key] = text
    })

    if (refText === '') {
      // 整行都空的数据行（Excel 尾部的空行）不提示；有其它内容但缺位号的行提示
      const hasOther = Object.keys(extra).length > 0 || value !== '' || footprint !== undefined
      if (hasOther) unplaceable.push(`${rowLabel(row)}（位号为空）`)
      continue
    }

    const tokens = splitRefs(refText)
    const { refs, invalidRanges } = expandRefRanges(tokens)
    for (const invalid of invalidRanges) {
      warnings.push(`位号范围「${invalid}」不展开：两端的字母前缀要相同、跨度不超过 200，按单个位号原样保留`)
    }

    if (refs.length === 0) {
      unplaceable.push(`${rowLabel(row)}（位号格里没有可用的位号）`)
      continue
    }

    const ownedRefs: string[] = []
    for (const ref of refs) {
      const owner = refOwner.get(ref)
      if (owner) {
        warnings.push(`位号 ${ref} 在${owner.rowLabel}（${owner.value || '值为空'}）已经出现过，本行不再计入`)
        continue
      }
      refOwner.set(ref, { rowLabel: rowLabel(row), value })
      ownedRefs.push(ref)
    }
    if (ownedRefs.length === 0) continue

    const quantityCell = cell(row, quantityColumn)
    const quantityFromCell = quantityCell === '' ? undefined : parseCoordinate(quantityCell)
    if (quantityCell !== '' && quantityFromCell === undefined) {
      warnings.push(`${rowLabel(row)}的数量「${quantityCell}」不是数值，按位号数 ${ownedRefs.length} 处理`)
    }

    rows.push({
      refs: ownedRefs,
      value,
      ...(footprint !== undefined ? { footprint } : {}),
      quantity: quantityFromCell !== undefined && quantityFromCell > 0 ? quantityFromCell : ownedRefs.length,
      ...(comment !== undefined ? { comment } : {}),
      extra,
    })
  }

  if (unplaceable.length > 0) {
    warnings.push(`跳过 ${unplaceable.length} 行没有位号的行：${unplaceable.slice(0, 5).join('；')}${unplaceable.length > 5 ? '……' : ''}`)
  }

  return { rows, warnings }
}
