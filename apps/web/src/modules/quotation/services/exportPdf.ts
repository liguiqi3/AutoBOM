// 报价单的 PDF（客户版）：表头信息、明细、合计、备注、可制造性提示与汇率快照，A4 横向。只拿到已经算好的数据排版，不碰数据库（存文件在 batch.ts）。
// 内容与 Excel 客户版一致（只有卖价，没有成本与毛利）；文字按导出语言取（词典 qd.* / qx.*，与报价单页同一个说法），
// 数字与日期按同一种语言排。断行、表格与分页的通用件在 lib/pdf。
// 分两步：先把要写的字都定下来（buildQuotationPdfContent，纯函数，用例按语言逐项核对），再排版成文件（createQuotationPdf）。
// 多级 BOM（清单第 164 节）：与 Excel 客户版同一个口径，只列第一层（子装配是单独的一行），序号是明细自己的序号。
// 加工费与可制造性（清单第 197 节）：明细多一列「加工费（单价）」（价格的组成部分）；表尾有「可制造性提示」一块——
// 只写检查项的标题与提示文字，不写内部的成本数字（调整额、合计都不写）。加上之前导出的报价单没有这两样
import { translatorFor } from '@/i18n/language'
import { PDF_COLORS, PdfSheet, loadPdfFonts, pdfAmount, pdfDay, pdfLineHeight, type PdfColumn } from '@/lib/pdf'
import { PublicError } from '@/lib/utils/errors'

import type { DfmReviewRecord } from './fees'
import { statusText, type ExportItem, type QuotationExportInput } from './exportExcel'
import { levelOf } from './versionDiff'

const PAGE_MARGIN = 30
// 表头信息分两栏并排：叫法放左边，内容从 LABEL_WIDTH 起排
const LABEL_WIDTH = 100
const LABEL_SIZE = 8
const FACT_SIZE = 9
const TITLE_SIZE = 16
// 明细有 16 列：字号 7 是六种语言的表头都不断在词中间、描述列还放得下十来个字时的取法（列宽按它量过；加加工费一列时从描述与制造商两列匀）
const TABLE_SIZE = 7
// 明细的格子里最多排几行（描述、价格来源会折行），再长截掉加省略号
const CELL_LINES = 5
// 合计块靠右，宽度固定
const TOTALS_WIDTH = 300
const RATES_WIDTH = 400

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const recordsOf = (value: unknown) => (Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [])

// 行号与数量不带多余的小数；单价最多 4 位小数（与报价单页相同）；金额 2 位
const countText = (value: unknown, locale: string) => pdfAmount(number(value), locale, { minDigits: 0, maxDigits: 4 })
const lineText = (value: unknown, locale: string) => pdfAmount(number(value), locale, { minDigits: 0, maxDigits: 0 })
const priceText = (value: unknown, locale: string) => pdfAmount(number(value), locale, { minDigits: 2, maxDigits: 4 })
const amountText = (value: unknown, locale: string) => pdfAmount(number(value), locale)

export type QuotationPdfContent = {
  // 写进 PDF 属性的标题
  title: string
  // 第 2 页起每页顶上的一行
  runningHeader: string
  // 页首的大字（「报价单」）
  heading: string
  // 表头信息：叫法与内容，按两栏并排时的先后（同一行先左栏、再右栏）
  facts: Array<[label: string, value: string]>
  columns: PdfColumn[]
  rows: string[][]
  // 合计：叫法与带着币种的金额；最后一行是含税合计，突出显示
  totals: Array<{ label: string; amount: string; strong: boolean }>
  // 有缺价或未匹配的行时的提示；没有这样的行时是空串
  incomplete: string
  // 备注那一行（连着叫法）；没有备注时是空串
  notes: string
  // 可制造性提示（清单第 197 节）：检查项与提示文字；这次计价没有评审结果时 rows 是空的
  hints: { title: string; columns: PdfColumn[]; rows: string[][] }
  rates: { title: string; columns: PdfColumn[]; rows: string[][] }
  // 页脚的页码：排到某一页时填上页码与总页数
  pageText: (page: number, pages: number) => string
  filename: string
}

