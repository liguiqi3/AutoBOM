// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { LOCALES } from '@/i18n/config'
import { loadPdfFonts, type PdfFontSet } from '@/lib/pdf'

import type { ExportItem } from './exportExcel'
import { buildQuotationPdfContent, createQuotationPdf } from './exportPdf'

// 报价单的客户版 PDF：先核对待写的字按导出语言取（中文逐项、英文不夹汉字、数字与日期跟着语言走），
// 再核对六种语言用到的字两份字体里都有（中、英、日、韩不缺字），最后核对生成的确实是 PDF
const HAN = /[\u4e00-\u9fff]/
const items: ExportItem[] = [
  {
    lineNo: 1,
    refdes: 'R101-R104',
    description: '贴片电阻 10kΩ 1% 0603',
    customerPartNumber: 'CUST-1',
    materialCode: 'MAT-1',
    manufacturerPN: 'RC0603FR-0710KL',
    manufacturer: 'Yageo',
    qty: 4,
    pricingStatus: 'priced',
    priceListCode: 'SUP-A',
    priceListName: 'ACME Supply',
    sourceCurrency: 'USD',
    sourceUnitPrice: 0.012,
    unitCost: 0.012,
    unitPrice: 0.0138,
    extendedPrice: 0.06,
    flags: ['below_moq'],
    substitutes: [],
    alternatives: [],
  },
  {
    lineNo: 2,
    refdes: 'C201',
    description: 'Ceramic capacitor 100nF 50V X7R 0603 — Łódź œ',
    customerPartNumber: 'PN-œ',
    materialCode: 'MAT-2',
    manufacturerPN: 'CL10B104KB8NNNC',
    manufacturer: 'Samsung Electro-Mechanics',
    qty: 1000,
    pricingStatus: 'customer_priced',
    priceListCode: 'CUST-A',
    priceListName: '客户协议价',
    sourceCurrency: 'CNY',
    sourceUnitPrice: 0.08,
    unitCost: 0.08,
    unitPrice: 0.1,
    extendedPrice: 100,
    flags: [],
    substitutes: [],
    alternatives: [],
  },
  { lineNo: 1200, refdes: 'U90', description: 'MCU not in library', qty: 2.5, pricingStatus: 'unmatched' },
  { lineNo: 4, refdes: 'U91', description: 'MCU without price', qty: 1, pricingStatus: 'no_price' },
]
const base = {
  quoteNo: 'QT-2026-00042',
  customerName: 'ACME Electronics GmbH — İstanbul',
  project: 'Controller board V3',
  bomLabel: 'ACME-CTRL-V3',
  status: 'issued',
  currency: 'CNY',
  markupPct: 12,
  taxRatePct: 13,
  rateDate: '2026-11-30',
  validUntil: '2026-12-30',
  incoterm: 'DDP',
  paymentTerms: 'Net 60\nBank transfer',
  notes: 'Thank you for your inquiry.\n装配与测试费用另计。',
  exchangeRates: { USD: { rate: 7.123456, effectiveOn: '2026-11-29' }, EUR: { rate: 7.85 } },
  items,
  summary: { subtotal: 1234.5, taxAmount: 160.49, total: 1394.99, noPriceCount: 1, unmatchedCount: 1 },
  audience: 'customer' as const,
}
const titles = (content: ReturnType<typeof buildQuotationPdfContent>) => content.columns.map((column) => column.title)
const values = (content: ReturnType<typeof buildQuotationPdfContent>) => content.facts.map(([, value]) => value)

