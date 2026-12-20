import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { createQuotationWorkbook, type ExportItem } from './exportExcel'

// 报价单的 Excel 按导出语言生成：表名、表头、状态与合计的叫法跟着语言走；客户、项目、备注这些数据不动
const HAN = /[\u4e00-\u9fff]/
const items: ExportItem[] = [
  {
    lineNo: 1,
    refdes: 'R101-R104',
    description: 'Chip resistor 10kOhm 1% 0603',
    customerPartNumber: 'CUST-1',
    materialCode: 'MAT-1',
    manufacturerPN: 'RC0603FR-0710KL',
    manufacturer: 'Yageo',
    qty: 4,
    pricingStatus: 'priced',
    priceListCode: 'SUP-A',
    priceListName: 'ACME Supply',
    sourceCurrency: 'CNY',
    sourceUnitPrice: 0.012,
    unitCost: 0.012,
    unitPrice: 0.0138,
    extendedPrice: 0.06,
    flags: ['below_moq'],
    substitutes: [{ materialId: 'm2', materialCode: 'MAT-2', manufacturerPN: 'ALT', unitCost: 0.01, saving: 0.008, savingPct: 16.7 }],
    alternatives: [{ priceListCode: 'SUP-B', priceListName: 'North Parts', kind: 'supplier', sourceCurrency: 'HKD', sourceUnitPrice: 0.013, unitPriceQuoted: 0.0117, tierQty: 1 }],
  },
  { lineNo: 2, refdes: 'U90', description: 'MCU not in library', qty: 1, pricingStatus: 'unmatched' },
]
const base = {
  quoteNo: 'QT-2026-00042',
  customerName: 'ACME Electronics GmbH',
  project: 'Controller board V3',
  bomLabel: 'ACME-CTRL-V3',
  status: 'issued',
  currency: 'CNY',
  markupPct: 12,
  taxRatePct: 13,
  rateDate: '2026-11-30',
  validUntil: '2026-12-30',
  incoterm: 'DDP',
  paymentTerms: 'Net 60',
  notes: 'Thank you for your inquiry',
  exchangeRates: { USD: { rate: 7.12, effectiveOn: '2026-11-29' } },
  items,
  summary: {
    materialCost: 0.05,
    subtotal: 0.06,
    taxAmount: 0.01,
    total: 0.07,
    marginPct: 16.67,
    costByCategory: [{ category: 'Resistors', cost: 0.05, pct: 100 }],
    costBySupplier: [{ priceListCode: 'SUP-A', priceListName: 'ACME Supply', cost: 0.05, pct: 100 }],
    costByCurrency: [{ currency: 'CNY', cost: 0.05 }],
    potentialSavings: 0.008,
    noPriceCount: 0,
    unmatchedCount: 1,
  },
}
const load = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}
const linesOf = (sheet: ExcelJS.Worksheet) => (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => (row.values as unknown[]).filter((cell) => cell !== undefined && cell !== null).join(' | '))

describe('报价单 Excel 的导出语言', () => {
  it('英文内部版：五页的表名、表头信息、明细表头、状态、合计与各页表头都是英文', async () => {
    const { buffer, filename } = await createQuotationWorkbook({ ...base, audience: 'internal', locale: 'en' })
    expect(filename).toBe('QT-2026-00042-Quotation (internal).xlsx')
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Quotation (internal)', 'Exchange rates', 'Cost summary', 'Saving suggestions', 'Other sources'])
    const flat = linesOf(workbook.getWorksheet('Quotation (internal)') as ExcelJS.Worksheet)
    expect(flat.slice(0, 12).map((line) => line.split(' | ')[0])).toEqual([
      'Quotation no.', 'Customer', 'Project / model', 'Source BOM', 'Status', 'Quote currency', 'Rate date', 'Valid until', 'Incoterm', 'Payment terms', 'Tax rate (%)', 'Markup (%)',
    ])
    expect(flat[0]).toBe('Quotation no. | QT-2026-00042')
    expect(flat[1]).toBe('Customer | ACME Electronics GmbH')
    expect(flat[4]).toBe('Status | Issued')
    const headerIndex = flat.findIndex((line) => line.startsWith('Line | Refdes'))
    expect(headerIndex).toBe(14)
    expect(flat[headerIndex]).toBe(
      'Line | Refdes | Description | Customer PN | Material code | Manufacturer PN | Manufacturer | Qty | Pricing | Price source | Source currency | Unit price (source) | Unit cost | Unit price | Fee (unit) | Fee (extended) | DFM adj. (unit) | DFM adj. (extended) | Line amount | Comment',
    )
    expect(flat[headerIndex + 1]).toContain('ACME Supply (SUP-A)')
    expect(flat[headerIndex + 1]).toContain('Below tier quantity')
    expect(flat[headerIndex + 2]).toContain('Unmatched')
    const tail = flat.slice(headerIndex + 3).filter((line) => line.length > 0)
    // 这份报价单只有 1 行没有价格：英文用单数（2026-12-11 之前是「1 lines have no price」）
    expect(tail.map((line) => line.split(' | ')[0])).toEqual(['Material cost', 'Processing fees', 'DFM adjustments', 'Subtotal (before tax)', 'Tax', 'Total (incl. tax)', 'Gross margin (%)', '1 line has no price; this quotation is incomplete.'])
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          const value = cell.value
          if (typeof value === 'string') expect(HAN.test(value), `${sheet.name}: ${value}`).toBe(false)
        })
      })
    }
    const rates = linesOf(workbook.getWorksheet('Exchange rates') as ExcelJS.Worksheet)
    expect(rates[0]).toBe('Currency | Rate (CNY per 1 unit of foreign currency) | Effective on')
    const others = workbook.getWorksheet('Other sources') as ExcelJS.Worksheet
    expect(String(others.getRow(2).getCell(4).value)).toBe('Supplier price')
  })

  it('英文客户版：文件名与表名换成英文，仍然只有卖价', async () => {
    const { buffer, filename } = await createQuotationWorkbook({ ...base, audience: 'customer', locale: 'en' })
    expect(filename).toBe('QT-2026-00042-Customer version.xlsx')
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Quotation', 'Exchange rates'])
    const flat = linesOf(workbook.getWorksheet('Quotation') as ExcelJS.Worksheet)
    expect(flat.some((row) => row.includes('Unit cost'))).toBe(false)
    expect(flat.some((row) => row.includes('Total (incl. tax)'))).toBe(true)
  })

  it('不传语言时是中文：文件名、表名与表头与原来相同', async () => {
    const { buffer, filename } = await createQuotationWorkbook({ ...base, audience: 'customer' })
    expect(filename).toBe('QT-2026-00042-客户版.xlsx')
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单', '汇率'])
    const flat = linesOf(workbook.getWorksheet('报价单') as ExcelJS.Worksheet)
    expect(flat.slice(0, 2).map((line) => line.split(' | ')[0])).toEqual(['报价单号', '客户'])
    expect(flat[4]).toBe('状态 | 已发布')
    expect(flat.find((line) => line.startsWith('序号 | 位号'))).toContain('计价结果')
    expect(flat[flat.length - 1]).toBe('有 1 行没有价格，这份报价单不完整。')
  })
})