export const buildQuotationPdfContent = (input: QuotationExportInput): QuotationPdfContent => {
  // PDF 是发给客户看的：带成本与毛利的内部版只有 Excel
  if (input.audience !== 'customer') throw new PublicError('PDF 只能导出客户版。', 422)
  const locale = input.locale ?? 'zh'
  const say = translatorFor(locale)
  const currency = input.currency
  const dash = '—'

  const sourceOf = (item: ExportItem) => (item.priceListCode ? say('qx.source', { name: item.priceListName || item.priceListCode, code: item.priceListCode }) : '')
  // 标记（低于档位数量这些）；中文与日文用全角分号连接
  const noteOf = (item: ExportItem) =>
    recordsOf(item.flags)
      .map((flag) => (text(flag) === 'below_moq' ? say('qd.flag.below_moq') : text(flag)))
      .filter(Boolean)
      .join(locale === 'zh' || locale === 'ja' ? '；' : '; ')
  const summary = input.summary
  const unpriced = Number(summary.noPriceCount ?? 0) + Number(summary.unmatchedCount ?? 0)
  const money = (value: unknown) => (number(value) === null ? dash : `${currency} ${amountText(value, locale)}`)
  const day = (value: unknown) => pdfDay(typeof value === 'string' ? value : null, locale) || dash
  // 客户版只列第一层：子装配是单独的一行，它展开出来的行不给客户看。第一层的序号就是明细自己的序号（没有记层次的行都是第一层）
  const topItems = input.items.filter((item) => levelOf(item) === 1)
  // 可制造性提示（清单第 197 节）：只写检查项的标题与提示文字（不写调整额、合计这些内部的成本数字）；
  // 加上评审之前的报价单 summary 里没有 dfmReview，rows 是空的、整块不排
  const dfmReview: DfmReviewRecord | null = (() => {
    const review = summary.dfmReview
    return review !== null && typeof review === 'object' && !Array.isArray(review) ? (review as unknown as DfmReviewRecord) : null
  })()

  return {
    title: `${input.quoteNo} ${say('qx.sheet.quote')}`,
    runningHeader: `${say('qt.col.quoteNo')}: ${input.quoteNo}`,
    heading: say('qx.sheet.quote'),
    facts: [
      [say('qt.col.quoteNo'), input.quoteNo],
      [say('qx.info.currency'), currency],
      [say('field.customer'), input.customerName],
      [say('field.status'), statusText(input.status, locale)],
      [say('qx.info.project'), text(input.project) || dash],
      [say('qd.info.rateDate'), day(input.rateDate)],
      [say('qd.info.bom'), text(input.bomLabel) || dash],
      [say('qd.info.validUntil'), day(input.validUntil)],
      [say('qd.info.incoterm'), text(input.incoterm) || dash],
      [say('qd.info.payment'), text(input.paymentTerms) || dash],
    ],
    // 明细：与 Excel 客户版同一组列，另加「加工费（单价）」；单价与行金额的两列在表头上写明币种
    columns: [
      { title: say('qd.col.line'), width: 21, align: 'right' },
      { title: say('field.refdes'), width: 44 },
      { title: say('field.description'), width: 72 },
      { title: say('qd.col.customerPN'), width: 42 },
      { title: say('field.materialCode'), width: 50 },
      { title: say('field.manufacturerPN'), width: 74 },
      { title: say('exp.col.manufacturer'), width: 60 },
      { title: say('field.qty'), width: 29, align: 'right' },
      { title: say('qd.col.ps'), width: 45 },
      { title: say('qd.col.source'), width: 50 },
      { title: say('qx.col.sourceCurrency'), width: 54 },
      { title: say('qd.col.sourcePrice'), width: 54, align: 'right' },
      { title: `${say('qd.col.unitPrice')} (${currency})`, width: 46, align: 'right' },
      { title: `${say('qd.col.feeUnit')} (${currency})`, width: 40, align: 'right' },
      { title: `${say('qd.col.extPrice')} (${currency})`, width: 49, align: 'right' },
      { title: say('exp.col.comment'), width: 52 },
    ],
    rows: topItems.map((item) => [
      lineText(item.lineNo, locale),
      text(item.refdes),
      text(item.description),
      text(item.customerPartNumber),
      text(item.materialCode),
      text(item.manufacturerPN),
      text(item.manufacturer),
      countText(item.qty, locale),
      statusText(text(item.pricingStatus), locale),
      sourceOf(item),
      text(item.sourceCurrency),
      priceText(item.sourceUnitPrice, locale),
      priceText(item.unitPrice, locale),
      // 加工费：解析不出（或加上这一列之前算的）的行写「—」
      number(item.processingFeePerPiece) === null ? dash : priceText(item.processingFeePerPiece, locale),
      amountText(item.extendedPrice, locale),
      noteOf(item),
    ]),
    // 合计与报价单页右侧是同一组数
    totals: [
      { label: say('qd.total.subtotal'), amount: money(summary.subtotal), strong: false },
      { label: say('qd.total.tax'), amount: money(summary.taxAmount), strong: false },
      { label: say('qd.total.total'), amount: money(summary.total), strong: true },
    ],
    incomplete: unpriced > 0 ? say('qx.incomplete', { n: unpriced }) : '',
    notes: input.notes ? `${say('exp.col.comment')}: ${input.notes}` : '',
    hints: {
      title: say('qx.sheet.dfmHints'),
      columns: [
        { title: say('dfm.col.check'), width: 180 },
        { title: say('dfm.col.message'), width: 440 },
      ],
      rows: (dfmReview?.findings ?? []).map((finding) => [text(finding.title), text(finding.message)]),
    },
    rates: {
      title: say('qx.sheet.rates'),
      columns: [
        { title: say('qd.rates.currency'), width: 3 },
        { title: say('qx.rates.rate'), width: 5, align: 'right' },
        { title: say('qd.rates.effectiveOn'), width: 3 },
      ],
      rows: Object.entries(input.exchangeRates).map(([name, entry]) => [
        name,
        pdfAmount(number(entry.rate), locale, { minDigits: 2, maxDigits: 6 }) || dash,
        day(entry.effectiveOn),
      ]),
    },
    pageText: (page: number, pages: number) => say('pdf.page', { page, pages }),
    filename: `${input.quoteNo}-${say('qd.exports.customer')}.pdf`,
  }
}

