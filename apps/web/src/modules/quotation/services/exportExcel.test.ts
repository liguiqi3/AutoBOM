import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { createQuotationWorkbook, type ExportItem } from './exportExcel'

const items: ExportItem[] = [
  { lineNo: 1, refdes: 'R101-R104', description: '贴片电阻 10kΩ 1% 0603', customerPartNumber: 'CUST-1', materialCode: 'MAT-1', manufacturerPN: 'RC0603FR-0710KL', manufacturer: 'Yageo', qty: 4, pricingStatus: 'priced', priceListCode: 'SUP-A', priceListName: '立贻电子', sourceCurrency: 'CNY', sourceUnitPrice: 0.012, tierQty: 1, unitCost: 0.012, unitPrice: 0.0138, costExtended: 0.05, extendedPrice: 0.06, flags: ['below_moq'], alternatives: [{ priceListCode: 'SUP-B', priceListName: '鸿信', kind: 'supplier', sourceCurrency: 'HKD', sourceUnitPrice: 0.013, unitPriceQuoted: 0.0117, tierQty: 1 }], substitutes: [{ materialId: 'm2', materialCode: 'MAT-2', manufacturerPN: 'ALT', unitCost: 0.01, saving: 0.008, savingPct: 16.7 }] },
  { lineNo: 2, refdes: 'U90', description: '库里没有的料', qty: 1, pricingStatus: 'unmatched' },
]

const base = {
  quoteNo: 'QT-2026-00042',
  customerName: '华润空调器有限公司',
  project: 'W_C 系列挂机 主控板 V3',
  bomLabel: 'HR-AC-MB-V3',
  status: 'issued',
  currency: 'CNY',
  markupPct: 12,
  taxRatePct: 13,
  rateDate: '2026-11-30',
  validUntil: '2026-12-30',
  incoterm: 'DDP',
  paymentTerms: '月结 60 天',
  exchangeRates: { USD: { rate: 7.12, effectiveOn: '2026-11-29' } },
  items,
  summary: { materialCost: 0.05, subtotal: 0.06, taxAmount: 0.01, total: 0.07, marginPct: 16.67, costByCategory: [{ category: '贴片电阻', cost: 0.05, pct: 100 }], costBySupplier: [{ priceListCode: 'SUP-A', priceListName: '立贻电子', cost: 0.05, pct: 100 }], costByCurrency: [{ currency: 'CNY', cost: 0.05 }], potentialSavings: 0.008, noPriceCount: 0, unmatchedCount: 1 },
}

const rowsOf = (sheet: ExcelJS.Worksheet): ExcelJS.Row[] => sheet.getRows(1, sheet.rowCount) ?? []
const linesOf = (sheet: ExcelJS.Worksheet) =>
  rowsOf(sheet).map((row) => (row.values as unknown[]).filter((cell) => cell !== undefined && cell !== null).join(' | '))

const sheetRows = async (buffer: Buffer, name: string): Promise<ExcelJS.Row[]> => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const sheet = workbook.getWorksheet(name)
  return sheet ? rowsOf(sheet) : []
}

