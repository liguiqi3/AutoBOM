import ExcelJS from 'exceljs'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { LOCALES } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { reasonSummaryText } from '@/modules/matching'

import { createBomConversionExport, type ConversionCandidate, type ConversionReview } from './conversionExport'
import { presetTemplate } from './exportLabels'
import { buildSamplePreviewInput, evaluateExportTemplate } from './exportTemplateEngine'
import { EXPORT_TEMPLATE_PRESETS } from './exportTemplateSchema'

import { putObject } from '@/lib/storage/objectStorage'

vi.mock('@/lib/storage/objectStorage', () => ({
  putObject: vi.fn(async () => ({ filename: 'stored.xlsx', size: 128, sha256: 'abc', storageKey: 'export/stored.xlsx', bucket: 'autobom' })),
}))

// 导出语言：不传时是中文、与以前的导出逐字相同；传了语言时表名、表头、写进单元格的取值按那种语言取，数据不动
const material = { id: 'm1', materialCode: 'C001', normalizedName: '贴片电阻', manufacturerPN: 'RC0402', manufacturer: 'YAGEO' }
const payload = {
  findByID: vi.fn(async ({ id }: { id: string }) => (id === 'm1' ? material : {})),
  find: vi.fn(async () => ({ docs: [] })),
  create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'stored-1', originalFilename: data.originalFilename })),
} as unknown as Payload

const rows = [
  { id: 'r1', rowNo: 1, description: '10K 0402', refdes: 'R1,R2', currentStatus: 'confirmed', rawData: { 单位: 'PCS' } },
  { id: 'r2', rowNo: 2, description: '100nF', refdes: 'C1', currentStatus: 'needs_review' },
]
const pnCandidate: ConversionCandidate = { material: 'm1', rank: 1, score: 95, matchSource: 'pn', reasonSummary: 'PN匹配结果：制造商 PN 精确匹配 RC0603' }
const paramCandidate: ConversionCandidate = {
  material: 'm1',
  rank: 2,
  score: 80,
  matchSource: 'precise',
  reasonSummary: '非全关参相对精准匹配：2/3 个有效关参一致',
  scoreBreakdown: { legacyRule: '非全关参相对精准匹配' },
}
const reviews = new Map<string, ConversionReview>([
  ['r1', { action: 'confirm_candidate', comment: '', reviewedAt: '2026-11-29T08:30:00.000Z', material, reviewer: 'engineer' }],
])

const workbookOf = async (input: Partial<Parameters<typeof createBomConversionExport>[1]>) => {
  await createBomConversionExport(payload, {
    bomFile: { id: 'bom-1', versionLabel: 'demo.xlsx' },
    rows,
    candidatesByRow: new Map(),
    customerName: 'ACME',
    ...input,
  })
  const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
  if (!buffer) throw new Error('导出没有写出文件内容')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}
const uploadedName = () => vi.mocked(putObject).mock.calls.at(-1)?.[0].originalFilename
const cells = (sheet: ExcelJS.Worksheet, rowNumber: number) => (sheet.getRow(rowNumber).values as unknown[]).slice(1)
const HAN = /[\u4e00-\u9fff]/

