import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList } from '@autobom/core'

import { createQuotationWorkbook, type ExportItem, type QuotationExportInput } from './exportExcel'

// 导出里加工费与可制造性评审的呈现（清单第 197 节）：内部版明细多「加工费」「可制造性调整」各两列（单价与行金额）、
// 合计多两行、另有一张「可制造性评审」页；客户版明细列加工费单价、提示页只写检查项与提示文字（不写内部的成本数字）。
// 工作簿用 ExcelJS 读回来逐格核对

const items: ExportItem[] = [
  {
    lineNo: 1,
    refdes: 'U1',
    description: '主控',
    materialCode: 'MAT-MCU',
    manufacturerPN: 'MCU-1',
    manufacturer: 'ACME',
    qty: 10,
    pricingStatus: 'priced',
    priceListCode: 'SUP-A',
    priceListName: '供应商价',
    sourceCurrency: 'CNY',
    sourceUnitPrice: 1,
    unitCost: 1,
    unitPrice: 1.15,
    costExtended: 10,
    extendedPrice: 11.51,
    processingFeePerPiece: 1.8,
    processingFeeExtended: 18,
    dfmAdjustmentPerPiece: 0.55,
    dfmExtended: 5.5,
    feeStatus: 'resolved',
  },
  {
    lineNo: 2,
    refdes: 'R2',
    description: '解析不出的行',
    materialCode: 'MAT-R',
    manufacturerPN: 'R-1',
    qty: 5,
    pricingStatus: 'priced',
    priceListCode: 'SUP-A',
    sourceCurrency: 'CNY',
    unitCost: 1,
    unitPrice: 1.15,
    costExtended: 5,
    extendedPrice: 5.75,
    processingFeePerPiece: null,
    processingFeeExtended: null,
    dfmAdjustmentPerPiece: 0,
    dfmExtended: 0,
    feeStatus: 'no-rule',
  },
]

const base: QuotationExportInput = {
  quoteNo: 'QT-2026-00042',
  customerName: '示例客户（演示）',
  project: '演示项目',
  bomLabel: 'DEMO-BOM',
  status: 'draft',
  currency: 'CNY',
  markupPct: 15,
  taxRatePct: 13,
  rateDate: '2026-12-19',
  exchangeRates: {},
  items,
  summary: {
    materialCost: 15,
    processingFeeTotal: 18,
    dfmAdjustmentTotal: 5.5,
    subtotal: 31.26,
    taxAmount: 4.06,
    total: 35.32,
    marginPct: 30.32,
    noPriceCount: 0,
    unmatchedCount: 0,
    // 评审结果（services/fees.ts 的 DfmReviewRecord 的形状；标题与提示在规则库里按 id 对上）
    dfmReview: {
      feeListId: 'list-1',
      feeVersion: 'generated-1-uplift-0.30',
      feeNote: '基线 + 0.3',
      findings: [
        { checkId: 'bga', lineKeys: ['row-1'], risk: 'high', title: 'BGA', message: 'BGA 的焊点看不见，需要 X-ray 或切片抽检', adjustmentPerPieceCNY: 0.5, quantity: 10, adjustmentCNY: 5 },
        { checkId: 'mixed-technology', lineKeys: ['row-2'], risk: 'medium', title: '贴片插件混装', message: '插件要波峰焊或选择性焊，多一道工序', adjustmentPerPieceCNY: 0.05, quantity: 5, adjustmentCNY: 0.25 },
      ],
      byRisk: { low: 0, medium: 1, high: 1 },
      adjustmentTotalCNY: 5.25,
      perLine: { 'row-1': 0.5, 'row-2': 0.05 },
    },
  },
  audience: 'internal',
}

const load = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}
const headerAt = (sheet: ExcelJS.Worksheet) => (sheet.getRows(1, sheet.rowCount) ?? []).findIndex((row) => row.getCell(1).value === '序号')