describe('报价单 PDF 的内容', () => {
  it('不传语言时是中文：文件名、表头信息、明细的列与叫法、合计、缺价提示、备注、汇率', () => {
    const content = buildQuotationPdfContent(base)
    expect(content.filename).toBe('QT-2026-00042-客户版.pdf')
    expect(content.title).toBe('QT-2026-00042 报价单')
    expect(content.runningHeader).toBe('报价单号: QT-2026-00042')
    expect(content.heading).toBe('报价单')
    expect(content.facts.map(([label]) => label)).toEqual([
      '报价单号',
      '报价币种',
      '客户',
      '状态',
      '项目 / 机型',
      '汇率日期',
      '来源 BOM',
      '有效期至',
      '贸易术语',
      '付款条件',
    ])
    expect(values(content)).toEqual([
      'QT-2026-00042',
      'CNY',
      'ACME Electronics GmbH — İstanbul',
      '已发布',
      'Controller board V3',
      '2026/11/30',
      'ACME-CTRL-V3',
      '2026/12/30',
      'DDP',
      'Net 60\nBank transfer',
    ])
    // 与 Excel 客户版同一组列，另加加工费（单价）；单价与行金额两列的表头写明币种
    expect(titles(content)).toEqual([
      '序号',
      '位号',
      '描述',
      '客户编码',
      '物料编码',
      '制造商 PN',
      '制造商',
      '数量',
      '计价结果',
      '价格来源',
      '原币种',
      '原币单价',
      '单价 (CNY)',
      '加工费（单价） (CNY)',
      '行金额 (CNY)',
      '备注',
    ])
    expect(content.rows[0]).toEqual([
      '1',
      'R101-R104',
      '贴片电阻 10kΩ 1% 0603',
      'CUST-1',
      'MAT-1',
      'RC0603FR-0710KL',
      'Yageo',
      '4',
      '已定价',
      'ACME Supply（SUP-A）',
      'USD',
      '0.012',
      '0.0138',
      '—',
      '0.06',
      '低于档位数量',
    ])
    expect(content.rows[1]).toEqual([
      '2',
      'C201',
      'Ceramic capacitor 100nF 50V X7R 0603 — Łódź œ',
      'PN-œ',
      'MAT-2',
      'CL10B104KB8NNNC',
      'Samsung Electro-Mechanics',
      '1,000',
      '客户价',
      '客户协议价（CUST-A）',
      'CNY',
      '0.08',
      '0.10',
      '—',
      '100.00',
      '',
    ])
    // 没有价格的行：后面的格子空着；数量的小数位按实际的留
    expect(content.rows[2]).toEqual(['1,200', 'U90', 'MCU not in library', '', '', '', '', '2.5', '未匹配', '', '', '', '', '—', '', ''])
    expect(content.totals).toEqual([
      { label: '小计（税前）', amount: 'CNY 1,234.50', strong: false },
      { label: '税额', amount: 'CNY 160.49', strong: false },
      { label: '含税合计', amount: 'CNY 1,394.99', strong: true },
    ])
    expect(content.incomplete).toBe('有 2 行没有价格，这份报价单不完整。')
    expect(content.notes).toBe('备注: Thank you for your inquiry.\n装配与测试费用另计。')
    expect(content.rates.title).toBe('汇率')
    expect(content.rates.rows).toEqual([
      ['USD', '7.123456', '2026/11/29'],
      ['EUR', '7.85', '—'],
    ])
    expect(content.pageText(2, 13)).toBe('第 2 / 13 页')
  })

  it('英文：不夹汉字，标记用分号连接，缺价的数量是 1 时用单数', () => {
    // 数据（描述、价格表名、备注）原样写，不翻译：这一条换成没有汉字的数据，查的才是界面上的叫法
    const englishItems = items.map((item) => ({ ...item, description: 'Chip resistor 10kOhm 1% 0603', priceListName: 'ACME Supply' }))
    const content = buildQuotationPdfContent({ ...base, locale: 'en', items: englishItems, notes: 'Thank you for your inquiry.' })
    const strings = [
      content.title,
      content.runningHeader,
      content.heading,
      ...content.facts.flat(),
      ...titles(content),
      ...content.rows.flat(),
      ...content.totals.flatMap((total) => [total.label, total.amount]),
      content.incomplete,
      content.notes,
      content.rates.title,
      ...content.rates.columns.map((column) => column.title),
      ...content.rates.rows.flat(),
    ]
    for (const value of strings) expect(HAN.test(value), value).toBe(false)

    expect(content.filename).toBe('QT-2026-00042-Customer version.pdf')
    expect(titles(content)).toEqual([
      'Line',
      'Refdes',
      'Description',
      'Customer PN',
      'Material code',
      'Manufacturer PN',
      'Manufacturer',
      'Qty',
      'Pricing',
      'Price source',
      'Source currency',
      'Unit price (source)',
      'Unit price (CNY)',
      'Fee (unit) (CNY)',
      'Line amount (CNY)',
      'Comment',
    ])
    expect(values(content)).toContain('11/30/2026')
    expect(content.rows[0]?.[9]).toBe('ACME Supply (SUP-A)')
    expect(content.rows[0]?.[15]).toBe('Below tier quantity')
    expect(content.rows[1]?.[15]).toBe('')
    expect(content.rows[2]?.[8]).toBe('Unmatched')
    expect(content.rows[3]?.[8]).toBe('No price')
    expect(content.incomplete).toBe('2 lines have no price; this quotation is incomplete.')
    expect(content.notes).toBe('Comment: Thank you for your inquiry.')
    expect(content.pageText(2, 13)).toBe('Page 2 of 13')
    expect(content.totals[2]?.amount).toBe('CNY 1,394.99')

    // 价格表名是数据：不翻译，括号换成英文的
    expect(buildQuotationPdfContent({ ...base, locale: 'en' }).rows[1]?.[9]).toBe('客户协议价 (CUST-A)')

    const single = buildQuotationPdfContent({ ...base, locale: 'en', summary: { ...base.summary, unmatchedCount: 0 } })
    expect(single.incomplete).toBe('1 line has no price; this quotation is incomplete.')
    const many = buildQuotationPdfContent({
      ...base,
      locale: 'en',
      items: [
        { ...items[0], flags: ['below_moq', 'custom_flag'] },
        { ...items[1], flags: ['below_moq'] },
      ],
    })
    expect(many.rows[0]?.[15]).toBe('Below tier quantity; custom_flag')
  })

  it('数字与日期跟着语言走：德文是小数点与句点，法文是窄空格与斜杠', () => {
    const german = buildQuotationPdfContent({ ...base, locale: 'de' })
    expect(german.totals.map((total) => total.amount)).toEqual(['CNY 1.234,50', 'CNY 160,49', 'CNY 1.394,99'])
    expect(values(german)).toContain('30.11.2026')
    expect(german.rows[1]?.[7]).toBe('1.000')
    expect(german.rates.rows[0]).toEqual(['USD', '7,123456', '29.11.2026'])

    const french = buildQuotationPdfContent({ ...base, locale: 'fr' })
    expect(french.totals[2]?.amount).toBe('CNY 1\u202f394,99')
    expect(values(french)).toContain('30/11/2026')
  })

  it('没有缺价的行、没有备注、条款空着、合计没算出来时的写法', () => {
    const content = buildQuotationPdfContent({
      ...base,
      validUntil: null,
      incoterm: null,
      paymentTerms: null,
      notes: null,
      items: [items[0] as ExportItem],
      summary: {},
      exchangeRates: {},
    })
    expect(content.incomplete).toBe('')
    expect(content.notes).toBe('')
    expect(values(content)).toEqual([
      'QT-2026-00042',
      'CNY',
      'ACME Electronics GmbH — İstanbul',
      '已发布',
      'Controller board V3',
      '2026/11/30',
      'ACME-CTRL-V3',
      '—',
      '—',
      '—',
    ])
    expect(content.totals.map((total) => total.amount)).toEqual(['—', '—', '—'])
    expect(content.rates.rows).toEqual([])
  })

  // 多级 BOM（清单第 164 节）：与 Excel 客户版同一个口径
  it('多级 BOM：客户版只列第一层，序号是第一层自己的序号；子 BOM 里的行不出现在客户版的 PDF 里', () => {
    const content = buildQuotationPdfContent({
      ...base,
      items: [
        { ...(items[0] as ExportItem), lineNo: 1, level: 1, parentLine: null, subBom: null, extendedPrice: 0.06 },
        // 子装配：序号 5，引用一份子 BOM，成本从它展开出来的两行（第 6、7 行，第二层）滚上来
        { ...(items[3] as ExportItem), lineNo: 5, level: 1, parentLine: null, subBom: 'bom-sub-1', description: '电源板组件', refdes: 'U1', qty: 2, pricingStatus: 'priced', unitPrice: 138, extendedPrice: 276 },
        { ...(items[1] as ExportItem), lineNo: 6, level: 2, parentLine: 5, subBom: null },
        { ...(items[2] as ExportItem), lineNo: 7, level: 2, parentLine: 5, subBom: null },
      ],
      summary: { subtotal: 276.06, taxAmount: 35.89, total: 311.95, noPriceCount: 0, unmatchedCount: 0 },
    })
    expect(content.rows.map((row) => [row[0], row[1], row[7], row[12], row[14]])).toEqual([
      ['1', 'R101-R104', '4', '0.0138', '0.06'],
      ['5', 'U1', '2', '138.00', '276.00'],
    ])
  })

  it('内部版不出 PDF：拒绝（422）', () => {
    expect(() => buildQuotationPdfContent({ ...base, audience: 'internal' })).toThrow(expect.objectContaining({ status: 422, message: 'PDF 只能导出客户版。' }))
  })
})