describe('导出语言：标准 30 列与人工确认结果页', () => {
  it('不传语言时是中文：表名、文件名、表头与取值与以前的导出逐字相同', async () => {
    const workbook = await workbookOf({ reviewsByRow: reviews, openRows: 5 })
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['BOM转化结果', '人工确认结果'])
    expect(uploadedName()).toBe('demo-BOM转化结果.xlsx')
    expect(cells(workbook.getWorksheet('BOM转化结果') as ExcelJS.Worksheet, 1)).toHaveLength(30)
    expect(cells(workbook.getWorksheet('BOM转化结果') as ExcelJS.Worksheet, 1).slice(0, 5)).toEqual(['序号', '客户名', '客户编码', '位号', '数量'])
    const review = workbook.getWorksheet('人工确认结果') as ExcelJS.Worksheet
    expect(cells(review, 2).slice(0, 8)).toEqual([1, 'R1,R2', '10K 0402', '已确认', 'C001', '贴片电阻', 'RC0402', '候选'])
    expect(cells(review, 5)[0]).toBe('导出时还有 5 行未处理，这是一份草稿结果。')
  })

  it('英文：表名、文件名、表头、状态、来源、时间与草稿说明都换成英文，位号、数量、物料这些数据不动', async () => {
    const workbook = await workbookOf({ reviewsByRow: reviews, openRows: 5, locale: 'en' })
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['BOM conversion result', 'Manual review results'])
    expect(uploadedName()).toBe('demo-BOM conversion result.xlsx')
    const legacy = workbook.getWorksheet('BOM conversion result') as ExcelJS.Worksheet
    expect(cells(legacy, 1).slice(0, 5)).toEqual(['No.', 'Customer', 'Customer code', 'Refdes', 'Qty'])
    expect(cells(legacy, 1)).toHaveLength(30)
    expect(cells(legacy, 2).slice(0, 5)).toEqual([1, 'ACME', 'BOM_No_Client_PN', 'R1,R2', ''])
    const review = workbook.getWorksheet('Manual review results') as ExcelJS.Worksheet
    expect(cells(review, 1)).toEqual(['No.', 'Refdes', 'Original description', 'Row status', 'Material code', 'Material name', 'Manufacturer part number', 'Source', 'Reviewed by', 'Reviewed at', 'Comment'])
    expect(cells(review, 2).slice(0, 8)).toEqual([1, 'R1,R2', '10K 0402', 'Confirmed', 'C001', '贴片电阻', 'RC0402', 'Candidate'])
    // 物料名称是物料库里的数据，不跟着导出语言变
    expect(cells(review, 3)[3]).toBe('Needs review')
    expect(cells(review, 5)[0]).toBe('5 rows were still open at export time; this is a draft result.')
  })

  it('候选行、标记行与无匹配行的取值按语言取；匹配依据摘要按语言重拼，认不出的原样保留', async () => {
    const zh = await workbookOf({ candidatesByRow: new Map([['r1', [pnCandidate, paramCandidate]]]) })
    const zhLegacy = zh.getWorksheet('BOM转化结果') as ExcelJS.Worksheet
    // 第 2 行是这一行的底行，第 3、4 行是「PN匹配结果」的标记行与候选，第 5、6 行是参数匹配的；第二行 BOM 行在第 7、8 行
    expect(cells(zhLegacy, 3)[8]).toBe('PN匹配结果')
    expect(cells(zhLegacy, 3)[14]).toBe('PN匹配结果')
    expect(cells(zhLegacy, 3)[16]).toBe('PN匹配结果：制造商 PN 精确匹配 RC0603')
    expect(cells(zhLegacy, 3)[19]).toBe('人工核对')
    expect(cells(zhLegacy, 5)[16]).toBe('非全关参相对精准匹配：2/3 个有效关参一致')
    expect(cells(zhLegacy, 4)[27]).toBe('L')
    expect(cells(zhLegacy, 4)[28]).toBe('暂无数据')
    expect(cells(zhLegacy, 8)[14]).toBe('本地无匹配料')

    const en = await workbookOf({ candidatesByRow: new Map([['r1', [pnCandidate, paramCandidate]]]), locale: 'en' })
    const enLegacy = en.getWorksheet('BOM conversion result') as ExcelJS.Worksheet
    expect(cells(enLegacy, 3)[8]).toBe('PN match result')
    expect(cells(enLegacy, 3)[16]).toBe('PN match result: manufacturer PN exact match RC0603')
    expect(cells(enLegacy, 3)[19]).toBe('Manual verification')
    expect(cells(enLegacy, 3)[20]).toBe('N/A')
    expect(cells(enLegacy, 5)[16]).toBe('Close match on some key parameters: 2 of 3 effective key parameters match')
    expect(cells(enLegacy, 4)[27]).toBe('L')
    expect(cells(enLegacy, 4)[28]).toBe('No data yet')
    expect(cells(enLegacy, 8)[14]).toBe('No match in the local library')
  })

  it('评分明细里出现了不认识的来源写法：那一段原样显示，不丢信息', async () => {
    const odd: ConversionCandidate = { material: 'm1', rank: 1, score: 70, matchSource: 'precise', scoreBreakdown: { legacyRule: '以设定关参档位的查询结果：容值 100nF' } }
    const workbook = await workbookOf({ candidatesByRow: new Map([['r1', [odd]]]), locale: 'en' })
    expect(cells(workbook.getWorksheet('BOM conversion result') as ExcelJS.Worksheet, 3)[14]).toBe('以设定关参档位的查询结果：容值 100nF')
  })

  // 日语的汉字是日语自己的写法，不查；其余四种语言里出现汉字就是有取值落回了中文
  it.each(LOCALES.filter((locale) => locale !== 'zh' && locale !== 'ja'))('%s：表名、表头与生成的取值里没有汉字', async (locale) => {
    const workbook = await workbookOf({ reviewsByRow: reviews, candidatesByRow: new Map([['r1', [pnCandidate]]]), openRows: 1, locale })
    const generated = [workbook.worksheets.map((sheet) => sheet.name).join(' '), cells(workbook.worksheets[1], 1).join(' '), cells(workbook.worksheets[1], 2).slice(0, 4).join(' '), cells(workbook.worksheets[1], 5).join(' ')]
    for (const text of generated) expect(HAN.test(text), `${locale}: ${text}`).toBe(false)
  })

  it('表名、表头与取值就是词典里那一种语言的说法', async () => {
    for (const locale of LOCALES) {
      const workbook = await workbookOf({ locale })
      expect(workbook.worksheets.map((sheet) => sheet.name), locale).toEqual([translate(locale, 'exp.conversionName'), translate(locale, 'exp.sheet.review')])
      expect(cells(workbook.worksheets[1], 1), locale).toEqual(['exp.col.no', 'field.refdes', 'exp.col.description', 'exp.col.rowStatus', 'exp.col.materialCode', 'exp.col.materialName', 'exp.col.mfrPartNumber', 'exp.col.source', 'exp.col.reviewer', 'exp.col.reviewedAt', 'exp.col.comment'].map((key) => translate(locale, key)))
    }
  })
})