describe('导出里加工费与可制造性评审', () => {
  it('内部版：明细多「加工费」「可制造性调整」各两列（单价与行金额）；合计多加工费与调整两行；有「可制造性评审」页', async () => {
    const { buffer } = await createQuotationWorkbook({ ...base })
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单（内部）', '汇率', '可制造性评审', '成本汇总', '降本建议', '其它来源'])

    const sheet = workbook.getWorksheet('报价单（内部）') as ExcelJS.Worksheet
    const headerRow = (sheet.getRows(1, sheet.rowCount) ?? [])[headerAt(sheet)]
    const headers = [13, 14, 15, 16, 17, 18, 19].map((column) => String(headerRow.getCell(column).value))
    expect(headers).toEqual(['单位成本', '单价', '加工费（单价）', '加工费（行金额）', '可制造性调整（单价）', '可制造性调整（行金额）', '行金额'])

    const row1 = (sheet.getRows(1, sheet.rowCount) ?? []).find((row) => row.getCell(1).value === 1)!
    // 第一行取到了加工费与调整；第二行（解析不出）加工费的格子是空的
    expect([15, 16, 17, 18].map((column) => row1.getCell(column).value)).toEqual([1.8, 18, 0.55, 5.5])

    // 评审页：命中的检查项（id、标题、风险、提示、每件调整额、行数、数量、调整合计），表下注明按哪一版评的
    const dfmSheet = workbook.getWorksheet('可制造性评审') as ExcelJS.Worksheet
    expect((dfmSheet.getRows(1, 2) ?? [])[1].getCell(1).value).toBe('bga')
    expect(String(dfmSheet.getRow(2).getCell(3).value)).toBe('高')
    expect(String(dfmSheet.getRow(3).getCell(3).value)).toBe('中')
    expect(dfmSheet.getRow(2).getCell(8).value).toBe(5)
    const versionNote = (dfmSheet.getRows(1, dfmSheet.rowCount) ?? []).map((row) => String(row.getCell(1).value)).find((value) => value.includes('generated-1-uplift-0.30'))
    expect(versionNote).toBeTruthy()
  })

  it('客户版：明细列出加工费单价；「可制造性提示」页只有检查项与提示文字，不写内部的成本数字', async () => {
    const { buffer } = await createQuotationWorkbook({ ...base, audience: 'customer' })
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单', '汇率', '可制造性提示'])

    const sheet = workbook.getWorksheet('报价单') as ExcelJS.Worksheet
    const headerRow = (sheet.getRows(1, sheet.rowCount) ?? [])[headerAt(sheet)]
    expect([13, 14, 15].map((column) => String(headerRow.getCell(column).value))).toEqual(['单价', '加工费（单价）', '行金额'])
    const row2 = (sheet.getRows(1, sheet.rowCount) ?? []).find((row) => row.getCell(1).value === 2)!
    // 解析不出的行：加工费的格子照实空着
    expect(row2.getCell(14).value).toBeFalsy()
    // 没有成本列、没有调整列
    const flat = (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => (row.values as unknown[]).filter((cell) => cell !== undefined && cell !== null).join(' | '))
    expect(flat.some((line) => line.includes('单位成本'))).toBe(false)
    expect(flat.some((line) => line.includes('可制造性调整'))).toBe(false)

    // 提示页：检查项与提示文字；没有每件调整额、调整合计这些内部的成本数字
    const hints = workbook.getWorksheet('可制造性提示') as ExcelJS.Worksheet
    expect(String(hints.getRow(2).getCell(1).value)).toBe('BGA')
    expect(String(hints.getRow(2).getCell(2).value)).toContain('X-ray')
    const hintRows = (hints.getRows(1, hints.rowCount) ?? []).map((row) => (row.values as unknown[]).filter((cell) => cell !== undefined && cell !== null).join(' | '))
    expect(hintRows.every((line) => !line.includes('0.5') && !line.includes('调整'))).toBe(true)
  })

  it('加上评审之前的报价单（summary 里没有 dfmReview）：没有评审页，加工费的格子空着，导出不出错', async () => {
    const legacy: QuotationExportInput = { ...base, summary: { ...base.summary, dfmReview: undefined } }
    // 类型上 dfmReview 不在输入里：置空要用删键的方式模拟旧数据
    const { buffer } = await createQuotationWorkbook({ ...legacy, summary: JSON.parse(JSON.stringify({ ...base.summary, dfmReview: null })) })
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单（内部）', '汇率', '成本汇总', '降本建议', '其它来源'])
    const sheet = workbook.getWorksheet('报价单（内部）') as ExcelJS.Worksheet
    const row1 = (sheet.getRows(1, sheet.rowCount) ?? []).find((row) => row.getCell(1).value === 1)!
    // 明细上的加工费字段还在（这次计价算过）：照常列出
    expect(row1.getCell(15).value).toBe(1.8)
  })

  it('评审的检查项标题与提示从规则库里来（feeListOf 解析出的 dfmChecks 的口径）', () => {
    const library = generateBaselineFeeList()
    const bga = library.dfmChecks.find((check) => check.id === 'bga')!
    expect(bga.risk).toBe('high')
    expect(bga.message).toContain('X-ray')
  })
})