describe('报价单 PDF 的字体', () => {
  // 两份字体里都没有的字画出来是空白：六种语言会用到的字（各种单据状态、计价结果、标记、价格来源、页码）逐个查。
  // 换行是排版用的记号，不画
  const fontsPromise: Promise<PdfFontSet> = loadPdfFonts()
  const missing = (fonts: PdfFontSet, strings: string[]) => {
    const absent = new Set<string>()
    for (const value of strings) {
      for (const char of value) {
        const codePoint = char.codePointAt(0) as number
        if (codePoint < 0x20) continue
        if (!fonts.primary.has(codePoint) && !fonts.fallback.has(codePoint)) absent.add(`${char} (U+${codePoint.toString(16)})`)
      }
    }
    return [...absent]
  }
  const stringsOf = (content: ReturnType<typeof buildQuotationPdfContent>) => [
    content.title,
    content.runningHeader,
    content.heading,
    ...content.facts.flat(),
    ...titles(content),
    ...content.rows.flat(),
    ...content.totals.flatMap((total) => [total.label, total.amount]),
    content.incomplete,
    content.notes,
    content.rates.title,
    ...content.rates.columns.map((column) => column.title),
    ...content.rates.rows.flat(),
  ]

  it('六种语言里会用到的字，两份字体里都找得到', async () => {
    const fonts = await fontsPromise
    for (const locale of LOCALES) {
      const strings = new Set<string>()
      // 报价单的每一种状态、计价的每一种结果、标记与价格来源都要走到
      for (const status of ['draft', 'issued', 'accepted', 'rejected', 'voided']) {
        for (const value of stringsOf(buildQuotationPdfContent({ ...base, locale, status }))) strings.add(value)
      }
      for (const unpriced of [1, 2]) {
        strings.add(buildQuotationPdfContent({ ...base, locale, summary: { noPriceCount: unpriced } }).incomplete)
      }
      // 页码有几位数就排到哪一位
      strings.add(buildQuotationPdfContent({ ...base, locale, quoteNo: 'QT-1200' }).runningHeader)
      for (const [page, pages] of [
        [1, 1],
        [9, 120],
        [120, 120],
      ]) {
        strings.add(buildQuotationPdfContent({ ...base, locale }).pageText(page, pages))
      }
      expect(missing(fonts, [...strings]), locale).toEqual([])
    }
  })

  it('页码的叫法六种语言都登记了（取不到时会露出键名或花括号）', () => {
    for (const locale of LOCALES) {
      const text = buildQuotationPdfContent({ ...base, locale }).pageText(2, 3)
      expect(text).not.toContain('{')
      expect(text).not.toContain('pdf.page')
    }
  })
})

describe('报价单 PDF 的生成', () => {
  it('六种语言各生成一份：是 PDF，明细多时页数多，文件不大（只嵌入用到的字）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-12T08:00:00Z'))
      const many = Array.from({ length: 120 }, (_, index) => ({ ...(items[index % items.length] as ExportItem), lineNo: index + 1 }))
      for (const locale of LOCALES) {
        const { buffer, filename } = await createQuotationPdf({ ...base, locale, items: many })
        expect(buffer.subarray(0, 5).toString(), locale).toBe('%PDF-')
        expect(filename, locale).toMatch(/^QT-2026-00042-.+\.pdf$/)
        const pages = (buffer.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length
        expect(pages, locale).toBeGreaterThan(5)
        expect(buffer.length, locale).toBeLessThan(400_000)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('没有明细、没有汇率也生成得出一份', async () => {
    const { buffer } = await createQuotationPdf({ ...base, items: [], summary: {}, exchangeRates: {} })
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
    expect((buffer.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBe(1)
  })
})