describe('导出语言：匹配依据摘要', () => {
  it('按语言重拼，数值原样放回；认不出的段落原样保留；几段用当地写法的分号连接', () => {
    const summary = 'PN匹配结果：制造商 PN 精确匹配 RC0603；规则命中 贴片电阻'
    expect(reasonSummaryText(summary, 'zh')).toBe(summary)
    expect(reasonSummaryText(summary, 'en')).toBe('PN match result: manufacturer PN exact match RC0603; rule hit 贴片电阻')
    // 数值原样放回；认不出的段落原样保留。「几份里对上几份」写成括号，不随数量变单复数
    expect(reasonSummaryText('全关参绝对精准匹配：3/3 个关参一致；核心包以后新增的句式', 'en')).toBe('Exact match on all key parameters (3 of 3); 核心包以后新增的句式')
    expect(reasonSummaryText('', 'en')).toBe('')
    expect(reasonSummaryText(null, 'en')).toBe('')
  })
})

describe('导出语言：模板引擎与预置模板', () => {
  const preset = EXPORT_TEMPLATE_PRESETS[0]

  it('预置模板不传语言时是中文；英文时工作表名、表头、默认值与文件名都是英文', () => {
    const zh = evaluateExportTemplate(presetTemplate(preset, 'zh'), buildSamplePreviewInput('zh'), { sampleSource: 'mock' })
    expect(zh.sheets.map((sheet) => sheet.name)).toEqual(['ERP交付清单', '未匹配待处理', '转化汇总'])
    expect(zh.sheets[0]?.headers.slice(0, 3)).toEqual(['项次', '客户料号', '位号'])
    expect(zh.filename).toContain('_ERP交付_')

    const en = evaluateExportTemplate(presetTemplate(preset, 'en'), buildSamplePreviewInput('en'), { sampleSource: 'mock', locale: 'en' })
    expect(en.sheets.map((sheet) => sheet.name)).toEqual(['ERP delivery list', 'Unmatched, to process', 'Conversion summary'])
    expect(en.sheets[0]?.headers.slice(0, 3)).toEqual(['No.', 'Customer PN', 'Refdes'])
    expect(en.filename).toContain('_ERP-delivery_')
  })

  it('存下来的模板只有文字（不分语言）：导出时认出内置说法换成导出语言，使用者自己写的表名与表头原样保留', () => {
    const stored = {
      name: '交付表',
      fileNamePattern: '{customer}_{bomName}_ERP交付_{date}',
      sheets: [
        {
          id: 's1',
          name: 'ERP交付清单',
          rowMode: 'one_per_row' as const,
          excludeStatuses: ['ignored' as const],
          columns: [
            { id: 'c1', header: '项次', source: 'row.rowNo' as const },
            { id: 'c2', header: '我们自己起的列名', source: 'row.description' as const },
            { id: 'c3', header: '行状态', source: 'row.status' as const },
            { id: 'c4', header: '内部物料编码', source: 'resolved.materialCode' as const, defaultValue: '待加码' },
            { id: 'c5', header: '匹配来源', source: 'resolved.source' as const },
            { id: 'c6', header: '来源', source: 'review.action' as const },
          ],
        },
        { id: 's2', name: '我的备注页', rowMode: 'one_per_row' as const, columns: [{ id: 'd1', header: '备注', source: 'review.comment' as const }] },
      ],
    }
    // 不传语言：中文模板照原样，结论是中文
    const zh = evaluateExportTemplate(stored, buildSamplePreviewInput(), { sampleSource: 'mock' })
    expect(zh.sheets.map((sheet) => sheet.name)).toEqual(['ERP交付清单', '我的备注页'])
    expect(zh.sheets[0]?.headers).toEqual(['项次', '我们自己起的列名', '行状态', '内部物料编码', '匹配来源', '来源'])
    expect(zh.sheets[0]?.rows[0]?.slice(2)).toEqual(['已确认', '10100027170', '人工确认', '确认候选'])
    expect(zh.filename).toContain('_ERP交付_')

    const en = evaluateExportTemplate(stored, buildSamplePreviewInput('en'), { sampleSource: 'mock', locale: 'en' })
    expect(en.sheets.map((sheet) => sheet.name)).toEqual(['ERP delivery list', '我的备注页'])
    expect(en.sheets[0]?.headers).toEqual(['No.', '我们自己起的列名', 'Row status', 'Internal material code', 'Match source', 'Source'])
    expect(en.sheets[0]?.rows[0]?.slice(2)).toEqual(['Confirmed', '10100027170', 'Manually confirmed', 'Confirm candidate'])
    // 没有候选、没有结论的行：来源与默认值的英文说法；没有结论的动作留空
    expect(en.sheets[0]?.rows[2]?.slice(2)).toEqual(['Needs review', 'Code pending', 'Unmatched', ''])
    expect(en.filename).toContain('_ERP-delivery_')
  })

  it('汇总表的统计项与说明按语言取', () => {
    const zh = evaluateExportTemplate(presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh'), buildSamplePreviewInput(), { sampleSource: 'mock' })
    expect(zh.sheets[2]?.headers).toEqual(['统计项', '数值', '说明'])
    expect(zh.sheets[2]?.rows.map((row) => row[0])).toEqual(['客户名称', 'BOM 文件', '导出日期', 'BOM 总行数', '有候选行数', '已确认', '已匹配（待确认）', '待确认（无候选）', '已驳回', '已忽略', '综合匹配率'])
    const en = evaluateExportTemplate(presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'en'), buildSamplePreviewInput('en'), { sampleSource: 'mock', locale: 'en' })
    expect(en.sheets[2]?.headers).toEqual(['Item', 'Value', 'Note'])
    expect(en.sheets[2]?.rows.map((row) => row[0])).toEqual(['Customer name', 'BOM file', 'Export date', 'BOM rows', 'Rows with candidates', 'Confirmed', 'Matched (awaiting review)', 'Needs review (no candidate)', 'Rejected', 'Ignored', 'Overall match rate'])
  })

  it('设计器的示例数据按语言给：英文界面下描述、类别、原始列名与备注里没有汉字；不传语言时与原来相同', () => {
    const en = buildSamplePreviewInput('en')
    const texts = [en.customerName, ...en.rows.map((row) => `${row.description} ${Object.keys(row.rawData as object).join(' ')} ${Object.values(row.rawData as object).join(' ')} ${(row.normalizedData as { category?: string }).category ?? ''}`)]
    for (const text of texts) expect(HAN.test(text), text).toBe(false)
    expect(en.reviewsByRow?.get('sample-1')?.comment).toBe('Preferred part in stock')
    expect(en.candidatesByRow.get('sample-1')?.[0]?.reasonSummary).toBe('PN exact hit + package 0603 match')

    const zh = buildSamplePreviewInput()
    expect(zh.customerName).toBe('示例客户（演示）')
    expect(zh.rows[0]?.rawData).toEqual({ 单位: 'PCS', 客户物料等级: 'A', 备注: '常规阻容' })
  })
})
