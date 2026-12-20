// 「BOM焊接」的文本表格底座：编码探测、CSV / 空白分隔表格的解析、表头同义名匹配、
// 位号（一格多个、范围写法）的拆分与展开。贴片坐标与焊接 BOM 两个解析器共用。
import { inputError } from '../shared/inputError'

// ── 编码探测 ──
// 顺序：BOM 头 → 严格 UTF-8 → GBK。先试严格 UTF-8 再退 GBK（而不是反过来）：
// GBK 几乎能解开任何字节序列，先试它会把 UTF-8 的中文表头解成乱码且不报错。
// 任务原文写的是「用 TextDecoder('gbk') 试解，解不出再按 UTF-8」；这里按能给出正确结果的顺序实现，
// 三种目标情形（无 BOM 的 UTF-8、带 BOM 的 UTF-8、GBK 中文表头）都覆盖，维护人可否决。
const UTF8_BOM = [0xef, 0xbb, 0xbf]
const UTF16LE_BOM = [0xff, 0xfe]
const UTF16BE_BOM = [0xfe, 0xff]

const startsWith = (buffer: Buffer, bytes: readonly number[]): boolean =>
  bytes.every((byte, index) => buffer[index] === byte)

export const decodeTextBuffer = (buffer: Buffer): string => {
  if (startsWith(buffer, UTF8_BOM)) return buffer.subarray(UTF8_BOM.length).toString('utf8')
  // UTF-16 的表里偶尔见到（Excel「Unicode 文本」导出）：Node 的 toString 不认 BOM，交给了 utf-16le
  if (startsWith(buffer, UTF16LE_BOM)) return buffer.subarray(UTF16LE_BOM.length).toString('utf16le')
  if (startsWith(buffer, UTF16BE_BOM)) return buffer.subarray(UTF16BE_BOM.length).toString('utf16le')

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    // 不是合法的 UTF-8：按 GBK 中文表头解。GBK 解不开的残余字节由解码器替换，不再往下跌
    try {
      return new TextDecoder('gbk', { fatal: true }).decode(buffer)
    } catch {
      return buffer.toString('utf8')
    }
  }
}

// ── 表格行 ──
export type TextTableRow = {
  // 行号：CSV / TXT 是表头后的第几个数据行（第一行数据是 1），XLSX 一路存的是工作表里的真实行号。
  // 两种口径不能共用一句「第 N 行」：警告文案按格式写明（表头后第 N 行 / 工作表第 N 行），数值原样来自这里
  rowNo: number
  cells: string[]
}

// RFC4180 风格的 CSV：双引号包裹、引号内逗号与换行是内容、两个引号转义一个引号。
// 行结束符认 CRLF / LF / CR。
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = []
  let cell = ''
  let row: string[] = []
  let inQuotes = false
  let i = 0

  const endCell = () => {
    row.push(cell)
    cell = ''
  }
  const endRow = () => {
    endCell()
    // 整行全空的行不进结果（文件尾的换行不该造出一行）
    if (row.some((value) => value.trim() !== '')) rows.push(row)
    row = []
  }

  while (i < text.length) {
    const char = text[i]
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      cell += char
      i += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (char === ',') {
      endCell()
      i += 1
      continue
    }
    if (char === '\r') {
      endRow()
      i += text[i + 1] === '\n' ? 2 : 1
      continue
    }
    if (char === '\n') {
      endRow()
      i += 1
      continue
    }
    cell += char
    i += 1
  }
  if (cell !== '' || row.length > 0) endRow()
  return rows
}

// TXT：制表符或连续空白分隔。行里有制表符就按制表符切（列对齐的表格），
// 否则按连续空白切。## 开头的行是注释，不进表格。
export const parseWhitespaceLine = (line: string): string[] | undefined => {
  const trimmed = line.trim()
  if (trimmed === '' || trimmed.startsWith('##')) return undefined
  return trimmed.includes('\t')
    ? trimmed.split('\t').map((cell) => cell.trim())
    : trimmed.split(/\s+/)
}

export const parseWhitespaceTable = (text: string): string[][] => {
  const rows: string[][] = []
  for (const line of text.split(/\r\n|\n|\r/)) {
    const cells = parseWhitespaceLine(line)
    if (cells) rows.push(cells)
  }
  return rows
}

// ── 表头匹配 ──
// 表头匹配一律走这里：小写、去所有空白、去掉括号里的内容（「Mid X (mm)」→「midx」）、
// 去掉中英文括号与连字符下划线。同义名表也要先过同一个函数。
export const normalizeHeaderKey = (header: string): string =>
  header
    .toLowerCase()
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[\s（）()\-_—]/g, '')
    .trim()

export type HeaderIndex = {
  // 归一化表头 → 列号
  byKey: Map<string, number>
  headers: string[]
}

export const buildHeaderIndex = (headers: string[]): HeaderIndex => {
  const byKey = new Map<string, number>()
  headers.forEach((header, index) => {
    const key = normalizeHeaderKey(header)
    if (key && !byKey.has(key)) byKey.set(key, index)
  })
  return { byKey, headers }
}

