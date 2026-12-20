import ExcelJS from 'exceljs'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { createBomConversionExport, type ConversionReview } from './conversionExport'

import { putObject } from '@/lib/storage/objectStorage'

vi.mock('@/lib/storage/objectStorage', () => ({
  putObject: vi.fn(async () => ({ filename: 'stored.xlsx', size: 128, sha256: 'abc', storageKey: 'export/stored.xlsx', bucket: 'autobom' })),
}))

// 导出工作簿（阶段 3-3）：原有的「BOM转化结果」页版式不动，新增「人工确认结果」页
const material = { id: 'm1', materialCode: 'C001', normalizedName: '贴片电阻', manufacturerPN: 'RC0402' }
const payload = {
  findByID: vi.fn(async ({ id }: { id: string }) => (id === 'm1' ? material : {})),
  find: vi.fn(async () => ({ docs: [] })),
  create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'stored-1', originalFilename: data.originalFilename })),
} as unknown as Payload

const rows = [
  { id: 'r1', rowNo: 1, description: '10K 0402', refdes: 'R1,R2', currentStatus: 'confirmed' },
  { id: 'r2', rowNo: 2, description: '100nF', refdes: 'C1', currentStatus: 'confirmed' },
  { id: 'r3', rowNo: 3, description: 'MCU', refdes: 'U1', currentStatus: 'needs_review' },
]

const workbookOf = async (input: Partial<Parameters<typeof createBomConversionExport>[1]>) => {
  const stored = await createBomConversionExport(payload, {
    bomFile: { id: 'bom-1', versionLabel: 'demo.xlsx' },
    rows,
    candidatesByRow: new Map(),
    customerName: 'Everfield',
    ...input,
  })
  expect(stored.id).toBe('stored-1')
  const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
  if (!buffer) throw new Error('导出没有写出文件内容')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}

const cells = (sheet: ExcelJS.Worksheet, rowNumber: number) => {
  const values = sheet.getRow(rowNumber).values as unknown[]
  // ExcelJS 的 values 前面有一个占位的空位
  return values.slice(1)
}

