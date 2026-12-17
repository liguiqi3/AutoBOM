// 报价单的 Excel：报价单页（表头信息 + 明细 + 合计）、汇率快照；内部版另带成本汇总、降本建议与其它来源。
// 只拿到已经算好的数据拼表，不碰数据库（存文件在 batch.ts）。
// 表名、表头与写进去的叫法按导出语言取（词典 qd.* / qx.*，与报价单页同一个说法）；不传语言时是中文，与以前的导出逐字相同。
// 多级 BOM（清单第 164 节）：内部版把子 BOM 的行一并列出，序号写成层级序号（2.1），引用子 BOM 的那一行在备注里写着是哪一份；
// 客户版只列第一层（子装配是单独的一行）。单层 BOM 的导出与以前相同
import { hierarchicalNumbers } from '@autobom/core'
import ExcelJS from 'exceljs'

import type { Locale } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { translatorFor } from '@/i18n/language'

import { levelOf } from './versionDiff'

export type ExportItem = {
  lineNo: number
  // 第几层、父行的序号、这一行引用的子 BOM（编号，或带着编号的对象）；加上层级之前的明细没有这几项，都是第一层
  level?: number | null
  parentLine?: number | null
  subBom?: unknown
  refdes?: string | null
  description?: string | null
  customerPartNumber?: string | null
  materialCode?: string | null
  manufacturerPN?: string | null
  manufacturer?: string | null
  category?: string | null
  qty?: number | null
  pricingStatus?: string | null
  priceListCode?: string | null
  priceListName?: string | null
  sourceCurrency?: string | null
  sourceUnitPrice?: number | null
  tierQty?: number | null
  unitCost?: number | null
  unitPrice?: number | null
  costExtended?: number | null
  extendedPrice?: number | null
  flags?: unknown
  alternatives?: unknown
  substitutes?: unknown
}

export type QuotationExportInput = {
  quoteNo: string
  customerName: string
  project: string
  bomLabel: string
  status: string
  currency: string
  markupPct: number
  taxRatePct: number
  rateDate: string
  validUntil?: string | null
  incoterm?: string | null
  paymentTerms?: string | null
  notes?: string | null
  exchangeRates: Record<string, { rate?: number | null; effectiveOn?: string | null }>
  items: ExportItem[]
  summary: Record<string, unknown>
  // 这份报价单用到的子 BOM 的名字（按编号查），内部版在引用子 BOM 的那一行的备注里写着
  bomLabels?: Record<string, string>
  // 内部版带成本、毛利、降本建议与其它来源；给客户的版本只有卖价
  audience: 'internal' | 'customer'
  // 导出语言：不传时是中文
  locale?: Locale
}

// 报价单状态与计价结果的代码 → 词典键。「已拒绝」是客户拒绝报价，与复核里的「已驳回」不是一个意思，所以单独一个键
const QUOTE_STATUS_KEYS: Record<string, string> = {
  draft: 'status.draft',
  issued: 'status.issued',
  accepted: 'status.accepted',
  rejected: 'qx.status.rejected',
  voided: 'status.voided',
  priced: 'status.priced',
  customer_priced: 'status.customer_priced',
  no_price: 'status.no_price',
  unmatched: 'status.unmatched',
}
export const statusText = (status: string, locale: Locale): string => {
  const key = Object.hasOwn(QUOTE_STATUS_KEYS, status) ? QUOTE_STATUS_KEYS[status] : undefined
  return key ? translate(locale, key) : status
}
// 中文叫法，给仍然按中文取用的地方
export const QUOTE_STATUS_TEXT: Record<string, string> = Object.fromEntries(Object.keys(QUOTE_STATUS_KEYS).map((code) => [code, statusText(code, 'zh')]))

const listOf = (summary: Record<string, unknown>, key: string) => (Array.isArray(summary[key]) ? (summary[key] as Array<Record<string, unknown>>) : [])
const recordsOf = (value: unknown) => (Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [])
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))

