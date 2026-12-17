import ExcelJS from 'exceljs'

import { inputError } from './inputError'
import { normalizeHeader } from './normalizers'
import type { ParsedRecord } from './types'

export const WORKBOOK_UNREADABLE_MESSAGE = '工作簿读不出来：文件可能不是有效的 Excel 工作簿（.xlsx 或 .xlsm），或者已经损坏。'

// 文件系统层面的错误（文件不存在、没有权限……）不是文件内容的问题：原样抛出，由调用方按意外错误处理。
// 这类错误带 POSIX 的错误码；文件不存在时 ExcelJS 换成它自己的 Error（没有错误码，只有这一句原文），按原文认出来
const isSystemError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && /^[A-Z]{3,}$/.test(code)) return true
  return error instanceof Error && /^File not found: /.test(error.message)
}

// 读工作簿。文件本身读不出来（不是有效的 Excel 工作簿、已经损坏、ExcelJS 解析它时出错）是文件的问题、不是程序缺陷：
// 按输入错误（422）报，页面与任务记录里是一句读得懂的原因；ExcelJS 原本的报错留在 cause 里。
// 实测过的一种：历史工作簿的批注部件对不上时 ExcelJS 抛 “Cannot read properties of undefined (reading 'comments')”，
// 不包一层的话，上传前的预览接口只能回 500 与一句通用文案
export const readWorkbook = async (filePath: string): Promise<ExcelJS.Workbook> => {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.readFile(filePath)
  } catch (error) {
    if (isSystemError(error)) throw error
    throw Object.assign(inputError(WORKBOOK_UNREADABLE_MESSAGE), { cause: error })
  }
  return workbook
}

export const cellValueToPrimitive = (value: unknown): unknown => {
  // Excel 里超出日期范围的数值会被读成无效的 Date，直接转 ISO 会抛 RangeError 并让整个导入失败：按空单元格处理
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (!value || typeof value !== 'object') return value

  const record = value as Record<string, unknown>
  if (Array.isArray(record.richText)) {
    return record.richText
      .map((part) => {
        if (part && typeof part === 'object' && 'text' in part) return String((part as { text?: unknown }).text ?? '')
        return ''
      })
      .join('')
  }
  if ('result' in record) return cellValueToPrimitive(record.result)
  if ('text' in record) return record.text
  if ('hyperlink' in record && 'display' in record) return record.display

  return String(value)
}

export const worksheetToRecords = (worksheet: ExcelJS.Worksheet, headerRowNumber?: number): ParsedRecord[] => {
  const headerRow = headerRowNumber ?? detectHeaderRow(worksheet)
  const headers = worksheet
    .getRow(headerRow)
    .values as Array<unknown>

  const seenHeaders = new Map<string, number>()
  const normalizedHeaders = headers.map((value) => {
    const header = normalizeHeader(cellValueToPrimitive(value))
    if (!header) return ''

    const count = (seenHeaders.get(header) ?? 0) + 1
    seenHeaders.set(header, count)
    return count > 1 ? `${header}__${count}` : header
  })
  const records: ParsedRecord[] = []

  worksheet.eachRow((row, rowNo) => {
    if (rowNo <= headerRow) return
    const raw: Record<string, unknown> = {}
    let hasValue = false

    row.eachCell({ includeEmpty: false }, (cell, colNo) => {
      const header = normalizedHeaders[colNo]
      if (!header) return
      const value = cellValueToPrimitive(cell.value)
      raw[header] = value
      if (value !== null && value !== undefined && String(value).trim() !== '') {
        hasValue = true
      }
    })

    if (hasValue) records.push({ rowNo, raw })
  })

  return records
}

export const detectHeaderRow = (worksheet: ExcelJS.Worksheet): number => {
  let fallback = 1

  worksheet.eachRow((row, rowNo) => {
    const values = (row.values as Array<unknown>).map((value) => normalizeHeader(cellValueToPrimitive(value)))
    if (
      values.includes('位号') ||
      values.includes('RefDes') ||
      values.includes('Designator') ||
      values.includes('客户编码')
    ) {
      fallback = rowNo
      return false
    }
    return undefined
  })

  return fallback
}

export const findHeaderRow = (
  worksheet: ExcelJS.Worksheet,
  predicate: (headers: string[]) => boolean,
): number | undefined => {
  let detected: number | undefined

  worksheet.eachRow((row, rowNo) => {
    const headers = (row.values as Array<unknown>).map((value) => normalizeHeader(cellValueToPrimitive(value)))
    if (predicate(headers)) {
      detected = rowNo
      return false
    }
    return undefined
  })

  return detected
}
