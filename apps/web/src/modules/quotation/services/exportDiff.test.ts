import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { translate } from '@/i18n/dictionaries'
import { createQuotationDiffWorkbook } from './exportDiff'
import { diffQuotationRevisions, type RevisionItem, type RevisionSnapshot } from './versionDiff'

// 计价差异的 Excel（清单第 163 节）：差异汇总与逐行差异两页，表名、表头与写进去的叫法按导出语言走，数字还是数字

const HAN = /[\u4e00-\u9fff]/
const zh = (key: string, params?: Record<string, string | number>) => {
  const text = translate('zh', key)
  return Object.entries(params ?? {}).reduce((result, [name, value]) => result.replace(`{${name}}`, String(value)), text)
}

const item = (overrides: Partial<RevisionItem> & Pick<RevisionItem, 'bomRow' | 'lineNo'>): RevisionItem => ({
  refdes: `R${overrides.lineNo}`,
  description: 'Chip resistor 10kOhm 1% 0603',
  customerPartNumber: 'CUST-1',
  material: 'material-1',
  materialCode: 'MAT-1',
  manufacturerPN: 'RC0603FR-0710KL',
  manufacturer: 'Yageo',
  category: 'Resistors',
  qty: 10,
  level: 1,
  parentLine: null,
  subBom: null,
  pricingStatus: 'priced',
  priceListCode: 'SUP-A',
  priceListName: 'ACME Supply',
  sourceCurrency: 'CNY',
  sourceUnitPrice: 10,
  tierQty: 1,
  unitCost: 10,
  unitPrice: 11.5,
  costExtended: 100,
  extendedPrice: 115,
  flags: [],
  ...overrides,
})
const snapshot = (head: Partial<Omit<RevisionSnapshot, 'items' | 'totals'>> & { revisionNo: number }, items: RevisionItem[]): RevisionSnapshot => ({
  origin: 'reprice',
  pricedAt: '2026-12-13T01:00:00.000Z',
  rateDate: '2026-12-13',
  currency: 'CNY',
  markupPct: 15,
  taxRatePct: 13,
  ...head,
  items,
  totals: {
    materialCost: items.reduce((sum, entry) => sum + (entry.costExtended ?? 0), 0),
    subtotal: items.reduce((sum, entry) => sum + (entry.extendedPrice ?? 0), 0),
    taxAmount: 44.86,
    total: 390.12,
    itemCount: items.length,
    noPriceCount: 0,
    unmatchedCount: 0,
  },
})

const base = { quoteNo: 'QT-2026-00042', customerName: 'ACME Electronics', project: 'Controller board V3', bomLabel: 'ACME-CTRL-V3' }

const load = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}
const linesOf = (sheet: ExcelJS.Worksheet) => (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => (row.values as unknown[]).filter((cell) => cell !== undefined && cell !== null).join(' | '))
const lineRow = (sheet: ExcelJS.Worksheet, lineNo: number) => (sheet.getRows(2, sheet.rowCount - 1) ?? []).find((row) => row.getCell(1).value === lineNo) as ExcelJS.Row

// 一份对得上真实情况的两版：第一行换了价格表（来源、计价结果、单价都变了），第二行从缺价变成有价，第三行数量变了，第四行移除，新增了第五行
const diffOf = (afterCurrency = 'CNY') =>
  diffQuotationRevisions(
    snapshot({ revisionNo: 1 }, [
      item({ bomRow: 'row-1', lineNo: 1 }),
      item({ bomRow: 'row-2', lineNo: 2, pricingStatus: 'no_price', priceListCode: '', priceListName: '', sourceUnitPrice: null, tierQty: null, unitCost: null, unitPrice: null, costExtended: null, extendedPrice: null }),
      item({ bomRow: 'row-3', lineNo: 3 }),
      item({ bomRow: 'row-4', lineNo: 4 }),
    ]),
    snapshot({ revisionNo: 2, currency: afterCurrency }, [
      item({ bomRow: 'row-1', lineNo: 1, pricingStatus: 'customer_priced', priceListCode: 'CUS', priceListName: 'Agreed', sourceUnitPrice: 9.6, unitCost: 9.6, unitPrice: 9.6, costExtended: 96, extendedPrice: 96 }),
      item({ bomRow: 'row-2', lineNo: 2, sourceUnitPrice: 7, unitCost: 7, unitPrice: 8.05, costExtended: 35, extendedPrice: 40.25 }),
      item({ bomRow: 'row-3', lineNo: 3, qty: 20, costExtended: 200, extendedPrice: 230 }),
      item({ bomRow: 'row-5', lineNo: 5 }),
    ]),
  )