export const createQuotationPdf = async (input: QuotationExportInput): Promise<{ buffer: Buffer; filename: string }> => {
  const content = buildQuotationPdfContent(input)
  const fonts = await loadPdfFonts()
  const sheet = new PdfSheet({
    fonts,
    layout: 'landscape',
    margin: PAGE_MARGIN,
    title: content.title,
    runningHeader: content.runningHeader,
    footer: content.pageText,
  })
  const contentWidth = sheet.contentWidth

  // ---- 标题与表头信息（两栏并排；哪一栏折的行多，这一行就多高） ----
  sheet.text(content.heading, { size: TITLE_SIZE, color: PDF_COLORS.accent, width: contentWidth, maxLines: 1 })
  sheet.space(4)
  const half = contentWidth / 2
  const valueWidth = half - LABEL_WIDTH - 16
  for (let index = 0; index < content.facts.length; index += 2) {
    const laid = content.facts.slice(index, index + 2).map(([label, value]) => ({
      label: sheet.measure(label, { size: LABEL_SIZE, width: LABEL_WIDTH - 8, maxLines: 2 }),
      value: sheet.measure(value, { size: FACT_SIZE, width: valueWidth, maxLines: 2 }),
    }))
    const height = Math.max(...laid.map((entry) => Math.max(entry.label.length, entry.value.length))) * pdfLineHeight(FACT_SIZE) + 3
    sheet.ensure(height)
    laid.forEach((entry, column) => {
      const x = sheet.left + column * half
      sheet.drawLines(entry.label, x, sheet.y, { size: LABEL_SIZE, width: LABEL_WIDTH - 8, color: PDF_COLORS.muted })
      sheet.drawLines(entry.value, x + LABEL_WIDTH, sheet.y, { size: FACT_SIZE, width: valueWidth })
    })
    sheet.y += height
  }
  sheet.space(6)
  sheet.rule(PDF_COLORS.accent, 1)

  // ---- 明细 ----
  sheet.table({ size: TABLE_SIZE, maxLines: CELL_LINES, columns: content.columns, rows: content.rows })

  // ---- 合计（靠右的一块，不跨页拆开） ----
  const totalsHeight = content.totals.reduce((sum, total) => sum + pdfLineHeight(total.strong ? 10 : FACT_SIZE) + 4, 0)
  sheet.ensure(totalsHeight)
  sheet.space(6)
  const totalsLeft = sheet.right - TOTALS_WIDTH
  const labelWidth = TOTALS_WIDTH * 0.6
  for (const total of content.totals) {
    const size = total.strong ? 10 : FACT_SIZE
    const height = pdfLineHeight(size) + 4
    if (total.strong) sheet.box(height, PDF_COLORS.soft)
    else sheet.space(height)
    const top = sheet.y - height + 2
    sheet.textAt(total.label, totalsLeft, top, { size, width: labelWidth, maxLines: 1, color: total.strong ? PDF_COLORS.accent : PDF_COLORS.muted })
    sheet.textAt(total.amount, totalsLeft + labelWidth, top, {
      size,
      width: TOTALS_WIDTH - labelWidth,
      maxLines: 1,
      align: 'right',
      color: total.strong ? PDF_COLORS.accent : PDF_COLORS.ink,
    })
  }

  // ---- 没有价格的行：客户版也照实写 ----
  if (content.incomplete) {
    sheet.ensure(pdfLineHeight(FACT_SIZE) + 4)
    sheet.space(4)
    sheet.text(content.incomplete, { size: FACT_SIZE, color: PDF_COLORS.warn, width: contentWidth })
  }

  if (content.notes) {
    sheet.space(4)
    sheet.text(content.notes, { size: FACT_SIZE, width: contentWidth })
  }

  // ---- 可制造性提示（清单第 197 节）：只写检查项与提示文字；没有评审结果的报价单整块不排 ----
  if (content.hints.rows.length > 0) {
    sheet.space(10)
    sheet.ensure(pdfLineHeight(10) + 30)
    sheet.text(content.hints.title, { size: 10, color: PDF_COLORS.accent, width: contentWidth, maxLines: 1 })
    sheet.space(4)
    sheet.table({ width: 620, size: 8.5, maxLines: 3, columns: content.hints.columns, rows: content.hints.rows })
  }

  // ---- 汇率快照 ----
  sheet.space(10)
  sheet.ensure(pdfLineHeight(10) + 60)
  sheet.text(content.rates.title, { size: 10, color: PDF_COLORS.accent, width: contentWidth, maxLines: 1 })
  sheet.space(4)
  sheet.table({ width: RATES_WIDTH, size: 8.5, maxLines: 2, columns: content.rates.columns, rows: content.rates.rows })

  return { buffer: await sheet.end(), filename: content.filename }
}
