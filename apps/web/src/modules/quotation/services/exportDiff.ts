// 计价差异的 Excel（清单第 163 节）：两次计价之间的合计与逐行差异。带着成本，只有内部版、只有 Excel。
// 只拿到已经算好的差异拼表，不碰数据库（读快照在 compare.ts，存文件在 batch.ts）。
// 表名、表头与写进去的叫法按导出语言取（词典 qd.*，与报价单页同一个说法）；不传语言时是中文
import { hierarchicalNumbers } from '@autobom/core'
import ExcelJS from 'exceljs'

import type { Locale } from '@/i18n/config'
import { translatorFor } from '@/i18n/language'

import { statusText, writeTable } from './exportExcel'
import type { QuotationDiff, RevisionChange, RevisionItem, RevisionRowKind } from './versionDiff'
import { levelOf } from './versionDiff'

export type QuotationDiffExportInput = {
  quoteNo: string
  customerName: string
  project: string
  bomLabel: string
  diff: QuotationDiff
  // 导出语言：不传时是中文
  locale?: Locale
}

// 行的种类与变化的方面：码值到词典的键，与详情页是同一个说法
const KIND_KEYS: Record<RevisionRowKind, string> = {
  added: 'qd.diff.kind.added',
  removed: 'qd.diff.kind.removed',
  changed: 'qd.diff.kind.changed',
  unchanged: 'qd.diff.kind.unchanged',
}
const CHANGE_KEYS: Record<RevisionChange, string> = {
  material: 'qd.diff.change.material',
  qty: 'qd.diff.change.qty',
  status: 'qd.diff.change.status',
  source: 'qd.diff.change.source',
  cost: 'qd.diff.change.cost',
  price: 'qd.diff.change.price',
  amount: 'qd.diff.change.amount',
  fee: 'qd.diff.change.fee',
  subBom: 'qd.diff.change.subBom',
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const numberOr = (value: unknown): number | '' => (typeof value === 'number' && Number.isFinite(value) ? value : '')

// 序号：子 BOM 里的行写成层级序号（2.1）；第一层就是序号本身（数字，与单层 BOM 的导出相同）
const lineNumber = (item: RevisionItem | null | undefined, numbers: Map<number, string>): number | string => {
  if (!item) return ''
  const value = numbers.get(item.lineNo) ?? String(item.lineNo)
  return value.includes('.') ? value : Number(value)
}

// 金额与数量各有各的小数位：writeTable 统一给金额用了两位小数，这里按列再改一遍
const applyFormat = (sheet: ExcelJS.Worksheet, firstRow: number, lastRow: number, column: number, format: string) => {
  for (let index = firstRow; index <= lastRow; index += 1) sheet.getRow(index).getCell(column).numFmt = format
}

export const createQuotationDiffWorkbook = async (input: QuotationDiffExportInput): Promise<{ buffer: Buffer; filename: string }> => {
  const locale = input.locale ?? 'zh'
  const say = translatorFor(locale)
  const { diff } = input
  const { before, after, summary } = diff
  // 表头写成「金额（第 1 次）」这样的，两版各一列
  const ofBefore = (label: string) => say('qd.diff.ofRun', { label, n: before.revisionNo })
  const ofAfter = (label: string) => say('qd.diff.ofRun', { label, n: after.revisionNo })
  // 差额在差异里已经按分算好（两版币种不同时是空值，见 versionDiff.ts），这里换回元
  const deltaOr = (value: number | null) => numberOr(value === null ? '' : value / 100)
  const sourceOf = (item: { priceListCode: string; priceListName: string } | null) =>
    item?.priceListCode ? say('qx.source', { name: item.priceListName || item.priceListCode, code: item.priceListCode }) : ''

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()

  // ---- 差异汇总 ----
  const sheet = workbook.addWorksheet(say('qx.sheet.diffSummary'))
  // 计价时间按导出语言显示到分钟；报价日跟在后面
  const stampFormatter = new Intl.DateTimeFormat(locale, { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  const stampOf = (head: typeof before) =>
    `${stampFormatter.format(new Date(head.pricedAt))}${head.rateDate ? ` · ${say('qd.info.rateDate')} ${head.rateDate}` : ''} · ${head.currency}`
  const info: Array<[string, string]> = [
    [say('qt.col.quoteNo'), input.quoteNo],
    [say('field.customer'), input.customerName],
    [say('qx.info.project'), input.project],
    [say('qd.info.bom'), input.bomLabel],
    [say('qd.diff.compare'), `${say('qd.rev.no', { n: before.revisionNo })} → ${say('qd.rev.no', { n: after.revisionNo })}`],
    [say('qd.rev.no', { n: before.revisionNo }), stampOf(before)],
    [say('qd.rev.no', { n: after.revisionNo }), stampOf(after)],
  ]
  info.forEach(([label, value], index) => {
    const row = sheet.getRow(index + 1)
    row.getCell(1).value = label
    row.getCell(1).font = { bold: true }
    row.getCell(2).value = value
  })
  sheet.getColumn(1).width = 22
  sheet.getColumn(2).width = 44
  let row = info.length + 2

  if (!diff.comparable) {
    const note = sheet.getRow(row)
    note.getCell(1).value = say('qd.diff.currencyChanged', { before: before.currency, after: after.currency })
    note.getCell(1).font = { bold: true, color: { argb: 'FFB45309' } }
    row += 2
  }
  const moneyRow = (label: string, change: { before: number; after: number; delta: number | null }) => [label, change.before, change.after, deltaOr(change.delta)]
  row = writeTable(
    sheet,
    row,
    [say('qd.diff.item'), ofBefore(say('qd.total.amount')), ofAfter(say('qd.total.amount')), say('qd.diff.delta')],
    [
      moneyRow(say('qd.total.materialCost'), summary.materialCost),
      // 加工费与可制造性调整（清单第 197 节）：加上之前导出的快照里没有，两版都是 0、差也是 0，照常列出
      moneyRow(say('qd.total.feeTotal'), summary.processingFee),
      moneyRow(say('qd.total.dfmTotal'), summary.dfmAdjustment),
      moneyRow(say('qd.total.subtotal'), summary.subtotal),
      moneyRow(say('qd.total.tax'), summary.taxAmount),
      moneyRow(say('qd.total.total'), summary.total),
    ],
    [22, 22, 22, 16],
  )
  const check = sheet.getRow(row + 1)
  check.getCell(1).value = say(diff.comparable ? (summary.balanced ? 'qd.diff.balancedYes' : 'qd.diff.balancedNo') : 'qd.diff.balancedNa')
  check.getCell(1).font = { bold: true, color: { argb: summary.balanced || !diff.comparable ? 'FF176B87' : 'FFB45309' } }
  row += 3

  // 两版里有没有子 BOM（多级 BOM）：有才多列一行「子 BOM 换了」
  const beforeItems = diff.rows.map((row) => row.before).filter((item): item is RevisionItem => item !== null)
  const afterItems = diff.rows.map((row) => row.after).filter((item): item is RevisionItem => item !== null)
  const multiLevel = [...beforeItems, ...afterItems].some((item) => item.subBom || levelOf(item) > 1)
  const counts: Array<[string, number]> = [
    [say('qd.diff.kind.changed'), summary.changed],
    [say('qd.diff.kind.added'), summary.added],
    [say('qd.diff.kind.removed'), summary.removed],
    [say('qd.diff.kind.unchanged'), summary.unchanged],
    [say('qd.diff.change.price'), summary.priceChanged],
    [say('qd.diff.change.cost'), summary.costChanged],
    // 加工费变了多少行（清单第 197 节）
    [say('qd.diff.change.fee'), summary.feeChanged],
    [say('qd.diff.change.status'), summary.statusChanged],
    [say('qd.diff.priced'), summary.priced],
    [say('qd.diff.unpriced'), summary.unpriced],
    [say('qd.diff.change.qty'), summary.qtyChanged],
    [say('qd.diff.change.material'), summary.materialChanged],
    [say('qd.diff.change.source'), summary.sourceChanged],
    ...(multiLevel ? ([[say('qd.diff.change.subBom'), summary.subBomChanged]] as Array<[string, number]>) : []),
  ]
  row = writeTable(sheet, row, [say('qd.diff.item'), say('qd.diff.rows')], counts, [22, 12])
  for (let index = row - counts.length + 1; index <= row; index += 1) applyFormat(sheet, index, index, 2, '#,##0')
  row += 3
  row = writeTable(
    sheet,
    row,
    [say('qd.diff.from'), say('qd.diff.to'), say('qd.diff.rows')],
    summary.statusMoves.map((move) => [statusText(move.from, locale), statusText(move.to, locale), move.count]),
    [22, 22, 12],
  )
  for (let index = row - summary.statusMoves.length + 1; index <= row; index += 1) applyFormat(sheet, index, index, 3, '#,##0')

  // ---- 逐行差异 ----
  const numbersOf = (items: RevisionItem[]) => hierarchicalNumbers(items.map((item) => ({ lineNo: item.lineNo, parentLine: item.parentLine })))
  const beforeNumbers = numbersOf(beforeItems)
  const afterNumbers = numbersOf(afterItems)
  const rows = diff.rows.map((entry) => {
    const old = entry.before
    const next = entry.after
    return [
      next ? lineNumber(next, afterNumbers) : lineNumber(old, beforeNumbers),
      text((next || old)?.refdes),
      text((next || old)?.description),
      text(old?.materialCode),
      text(next?.materialCode),
      text(old?.manufacturerPN),
      text(next?.manufacturerPN),
      old?.qty ?? '',
      next?.qty ?? '',
      old ? statusText(old.pricingStatus, locale) : '',
      next ? statusText(next.pricingStatus, locale) : '',
      sourceOf(old),
      sourceOf(next),
      old?.unitPrice ?? '',
      next?.unitPrice ?? '',
      old?.unitCost ?? '',
      next?.unitCost ?? '',
      old?.processingFeeExtended ?? '',
      next?.processingFeeExtended ?? '',
      deltaOr(entry.feeDelta),
      old?.extendedPrice ?? '',
      next?.extendedPrice ?? '',
      deltaOr(entry.amountDelta),
      entry.changes.length === 0 ? say(KIND_KEYS[entry.kind]) : entry.changes.map((change) => say(CHANGE_KEYS[change])).join(locale === 'zh' || locale === 'ja' ? '；' : '; '),
    ]
  })
  const lines = workbook.addWorksheet(say('qx.sheet.diffRows'))
  const last = writeTable(
    lines,
    1,
    [
      say('qd.col.line'),
      say('field.refdes'),
      say('field.description'),
      ofBefore(say('field.materialCode')),
      ofAfter(say('field.materialCode')),
      ofBefore(say('field.manufacturerPN')),
      ofAfter(say('field.manufacturerPN')),
      ofBefore(say('field.qty')),
      ofAfter(say('field.qty')),
      ofBefore(say('qd.col.ps')),
      ofAfter(say('qd.col.ps')),
      ofBefore(say('qd.col.source')),
      ofAfter(say('qd.col.source')),
      ofBefore(say('qd.col.unitPrice')),
      ofAfter(say('qd.col.unitPrice')),
      ofBefore(say('qd.col.unitCost')),
      ofAfter(say('qd.col.unitCost')),
      // 加工费（清单第 197 节）：两版各一列，最后是差
      ofBefore(say('qd.col.feeAmount')),
      ofAfter(say('qd.col.feeAmount')),
      say('qd.diff.delta'),
      ofBefore(say('qd.col.extPrice')),
      ofAfter(say('qd.col.extPrice')),
      say('qd.diff.delta'),
      say('qd.diff.change'),
    ],
    rows,
    [6, 16, 36, 16, 16, 20, 20, 10, 10, 10, 10, 20, 20, 12, 12, 12, 12, 14, 14, 14, 14, 14, 18],
  )
  for (const column of [8, 9]) applyFormat(lines, 2, last, column, '#,##0')
  for (const column of [14, 15, 16, 17]) applyFormat(lines, 2, last, column, '#,##0.0000')
  lines.views = [{ state: 'frozen', ySplit: 1 }]

  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    filename: `${input.quoteNo}-${say('qx.sheet.diff')}-${before.revisionNo}-${after.revisionNo}.xlsx`,
  }
}