const styleHeader = (row: ExcelJS.Row) => {
  row.height = 22
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B87' } }
  row.alignment = { vertical: 'middle', horizontal: 'center' }
}

// 从 startRow 起写一张表：表头 + 数据行；数字格用千分位。返回最后一行的行号（计价差异的表也用，见 exportDiff.ts）
export const writeTable = (sheet: ExcelJS.Worksheet, startRow: number, headers: string[], rows: unknown[][], widths: number[] = []) => {
  const header = sheet.getRow(startRow)
  headers.forEach((title, index) => {
    header.getCell(index + 1).value = title
    if (widths[index]) sheet.getColumn(index + 1).width = widths[index]
  })
  styleHeader(header)
  rows.forEach((values, rowIndex) => {
    const row = sheet.getRow(startRow + 1 + rowIndex)
    values.forEach((value, columnIndex) => {
      const cell = row.getCell(columnIndex + 1)
      cell.value = value as ExcelJS.CellValue
      if (typeof value === 'number') cell.numFmt = '#,##0.00'
    })
  })
  return startRow + rows.length
}

export const createQuotationWorkbook = async (input: QuotationExportInput): Promise<{ buffer: Buffer; filename: string }> => {
  const internal = input.audience === 'internal'
  const locale = input.locale ?? 'zh'
  const say = translatorFor(locale)
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()

  // ---- 报价单 ----
  const sheet = workbook.addWorksheet(say(internal ? 'qx.sheet.internal' : 'qx.sheet.quote'))
  const info: Array<[string, string | number]> = [
    [say('qt.col.quoteNo'), input.quoteNo],
    [say('field.customer'), input.customerName],
    [say('qx.info.project'), input.project],
    [say('qd.info.bom'), input.bomLabel],
    [say('field.status'), statusText(input.status, locale)],
    [say('qx.info.currency'), input.currency],
    [say('qd.info.rateDate'), input.rateDate],
    [say('qd.info.validUntil'), text(input.validUntil)],
    [say('qd.info.incoterm'), text(input.incoterm)],
    [say('qd.info.payment'), text(input.paymentTerms)],
    [say('qx.info.taxRate'), input.taxRatePct],
    ...(internal ? ([[say('qx.info.markupRate'), input.markupPct]] as Array<[string, string | number]>) : []),
    ...(input.notes ? ([[say('exp.col.comment'), input.notes]] as Array<[string, string | number]>) : []),
  ]
  info.forEach(([label, value], index) => {
    const row = sheet.getRow(index + 1)
    row.getCell(1).value = label
    row.getCell(1).font = { bold: true }
    row.getCell(2).value = value
  })
  sheet.views = [{ state: 'frozen', ySplit: info.length + 1 }]
  const tableStart = info.length + 2

  const headers = [
    say('qd.col.line'),
    say('field.refdes'),
    say('field.description'),
    say('qd.col.customerPN'),
    say('field.materialCode'),
    say('field.manufacturerPN'),
    say('exp.col.manufacturer'),
    say('field.qty'),
    say('qd.col.ps'),
    say('qd.col.source'),
    say('qx.col.sourceCurrency'),
    say('qd.col.sourcePrice'),
    ...(internal ? [say('qd.col.unitCost'), say('qd.col.unitPrice')] : [say('qd.col.unitPrice')]),
    say('qd.col.extPrice'),
    say('exp.col.comment'),
  ]
  // 客户版只列第一层：子装配是单独的一行，它展开出来的行不给客户看（没有记层次的行都是第一层，与差异和报价单页同一个取法）
  const visible = internal ? input.items : input.items.filter((item) => levelOf(item) === 1)
  // 序号：子 BOM 里的行写成层级序号（2.1）；第一层就是序号本身（数字，与单层 BOM 的导出相同）
  const numbers = hierarchicalNumbers(input.items.map((item) => ({ lineNo: item.lineNo, parentLine: item.parentLine ?? null })))
  const lineNumber = (item: ExportItem): number | string => {
    const value = numbers.get(item.lineNo) ?? String(item.lineNo)
    return value.includes('.') ? value : Number(value)
  }
  const subBomIdOf = (item: ExportItem): string => {
    const value = item.subBom
    if (!value) return ''
    return typeof value === 'object' ? String((value as { id?: unknown }).id ?? '') : String(value)
  }
  const subBomNoteOf = (item: ExportItem) => {
    const id = subBomIdOf(item)
    return id ? say('qd.col.subBomOf', { label: input.bomLabels?.[id] || id }) : ''
  }
  // 价格来源：「价格表名（价格表代码）」
  const sourceOf = (item: ExportItem) => (item.priceListCode ? say('qx.source', { name: item.priceListName || item.priceListCode, code: item.priceListCode }) : '')
  // 标记（低于档位数量这些）；中文与日文用全角分号连接。内部版里引用子 BOM 的那一行再写上是哪一份；
  // 没有引用的行那一条是空的，先去掉再连，不然带标记的行末尾多出一个分号
  const noteOf = (item: ExportItem) =>
    [
      ...recordsOf(item.flags)
        .map((flag) => (text(flag) === 'below_moq' ? say('qd.flag.below_moq') : text(flag)))
        .filter(Boolean),
      ...(internal ? [subBomNoteOf(item)] : []),
    ]
      .filter(Boolean)
      .join(locale === 'zh' || locale === 'ja' ? '；' : '; ')
  const rows = visible.map((item) => [
    lineNumber(item),
    text(item.refdes),
    text(item.description),
    text(item.customerPartNumber),
    text(item.materialCode),
    text(item.manufacturerPN),
    text(item.manufacturer),
    item.qty ?? '',
    statusText(text(item.pricingStatus), locale),
    sourceOf(item),
    text(item.sourceCurrency),
    item.sourceUnitPrice ?? '',
    ...(internal ? [item.unitCost ?? '', item.unitPrice ?? ''] : [item.unitPrice ?? '']),
    item.extendedPrice ?? '',
    noteOf(item),
  ])
  writeTable(
    sheet,
    tableStart,
    headers,
    rows,
    [6, 18, 40, 18, 16, 22, 16, 8, 10, 22, 10, 12, ...(internal ? [12, 12] : [12]), 14, 14],
  )

  const summary = input.summary
  const totals: Array<[string, unknown]> = [
    ...(internal ? ([[say('qd.total.materialCost'), summary.materialCost]] as Array<[string, unknown]>) : []),
    [say('qd.total.subtotal'), summary.subtotal],
    [say('qd.total.tax'), summary.taxAmount],
    [say('qd.total.total'), summary.total],
    ...(internal ? ([[say('qx.total.marginRate'), summary.marginPct]] as Array<[string, unknown]>) : []),
  ]
  // 合计写在「行金额」那一列的下面
  const amountColumn = internal ? 15 : 14
  totals.forEach(([label, value], index) => {
    const row = sheet.getRow(tableStart + rows.length + 1 + index)
    const labelCell = row.getCell(amountColumn - 1)
    labelCell.value = label as string
    labelCell.font = { bold: true }
    labelCell.alignment = { horizontal: 'right' }
    const cell = row.getCell(amountColumn)
    cell.value = (value ?? '') as ExcelJS.CellValue
    cell.numFmt = '#,##0.00'
    cell.font = { bold: true }
  })
  const unpriced = Number(summary.noPriceCount ?? 0) + Number(summary.unmatchedCount ?? 0)
  if (unpriced > 0) {
    const row = sheet.getRow(tableStart + rows.length + 2 + totals.length)
    row.getCell(1).value = say('qx.incomplete', { n: unpriced })
    row.getCell(1).font = { bold: true, color: { argb: 'FFB45309' } }
  }

  // ---- 汇率 ----
  const rates = workbook.addWorksheet(say('qx.sheet.rates'))
  writeTable(
    rates,
    1,
    [say('qd.rates.currency'), say('qx.rates.rate'), say('qd.rates.effectiveOn')],
    Object.entries(input.exchangeRates).map(([currency, entry]) => [currency, entry.rate ?? '', text(entry.effectiveOn)]),
    [10, 22, 14],
  )

  if (internal) {
    // ---- 成本汇总 ----
    const cost = workbook.addWorksheet(say('qx.sheet.cost'))
    let row = writeTable(
      cost,
      1,
      [say('qd.col.category'), say('qx.col.costQuoted'), say('qx.col.share')],
      listOf(summary, 'costByCategory').map((entry) => [text(entry.category), entry.cost, entry.pct]),
      [28, 20, 12],
    )
    row = writeTable(
      cost,
      row + 3,
      [say('qx.col.priceList'), say('qx.col.costQuoted'), say('qx.col.share')],
      listOf(summary, 'costBySupplier').map((entry) => [text(entry.priceListName) || text(entry.priceListCode), entry.cost, entry.pct]),
    )
    writeTable(cost, row + 3, [say('qx.col.sourceCurrency'), say('qd.summary.originalCost')], listOf(summary, 'costByCurrency').map((entry) => [text(entry.currency), entry.cost]))

    // ---- 降本建议 ----
    const suggestions: unknown[][] = []
    for (const item of input.items) {
      for (const substitute of recordsOf(item.substitutes)) {
        suggestions.push([lineNumber(item), text(item.refdes), text(item.materialCode), text(substitute.materialCode), text(substitute.manufacturerPN), substitute.unitCost ?? '', substitute.saving ?? '', substitute.savingPct ?? ''])
      }
    }
    const saving = workbook.addWorksheet(say('qd.gaps.savings'))
    writeTable(
      saving,
      1,
      [
        say('qd.col.line'),
        say('field.refdes'),
        say('qx.col.currentMaterial'),
        say('qd.gaps.savingCol.substitute'),
        say('qx.col.substitutePn'),
        say('qx.col.substituteUnitCost'),
        say('qx.col.saving'),
        say('qx.col.savingPct'),
      ],
      suggestions,
      [6, 18, 16, 16, 22, 16, 14, 12],
    )
    const potential = saving.getRow(suggestions.length + 3)
    potential.getCell(3).value = say('qx.total.saving')
    potential.getCell(3).font = { bold: true }
    potential.getCell(7).value = (summary.potentialSavings ?? '') as ExcelJS.CellValue
    potential.getCell(7).numFmt = '#,##0.00'
    potential.getCell(7).font = { bold: true }

    // ---- 其它来源 ----
    const alternatives: unknown[][] = []
    for (const item of input.items) {
      for (const alternative of recordsOf(item.alternatives)) {
        alternatives.push([
          lineNumber(item),
          text(item.materialCode),
          text(alternative.priceListName),
          alternative.kind === 'customer' ? say('status.customer_priced') : say('qx.kind.supplier'),
          text(alternative.sourceCurrency),
          alternative.sourceUnitPrice ?? '',
          alternative.unitPriceQuoted ?? '',
          alternative.tierQty ?? '',
        ])
      }
    }
    writeTable(
      workbook.addWorksheet(say('qx.sheet.other')),
      1,
      [
        say('qd.col.line'),
        say('field.materialCode'),
        say('qx.col.priceListName'),
        say('qx.col.kind'),
        say('qx.col.sourceCurrency'),
        say('qd.col.sourcePrice'),
        say('qd.sources.converted'),
        say('qx.col.tierApplied'),
      ],
      alternatives,
      [6, 16, 24, 10, 10, 12, 12, 14],
    )
  }

  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    filename: `${input.quoteNo}-${internal ? say('qx.sheet.internal') : say('qd.exports.customer')}.xlsx`,
  }
}