describe('计价差异的 Excel', () => {
  it('中文：差异汇总写合计的差、核对结果、各种变化的行数与计价结果的流转；逐行差异两版各一列，最后一列是差额与变化', async () => {
    const { buffer, filename } = await createQuotationDiffWorkbook({ ...base, diff: diffOf() })
    expect(filename).toBe('QT-2026-00042-计价差异-1-2.xlsx')
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['差异汇总', '逐行差异'])

    const summary = workbook.getWorksheet('差异汇总') as ExcelJS.Worksheet
    const flat = linesOf(summary)
    expect(flat.slice(0, 4)).toEqual([
      `${zh('qt.col.quoteNo')} | QT-2026-00042`,
      `${zh('field.customer')} | ACME Electronics`,
      `${zh('qx.info.project')} | Controller board V3`,
      `${zh('qd.info.bom')} | ACME-CTRL-V3`,
    ])
    expect(flat[4]).toBe(`${zh('qd.diff.compare')} | ${zh('qd.rev.no', { n: 1 })} → ${zh('qd.rev.no', { n: 2 })}`)

    const totals = flat.findIndex((line) => line.startsWith(`${zh('qd.diff.item')} | `))
    expect(flat[totals]).toBe(`${zh('qd.diff.item')} | ${zh('qd.diff.ofRun', { label: zh('qd.total.amount'), n: 1 })} | ${zh('qd.diff.ofRun', { label: zh('qd.total.amount'), n: 2 })} | ${zh('qd.diff.delta')}`)
    expect(flat.slice(totals + 1, totals + 7)).toEqual([
      `${zh('qd.total.materialCost')} | 300 | 431 | 131`,
      `${zh('qd.total.feeTotal')} | 0 | 0 | 0`,
      `${zh('qd.total.dfmTotal')} | 0 | 0 | 0`,
      `${zh('qd.total.subtotal')} | 345 | 481.25 | 136.25`,
      `${zh('qd.total.tax')} | 44.86 | 44.86 | 0`,
      `${zh('qd.total.total')} | 390.12 | 390.12 | 0`,
    ])
    // 合计是逐行加出来的：小计的差（136.25）与逐行之和一致
    expect(flat[totals + 7]).toBe(zh('qd.diff.balancedYes'))

    const counts = flat.findIndex((line) => line === `${zh('qd.diff.item')} | ${zh('qd.diff.rows')}`)
    expect(flat.slice(counts + 1, counts + 14)).toEqual([
      `${zh('qd.diff.kind.changed')} | 3`,
      `${zh('qd.diff.kind.added')} | 1`,
      `${zh('qd.diff.kind.removed')} | 1`,
      `${zh('qd.diff.kind.unchanged')} | 0`,
      `${zh('qd.diff.change.price')} | 1`,
      `${zh('qd.diff.change.cost')} | 1`,
      `${zh('qd.diff.change.fee')} | 0`,
      `${zh('qd.diff.change.status')} | 2`,
      `${zh('qd.diff.priced')} | 1`,
      `${zh('qd.diff.unpriced')} | 0`,
      `${zh('qd.diff.change.qty')} | 1`,
      `${zh('qd.diff.change.material')} | 0`,
      `${zh('qd.diff.change.source')} | 1`,
    ])
    const moves = flat.findIndex((line) => line === `${zh('qd.diff.from')} | ${zh('qd.diff.to')} | ${zh('qd.diff.rows')}`)
    expect(flat.slice(moves + 1, moves + 3)).toEqual([
      `${zh('status.no_price')} | ${zh('status.priced')} | 1`,
      `${zh('status.priced')} | ${zh('status.customer_priced')} | 1`,
    ])

    const lines = workbook.getWorksheet('逐行差异') as ExcelJS.Worksheet
    expect(linesOf(lines)[0]).toBe(
      [
        zh('qd.col.line'),
        zh('field.refdes'),
        zh('field.description'),
        zh('qd.diff.ofRun', { label: zh('field.materialCode'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('field.materialCode'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('field.manufacturerPN'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('field.manufacturerPN'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('field.qty'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('field.qty'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.ps'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.ps'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.source'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.source'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.unitPrice'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.unitPrice'), n: 2 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.unitCost'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.unitCost'), n: 2 }),
        // 加工费（清单第 197 节）：两版各一列，最后是差
        zh('qd.diff.ofRun', { label: zh('qd.col.feeAmount'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.feeAmount'), n: 2 }),
        zh('qd.diff.delta'),
        zh('qd.diff.ofRun', { label: zh('qd.col.extPrice'), n: 1 }),
        zh('qd.diff.ofRun', { label: zh('qd.col.extPrice'), n: 2 }),
        zh('qd.diff.delta'),
        zh('qd.diff.change'),
      ].join(' | '),
    )
    expect(lines.rowCount).toBe(6)
    // 变化了的行：两版各一列，变化方面用「；」连着（这两行测试数据没有加工费，两列空着、差是 0）
    expect(linesOf(lines)[1]).toBe(
      `1 | R1 | Chip resistor 10kOhm 1% 0603 | MAT-1 | MAT-1 | RC0603FR-0710KL | RC0603FR-0710KL | 10 | 10 | ${zh('status.priced')} | ${zh('status.customer_priced')} | ${zh('qx.source', { name: 'ACME Supply', code: 'SUP-A' })} | ${zh('qx.source', { name: 'Agreed', code: 'CUS' })} | 11.5 | 9.6 | 10 | 9.6 |  |  | 0 | 115 | 96 | -19 | ${[zh('qd.diff.change.status'), zh('qd.diff.change.source'), zh('qd.diff.change.cost'), zh('qd.diff.change.price'), zh('qd.diff.change.amount')].join('；')}`,
    )
    // 差额是数字（分换成元），不是文字（加工费的两列与差额在第 19–21 列，行金额与差额顺延到第 22–24 列）
    expect(lineRow(lines, 1).getCell(23).value).toBe(-19)
    expect(lineRow(lines, 1).getCell(23).numFmt).toBe('#,##0.00')
    // 新增的行：原先那一侧是空格，最后一列写「新增」；移除的行反过来
    const added = lineRow(lines, 5)
    // 空着的一侧读回来是空值或空串（含旧版那一侧的加工费）
    for (const column of [4, 6, 8, 10, 12, 14, 16, 18, 19, 20, 21]) expect(added.getCell(column).value).toBeFalsy()
    expect(added.getCell(23).value).toBe(115)
    expect(added.getCell(24).value).toBe(zh('qd.diff.kind.added'))
    const removed = lineRow(lines, 4)
    expect(removed.getCell(4).value).toBe('MAT-1')
    for (const column of [5, 9, 11, 20, 22]) expect(removed.getCell(column).value).toBeFalsy()
    expect(removed.getCell(23).value).toBe(-115)
    expect(removed.getCell(24).value).toBe(zh('qd.diff.kind.removed'))
    // 数量是整数格式，单价与成本四位小数
    expect(lineRow(lines, 3).getCell(9).value).toBe(20)
    expect(lineRow(lines, 3).getCell(9).numFmt).toBe('#,##0')
    expect(lineRow(lines, 3).getCell(15).numFmt).toBe('#,##0.0000')
  })

  it('英文：文件名、表名、表头、状态与变化的叫法都是英文；变化方面用「; 」连着', async () => {
    const { buffer, filename } = await createQuotationDiffWorkbook({ ...base, diff: diffOf(), locale: 'en' })
    expect(filename).toBe('QT-2026-00042-Pricing differences-1-2.xlsx')
    const workbook = await load(buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Summary', 'Lines'])
    const summary = linesOf(workbook.getWorksheet('Summary') as ExcelJS.Worksheet)
    const totals = summary.findIndex((line) => line.startsWith('Item | '))
    expect(summary[totals]).toBe('Item | Amount (run 1) | Amount (run 2) | Difference')
    expect(summary[totals + 4]).toBe('Subtotal (before tax) | 345 | 481.25 | 136.25')
    expect(summary[totals + 7]).toBe(translate('en', 'qd.diff.balancedYes'))
    // 对不上时照实写：核对那一行换成「对不上」的那一句
    const consistent = diffOf()
    const off = await load((await createQuotationDiffWorkbook({ ...base, diff: { ...consistent, summary: { ...consistent.summary, balanced: false } }, locale: 'en' })).buffer)
    expect(linesOf(off.getWorksheet('Summary') as ExcelJS.Worksheet)[totals + 7]).toBe(translate('en', 'qd.diff.balancedNo'))
    const lines = linesOf(workbook.getWorksheet('Lines') as ExcelJS.Worksheet)
    expect(lines[0].startsWith('Line | Refdes | Description | Material code (run 1) | Material code (run 2) | ')).toBe(true)
    expect(lines[1].endsWith(' | -19 | Pricing status; Price source; Cost; Unit price; Line amount')).toBe(true)
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          const value = cell.value
          if (typeof value === 'string') expect(HAN.test(value), `${sheet.name}: ${value}`).toBe(false)
        })
      })
    }
  })

  // 多级 BOM（清单第 164 节）
  it('多级 BOM：逐行差异里子 BOM 的行用层级序号，旧的在先、新的在后；汇总多一行「子 BOM 换了」的行数', async () => {
    const child = (lineNo: number, bomRow: string) => item({ bomRow, lineNo, level: 2, parentLine: 2 })
    const assembly = (subBom: string) => item({ bomRow: 'row-asm', lineNo: 2, subBom })
    const diff = diffQuotationRevisions(
      snapshot({ revisionNo: 1 }, [item({ bomRow: 'row-1', lineNo: 1 }), assembly('bom-a'), child(3, 'row-a1'), child(4, 'row-a2')]),
      snapshot({ revisionNo: 2 }, [item({ bomRow: 'row-1', lineNo: 1 }), assembly('bom-b'), child(3, 'row-b1'), child(4, 'row-b2')]),
    )
    expect(diff.summary).toMatchObject({ changed: 1, added: 2, removed: 2, subBomChanged: 1 })
    const { buffer } = await createQuotationDiffWorkbook({ ...base, diff })
    const workbook = await load(buffer)
    const flat = linesOf(workbook.getWorksheet('差异汇总') as ExcelJS.Worksheet)
    const counts = flat.findIndex((line) => line === `${zh('qd.diff.item')} | ${zh('qd.diff.rows')}`)
    // 有引用换了子 BOM 的行时才多这一行，排在「来源变了」之后
    expect(flat[counts + 14]).toBe(`${zh('qd.diff.change.subBom')} | 1`)
    const lines = linesOf(workbook.getWorksheet('逐行差异') as ExcelJS.Worksheet)
    // 第 2 行是引用换了子 BOM 的子装配；子 BOM 的行按层级序号 2.1、2.2 排，同一个序号上旧的在先、新的在后
    expect(lines[2].startsWith('2 | R2 | ')).toBe(true)
    expect(lines[2].endsWith(` | ${zh('qd.diff.change.subBom')}`)).toBe(true)
    expect(lines.slice(3).map((line) => line.split(' | ')[0])).toEqual(['2.1', '2.1', '2.2', '2.2'])
    expect(lines[3]).toContain(zh('qd.diff.kind.removed'))
    expect(lines[4]).toContain(zh('qd.diff.kind.added'))
  })

  it('两版币种不同：合计与逐行的差额留空，汇总页上先说明币种不同，核对那一行写「没有做核对」', async () => {
    const { buffer } = await createQuotationDiffWorkbook({ ...base, diff: diffOf('USD') })
    const workbook = await load(buffer)
    const summary = workbook.getWorksheet('差异汇总') as ExcelJS.Worksheet
    const flat = linesOf(summary)
    const totals = flat.findIndex((line) => line.startsWith(`${zh('qd.diff.item')} | `))
    // 币种不同的说明排在合计那张表的上面两行
    expect(flat[totals - 2]).toBe(zh('qd.diff.currencyChanged', { before: 'CNY', after: 'USD' }))
    expect(flat[totals + 4].startsWith(`${zh('qd.total.subtotal')} | 345 | 481.25`)).toBe(true)
    expect(flat[totals + 7]).toBe(zh('qd.diff.balancedNa'))
    const lines = workbook.getWorksheet('逐行差异') as ExcelJS.Worksheet
    expect(lineRow(lines, 1).getCell(23).value).toBeFalsy()
    // 金额本身照写（行金额的两列顺延到第 22、23 列）
    expect(lineRow(lines, 1).getCell(21).value).toBe(115)
    expect(lineRow(lines, 1).getCell(22).value).toBe(96)
  })
})
