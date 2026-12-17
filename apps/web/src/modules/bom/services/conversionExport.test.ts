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
})
