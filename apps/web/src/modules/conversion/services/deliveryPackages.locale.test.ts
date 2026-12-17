import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { buildDeliveryWorkbook } from './deliveryPackages'

// 交付包的三页按导出语言取词：不传语言时是中文；行状态、人工结论、未匹配原因写叫法（与工作台同一个说法），不写代码
const HAN = /[\u4e00-\u9fff]/
const base = {
  deliveryNo: 'DLV-20261208-ABCDEF',
  bomLabel: 'ctrl.xlsx',
  customerName: 'ACME',
  ruleVersionCode: 'R-1',
  templateName: null,
  rows: [
    { id: 'r1', row_no: 1, refdes: 'R1', customer_part_number: 'C-1', manufacturer_p_n: 'RC0603', description: '10K 0603', package_raw: '0603', qty: 2, current_status: 'confirmed', normalized_data: null },
    { id: 'r2', row_no: 2, refdes: 'U1', customer_part_number: '', manufacturer_p_n: '', description: 'MCU', package_raw: 'QFN', qty: 1, current_status: 'needs_review', normalized_data: { matchingDiagnostics: { unmatchedReason: 'no_candidate' } } },
  ],
  topCandidateByRow: new Map([['r1', { materialCode: 'C001', normalizedName: '贴片电阻', manufacturer: 'YAGEO', manufacturerPN: 'RC0603', score: 96, confidence: 'high' }]]),
  latestReviewByRow: new Map([['r1', { decisionType: 'confirm_candidate', materialCode: 'C001', normalizedName: '贴片电阻', manufacturer: 'YAGEO', manufacturerPN: 'RC0603', note: '首选料' }]]),
}
const load = async (locale?: 'zh' | 'en') => {
  const { buffer, stats } = await buildDeliveryWorkbook({ ...base, locale })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return { workbook, stats }
}
const cells = (sheet: ExcelJS.Worksheet, rowNumber: number) => (sheet.getRow(rowNumber).values as unknown[]).slice(1)

describe('交付包的导出语言', () => {
  it('不传语言时是中文：表名与表头与原来相同，行状态、人工结论、未匹配原因写中文叫法', async () => {
    const { workbook, stats } = await load()
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['交付结果', '匹配质量报告', '未匹配与待补库清单'])
    const result = workbook.getWorksheet('交付结果') as ExcelJS.Worksheet
    expect(cells(result, 1)).toEqual(['行号', '位号', '客户料号', '原厂料号', '描述', '封装', '数量', '行状态', '交付物料编码', '交付物料名称', '交付品牌', '交付原厂 PN', '匹配分值', '人工结论', '复核备注'])
    expect(cells(result, 2)).toEqual([1, 'R1', 'C-1', 'RC0603', '10K 0603', '0603', 2, '已确认', 'C001', '贴片电阻', 'YAGEO', 'RC0603', 96, '确认候选', '首选料'])
    expect(cells(result, 3).slice(0, 8)).toEqual([2, 'U1', '', '', 'MCU', 'QFN', 1, '待确认'])
    expect(cells(workbook.getWorksheet('未匹配与待补库清单') as ExcelJS.Worksheet, 2)[7]).toBe('无候选')
    expect(cells(workbook.getWorksheet('匹配质量报告') as ExcelJS.Worksheet, 6)[0]).toBe('导出模板')
    expect(cells(workbook.getWorksheet('匹配质量报告') as ExcelJS.Worksheet, 6)[1]).toBe('默认 30 列')
    expect(stats).toMatchObject({ totalRows: 2, matchedRows: 1, unmatchedRows: 1, reviewedRows: 1, matchRatePct: 50 })
  })

  it('英文：三页的表名、表头、指标与状态叫法都是英文，物料名称这些数据不动', async () => {
    const { workbook } = await load('en')
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Delivery result', 'Matching quality report', 'Unmatched and to be added'])
    const result = workbook.getWorksheet('Delivery result') as ExcelJS.Worksheet
    expect(cells(result, 1)).toEqual(['Row No.', 'Refdes', 'Customer PN', 'Manufacturer PN', 'Description', 'Package', 'Qty', 'Row status', 'Delivered material code', 'Delivered material name', 'Delivered brand', 'Delivered manufacturer PN', 'Match score', 'Review decision', 'Review note'])
    expect(cells(result, 2).slice(7)).toEqual(['Confirmed', 'C001', '贴片电阻', 'YAGEO', 'RC0603', 96, 'Confirm candidate', '首选料'])
    expect(cells(result, 3)[7]).toBe('Needs review')
    const report = workbook.getWorksheet('Matching quality report') as ExcelJS.Worksheet
    expect(cells(report, 1)).toEqual(['Metric', 'Value / note'])
    expect(cells(report, 2).slice(0, 1)).toEqual(['Delivery No.'])
    expect(cells(report, 6)).toEqual(['Export template', 'Default 30 columns'])
    expect(cells(report, 12)[0]).toBe('Overall match rate (%)')
    const unmatched = workbook.getWorksheet('Unmatched and to be added') as ExcelJS.Worksheet
    expect(cells(unmatched, 1)[7]).toBe('Unmatched reason')
    expect(cells(unmatched, 2)[7]).toBe('No candidate')
    // 生成的文字里没有落回中文的（物料名称、备注是数据，不在其中）
    const second = cells(result, 2)
    const generated: string[] = [
      cells(result, 1).join(' '),
      [second[7], second[12], second[13]].join(' '),
      String(cells(result, 3)[7] ?? ''),
      cells(report, 1).join(' '),
      report.getRows(2, report.rowCount)?.map((row) => String(row.getCell(1).value)).join(' ') ?? '',
    ]
    for (const text of generated) expect(HAN.test(text), text).toBe(false)
  })
})