describe('BOM 转化结果的导出', () => {
  it('第二页「人工确认结果」：每行的结论、确认的物料、来源、确认人与时间；没有结论的行只列状态', async () => {
    const reviews = new Map<string, ConversionReview>([
      ['r1', { action: 'confirm_candidate', comment: '', reviewedAt: '2026-11-29T08:30:00.000Z', material, reviewer: 'engineer' }],
      ['r2', { action: 'manual_bind', comment: '库里没有，先手工指定', reviewedAt: '2026-11-29T08:31:00.000Z', material, reviewer: 'engineer' }],
    ])
    const workbook = await workbookOf({ reviewsByRow: reviews })
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['BOM转化结果', '人工确认结果'])
    const sheet = workbook.getWorksheet('人工确认结果') as ExcelJS.Worksheet
    expect(cells(sheet, 1)).toEqual(['序号', '位号', '原始描述', '行状态', '物料编号', '物料名称', '制造商零件编号', '来源', '确认人', '确认时间', '备注'])
    expect(cells(sheet, 2)).toEqual([1, 'R1,R2', '10K 0402', '已确认', 'C001', '贴片电阻', 'RC0402', '候选', 'engineer', expect.stringContaining('2026'), ''])
    expect(cells(sheet, 3)).toEqual([2, 'C1', '100nF', '已确认', 'C001', '贴片电阻', 'RC0402', '手工绑定', 'engineer', expect.stringContaining('2026'), '库里没有，先手工指定'])
    expect(cells(sheet, 4)).toEqual([3, 'U1', 'MCU', '待确认', '', '', '', '', '', '', ''])
    // 没有待处理行：页尾没有草稿说明
    expect(sheet.rowCount).toBe(4)
  })

  it('还有待处理行时是一份草稿：页尾注明还有多少行未处理；运行统计与审计里带着这个数（由调用方记录）', async () => {
    const workbook = await workbookOf({ openRows: 5 })
    const sheet = workbook.getWorksheet('人工确认结果') as ExcelJS.Worksheet
    expect(sheet.rowCount).toBe(6)
    expect(cells(sheet, 6)[0]).toBe('导出时还有 5 行未处理，这是一份草稿结果。')
  })

  it('原来的那一页不动：仍是 BOM转化结果，表头与原来一样', async () => {
    const workbook = await workbookOf({})
    const sheet = workbook.getWorksheet('BOM转化结果') as ExcelJS.Worksheet
    expect(cells(sheet, 1)).toHaveLength(30)
    expect(cells(sheet, 1).slice(0, 4)).toEqual(['序号', '客户名', '客户编码', '位号'])
    // 没有候选的行照旧给出「本地无匹配料」
    expect(cells(sheet, 3)[14]).toBe('本地无匹配料')
  })

  it('加工费与成本两列（第 197 节 A 路）：「总成本」写物料库的原值、「加工费用代码」写字段上的原文；不再写候选名次', async () => {
    const findByID = vi.fn(async ({ id }: { id: string }) =>
      id === 'm1' ? { ...material, processingFeeCode: { raw: 'SMT-0402', key: 'SMT-0402' }, libraryTotalCost: 0.45 } : {},
    )
    // 参数 JSON 里留着升级前的旧值：字段上有值时以字段为准（回填之后），JSON 不再回写
    const find = vi.fn(async () => ({ docs: [{ extraParameters: { '总成本': '9.99', '加工费用代码(第二页)': 'OLD-CODE' } }] }))
    const payloadWithFees = {
      findByID,
      find,
      create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'stored-1', originalFilename: data.originalFilename })),
    } as unknown as Payload
    await createBomConversionExport(payloadWithFees, {
      bomFile: { id: 'bom-1', versionLabel: 'demo.xlsx' },
      rows: rows.slice(0, 1),
      // 名次故意给 3：总成本一列写的必须是物料库的原值，不是候选名次（名次写进总成本是修掉的老毛病）
      candidatesByRow: new Map([['r1', [{ material: 'm1', rank: 3, score: 1, matchSource: 'pn' }]]]),
      customerName: 'Everfield',
    })
    const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
    if (!buffer) throw new Error('导出没有写出文件内容')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.getWorksheet('BOM转化结果') as ExcelJS.Worksheet
    // 行 2 是基础行，行 3 是来源标记行，行 4 是候选行
    expect(cells(sheet, 4)[14]).toBe('C001')
    expect(cells(sheet, 4)[22]).toBe(0.45)
    expect(cells(sheet, 4)[25]).toBe('SMT-0402')
  })

  it('升级窗口的退路（评审 P2-5）：存量行还没回填（新字段为空）时两列退回读参数 JSON；两边都没有时留空', async () => {
    const findByID = vi.fn(async ({ id }: { id: string }) => (id === 'm1' ? material : {}))
    // 后面两次 mockImplementation 换的参数 JSON 形状不同（旧列名、没有 JSON），替身类型放宽成记录
    const find = vi.fn(async (): Promise<{ docs: { extraParameters: Record<string, string> }[] }> => ({
      docs: [{ extraParameters: { '总成本': '9.99', '加工费用代码(第二页)': 'OLD-CODE' } }],
    }))
    const payloadWithFees = {
      findByID,
      find,
      create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'stored-1', originalFilename: data.originalFilename })),
    } as unknown as Payload
    const run = async () => {
      await createBomConversionExport(payloadWithFees, {
        bomFile: { id: 'bom-1', versionLabel: 'demo.xlsx' },
        rows: rows.slice(0, 1),
        candidatesByRow: new Map([['r1', [{ material: 'm1', rank: 1, score: 1, matchSource: 'pn' }]]]),
        customerName: 'Everfield',
      })
      const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
      if (!buffer) throw new Error('导出没有写出文件内容')
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(buffer)
      const sheet = workbook.getWorksheet('BOM转化结果') as ExcelJS.Worksheet
      return { totalCost: cells(sheet, 4)[22], processingCode: cells(sheet, 4)[25] }
    }

    // 存量行的新字段还是空：旧行为读参数 JSON（列名候选与读取器、回填同一份，带不带「(第二页)」后缀都认）
    expect(await run()).toEqual({ totalCost: '9.99', processingCode: 'OLD-CODE' })
    find.mockImplementation(async () => ({ docs: [{ extraParameters: { '加工费用代码': 'LEGACY-CODE' } }] }))
    expect(await run()).toEqual({ totalCost: '', processingCode: 'LEGACY-CODE' })
    // 参数 JSON 里也没有：留空
    find.mockImplementation(async () => ({ docs: [] }))
    expect(await run()).toEqual({ totalCost: '', processingCode: '' })
  })
})