describe('报价单的 Excel', () => {
  it('内部版：报价单页、汇率、成本汇总、降本建议、其它来源都在；表头带客户与条款，合计在行金额下面', async () => {
    const { buffer, filename } = await createQuotationWorkbook({ ...base, audience: 'internal' })
    expect(filename).toBe('QT-2026-00042-报价单（内部）.xlsx')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单（内部）', '汇率', '成本汇总', '降本建议', '其它来源'])

    const flat = linesOf(workbook.getWorksheet('报价单（内部）') as ExcelJS.Worksheet)
    expect(flat[0]).toBe('报价单号 | QT-2026-00042')
    expect(flat[1]).toBe('客户 | 华润空调器有限公司')
    expect(flat.slice(0, 12).map((line) => line.split(' | ')[0])).toEqual([
      '报价单号', '客户', '项目 / 机型', '来源 BOM', '状态', '报价币种', '汇率日期', '有效期至', '贸易术语', '付款条件', '税率（%）', '加价率（%）',
    ])
    expect(flat[11]).toBe('加价率（%） | 12')
    // 表头信息 12 行、一个空行，然后是表头（第 14 行）与两行明细
    const headerIndex = flat.findIndex((line) => line.startsWith('序号 | 位号'))
    expect(headerIndex).toBe(13)
    expect(flat[headerIndex + 1]).toContain('R101-R104')
    expect(flat[headerIndex + 1]).toContain('已定价')
    expect(flat[headerIndex + 1]).toContain('低于档位数量')
    expect(flat[headerIndex + 2]).toContain('未匹配')
    // 合计：材料成本、加工费合计、可制造性调整合计、小计、税额、含税合计、毛利率，依次写在各自那一列下面；最后一行提示有 1 行没有价格
    const tail = flat.slice(headerIndex + 3).filter((line) => line.length > 0)
    expect(tail.map((line) => line.split(' | ')[0])).toEqual(['材料成本', '加工费合计', '可制造性调整合计', '小计（税前）', '税额', '含税合计', '毛利率（%）', '有 1 行没有价格，这份报价单不完整。'])

    const rates = await sheetRows(buffer, '汇率')
    expect(rates[1]?.values).toEqual(expect.arrayContaining(['USD', 7.12, '2026-11-29']))
    const savings = await sheetRows(buffer, '降本建议')
    expect(String(savings[1]?.getCell(3).value)).toBe('MAT-1')
    expect(String(savings[1]?.getCell(4).value)).toBe('MAT-2')
    const others = await sheetRows(buffer, '其它来源')
    expect(String(others[1]?.getCell(3).value)).toBe('鸿信')
    expect(String(others[1]?.getCell(4).value)).toBe('供应商价')
  })

  it('客户版：只有卖价，没有成本、毛利、降本建议与其它来源', async () => {
    const { buffer, filename } = await createQuotationWorkbook({ ...base, audience: 'customer' })
    expect(filename).toBe('QT-2026-00042-客户版.xlsx')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['报价单', '汇率'])
    const flat = linesOf(workbook.getWorksheet('报价单') as ExcelJS.Worksheet)
    expect(flat.some((row) => row.includes('单位成本'))).toBe(false)
    expect(flat.some((row) => row.includes('毛利率'))).toBe(false)
    expect(flat.some((row) => row.includes('加价率'))).toBe(false)
    expect(flat.some((row) => row.includes('含税合计'))).toBe(true)
  })

  // 多级 BOM（清单第 164 节）
  it('多级 BOM：客户版只列第一层；内部版列出各层，子 BOM 里的行用层级序号，引用子 BOM 的那一行写着是哪一份', async () => {
    const priced = { pricingStatus: 'priced', priceListCode: 'SUP-A', priceListName: '立贻电子', sourceCurrency: 'CNY', tierQty: 1, flags: [], substitutes: [] } as const
    const nested: ExportItem[] = [
      { ...(items[0] as ExportItem), lineNo: 1, level: 1, parentLine: null, subBom: null },
      // 子装配：序号 4，引用一份子 BOM，成本从它展开出来的两行（4.1、4.2）滚上来
      { lineNo: 4, level: 1, parentLine: null, subBom: 'bom-sub-1', refdes: 'U1', description: '电源板组件', qty: 2, ...priced, sourceUnitPrice: 120, unitCost: 120, unitPrice: 138, costExtended: 240, extendedPrice: 276 },
      { lineNo: 5, level: 2, parentLine: 4, subBom: null, refdes: 'R1', description: '贴片电阻 10kΩ 1% 0603', qty: 10, ...priced, sourceUnitPrice: 10, unitCost: 10, unitPrice: 11.5, costExtended: 200, extendedPrice: 230 },
      { lineNo: 6, level: 2, parentLine: 4, subBom: null, refdes: 'R2', description: '贴片电阻 4.7kΩ 5% 0603', qty: 5, ...priced, sourceUnitPrice: 4, unitCost: 4, unitPrice: 4.6, costExtended: 40, extendedPrice: 46 },
    ]
    const input = { ...base, items: nested, bomLabels: { 'bom-sub-1': 'POWER-R2' }, summary: { ...base.summary, materialCost: 240.05, subtotal: 276.06, unmatchedCount: 0 } }
    const lines = async (audience: 'customer' | 'internal') => {
      const { buffer } = await createQuotationWorkbook({ ...input, audience })
      const rows = await sheetRows(buffer, audience === 'internal' ? '报价单（内部）' : '报价单')
      const headerAt = rows.findIndex((row) => row.getCell(1).value === '序号')
      expect(headerAt).toBeGreaterThan(0)
      const found: unknown[][] = []
      for (const row of rows.slice(headerAt + 1)) {
        const first = row.getCell(1).value
        // 明细的第一格是序号（数字，或 4.1 这样的层级序号）；合计的几行第一格空着
        if (typeof first !== 'number' && !/^\d+\.\d+$/.test(String(first))) break
        found.push(Array.from({ length: 20 }, (_unused, column) => row.getCell(column + 1).value))
      }
      return found
    }
    // 客户版（没有成本一列，多一列加工费单价）：子装配是单独的一行，它展开出来的行不给客户看，也不写它引用了哪一份
    const customer = await lines('customer')
    expect(customer.map((cells) => [cells[0], cells[1], cells[7], cells[12], cells[14], cells[15]])).toEqual([
      [1, 'R101-R104', 4, 0.0138, 0.06, '低于档位数量'],
      [4, 'U1', 2, 138, 276, ''],
    ])
    // 内部版：各层都列出来，子 BOM 里的行是 4.1、4.2；第 4 行的备注里写着子 BOM 的名字
    // （加工费与可制造性调整的四个格子在这几行上是空——这些测试数据没有带加工费字段）
    const internal = await lines('internal')
    expect(internal.map((cells) => [cells[0], cells[1], cells[7], cells[12], cells[13], cells[18]])).toEqual([
      [1, 'R101-R104', 4, 0.012, 0.0138, 0.06],
      [4, 'U1', 2, 120, 138, 276],
      ['4.1', 'R1', 10, 10, 11.5, 230],
      ['4.2', 'R2', 5, 4, 4.6, 46],
    ])
    expect(internal.map((cells) => cells[19])).toEqual(['低于档位数量', '子 BOM：POWER-R2', '', ''])
  })

  it('升级前生成的报价单（明细上没有记层次）：客户版照常列出每一行，序号是自己的序号，不出现「子 BOM」的字样', async () => {
    const { buffer } = await createQuotationWorkbook({ ...base, audience: 'customer' })
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.getWorksheet('报价单') as ExcelJS.Worksheet
    const rows = rowsOf(sheet)
    const headerAt = rows.findIndex((row) => row.getCell(1).value === '序号')
    expect(headerAt).toBeGreaterThan(0)
    expect(rows.slice(headerAt + 1, headerAt + 3).map((row) => [row.getCell(1).value, row.getCell(2).value])).toEqual([
      [1, 'R101-R104'],
      [2, 'U90'],
    ])
    expect(linesOf(sheet).some((line) => line.includes('子 BOM'))).toBe(false)
  })
})
