import ExcelJS from 'exceljs'

import type { SheetRow } from './boms'

// 把一张表写进工作簿：第一行是表头（或者先有一行合并的标题），下面每行一条记录。
// 只写内容，不带公式、合并（标题那一行除外）与数据验证。
// 时间写死成 SAMPLE_STAMP：元数据里的 created / modified 在这里，压缩包里每个条目的时间在 build.ts 的 workbookBytes 里。
// 这样同一台机器上重新生成，得到逐字节相同的文件

export const SAMPLE_WORKBOOK_CREATOR = 'AutoBOM sample pack'
export const SAMPLE_STAMP = new Date('2026-01-01T00:00:00.000Z')

export const newSampleWorkbook = (): ExcelJS.Workbook => {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = SAMPLE_WORKBOOK_CREATOR
  workbook.lastModifiedBy = SAMPLE_WORKBOOK_CREATOR
  // 元数据里的时间写死，不随生成的时刻变
  workbook.created = SAMPLE_STAMP
  workbook.modified = SAMPLE_STAMP
  return workbook
}

export const writeTable = (workbook: ExcelJS.Workbook, options: { sheetName: string; headers: string[]; rows: SheetRow[]; caption?: string }): ExcelJS.Worksheet => {
  const sheet = workbook.addWorksheet(options.sheetName)
  let headerRowNo = 1
  if (options.caption) {
    sheet.getCell(1, 1).value = options.caption
    sheet.getCell(1, 1).font = { bold: true, size: 12 }
    sheet.mergeCells(1, 1, 1, options.headers.length)
    headerRowNo = 2
  }
  const header = sheet.getRow(headerRowNo)
  header.values = [...options.headers]
  header.font = { bold: true }
  options.rows.forEach((cells, index) => {
    sheet.getRow(headerRowNo + 1 + index).values = options.headers.map((headerName) => {
      const value = cells[headerName]
      // 空串不写：留成空格子，读出来与没填一样
      return value === '' || value === undefined ? null : value
    })
  })
  options.headers.forEach((_headerName, column) => {
    sheet.getColumn(column + 1).width = 20
  })
  return sheet
}