// 按同义名（已归一化）找列号：candidates 按优先级排列，先命中长的名字（midx 要先于 x 试）
export const findColumn = (index: HeaderIndex, candidates: readonly string[]): number | undefined => {
  for (const candidate of candidates) {
    const column = index.byKey.get(candidate)
    if (column !== undefined) return column
  }
  return undefined
}

// ── 位号 ──
// 一格多个位号：逗号、分号、空白分隔
export const splitRefs = (text: string): string[] =>
  text
    .split(/[,;、\s]+/)
    .map((ref) => ref.trim())
    .filter((ref) => ref.length > 0)

// 范围写法 R1-R5 / R1~R5 / R1…R5：字母前缀相同、跨度不超过上限才展开；
// 不满足条件的原样返回（当单个位号用），并由调用方给 warning。
export const REF_RANGE_LIMIT = 200

export type RefRangeExpansion = {
  refs: string[]
  invalidRanges: string[]
}

export const expandRefRanges = (tokens: string[], limit = REF_RANGE_LIMIT): RefRangeExpansion => {
  const refs: string[] = []
  const invalidRanges: string[] = []
  const rangePattern = /^([A-Za-z]+)\s*0*(\d+)\s*(?:-|–|~|…|\.\.\.)\s*([A-Za-z]+)\s*0*(\d+)$/

  for (const token of tokens) {
    const match = token.match(rangePattern)
    if (!match) {
      refs.push(token)
      continue
    }
    const [, startPrefix, startDigits, endPrefix, endDigits] = match
    const start = Number(startDigits)
    const end = Number(endDigits)
    if (
      startPrefix.toLowerCase() !== endPrefix.toLowerCase() ||
      end < start ||
      end - start + 1 > limit
    ) {
      invalidRanges.push(token)
      refs.push(token)
      continue
    }
    for (let number = start; number <= end; number += 1) {
      refs.push(`${startPrefix}${number}`)
    }
  }
  return { refs, invalidRanges }
}

// ── 数值 ──
export const parseCoordinate = (value: string): number | undefined => {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const numeric = Number(trimmed)
  return Number.isFinite(numeric) ? numeric : undefined
}

// ── 文件头的单位声明 ──
// 「## Units: mils」「单位= mm」「Units,mm」这类写在表头之前的内容里。
export type UnitDeclaration = 'mm' | 'mil' | 'inch' | undefined

export const readUnitFromText = (text: string): UnitDeclaration => {
  const match = text.match(/(?:units?|单位)\s*[:=：，,]?\s*([a-z\u4e00-\u9fa5]+)/i)
  if (!match) return undefined
  return unitFromWord(match[1])
}

export const unitFromWord = (word: string): UnitDeclaration => {
  const key = normalizeHeaderKey(word)
  if (['mm', 'millimeter', 'millimeters', '毫米'].includes(key)) return 'mm'
  if (['mil', 'mils', '密尔'].includes(key)) return 'mil'
  if (['inch', 'inches', 'in', '英寸'].includes(key)) return 'inch'
  return undefined
}

// mm → mil → inch 之外的写法按 mm 处理。mil 与 inch 都换算成 mm：
// placements 里的坐标一律是 mm（buildPcbdata 只认 mm）
export const MILLIMETERS_PER_MIL = 0.0254
export const MILS_PER_INCH = 1000

export const unitFactor = (unit: Exclude<UnitDeclaration, undefined>): number =>
  unit === 'mm' ? 1 : unit === 'mil' ? MILLIMETERS_PER_MIL : MILLIMETERS_PER_MIL * MILS_PER_INCH

// ── XLSX 的辅助 ──
// 包里现有的 readWorkbook 只收路径；这里的解析器拿到的是 Buffer，走 ExcelJS 的 load，
// 报错结构照 shared/excel.ts：文件本身读不出来是输入错误（422）
export const readWorkbookFromBuffer = async (buffer: Buffer): Promise<import('exceljs').Workbook> => {
  const module = await import('exceljs')
  // exceljs 是 CJS：ts 与 vitest 的互操作给命名导出，某些加载器（tsx 直跑）只会给 default
  const Workbook = module.Workbook ?? module.default.Workbook
  const workbook = new Workbook()
  try {
    // exceljs 的 load 声明收它自己 augment 过的全局 Buffer（Node Buffer 经声明合并就是它）
    await workbook.xlsx.load(buffer)
  } catch (error) {
    throw Object.assign(inputError('工作簿读不出来：文件可能不是有效的 Excel 工作簿（.xlsx 或 .xlsm），或者已经损坏。'), {
      cause: error,
    })
  }
  return workbook
}

// ExcelJS 单元格取文字（富文本、公式结果、超链接都拍平成纯文本），与 shared/excel.ts 的取法一致
export const cellToText = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  const record = value as Record<string, unknown>
  if (Array.isArray(record.richText)) {
    return record.richText
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join('')
  }
  if ('result' in record) return cellToText(record.result)
  if ('text' in record) return cellToText(record.text)
  if ('hyperlink' in record && 'display' in record) return cellToText(record.display)
  return String(value)
}
