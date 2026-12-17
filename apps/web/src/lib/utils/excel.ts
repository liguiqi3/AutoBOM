// Excel 表格的两个通用写法（平台层，不带业务）：表头的样式、从某一行起写一张表。
// 报价单的导出（quotation）与 BOM 换版对比的导出（bom）都用它；模块之间不能互相引用，所以放在这里
import ExcelJS from 'exceljs'

export const styleExcelHeader = (row: ExcelJS.Row) => {
  row.height = 22
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B87' } }
  row.alignment = { vertical: 'middle', horizontal: 'center' }
}

// 从 startRow 起写一张表：表头 + 数据行；数字格用 numberFormat（不传时是千分位带两位小数）。返回最后一行的行号
export const writeExcelTable = (
  sheet: ExcelJS.Worksheet,
  startRow: number,
  headers: string[],
  rows: unknown[][],
  widths: number[] = [],
  numberFormat = '#,##0.00',
) => {
  const header = sheet.getRow(startRow)
  headers.forEach((title, index) => {
    header.getCell(index + 1).value = title
    if (widths[index]) sheet.getColumn(index + 1).width = widths[index]
  })
  styleExcelHeader(header)
  rows.forEach((values, rowIndex) => {
    const row = sheet.getRow(startRow + 1 + rowIndex)
    values.forEach((value, columnIndex) => {
      const cell = row.getCell(columnIndex + 1)
      cell.value = value as ExcelJS.CellValue
      if (typeof value === 'number') cell.numFmt = numberFormat
    })
  })
  return startRow + rows.length
}
