import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { normalize, parse, probe, validate } from './index'

describe('materials importer', () => {
  it('normalizes legacy chinese headers and builds dedupe keys', () => {
    const [record] = normalize([
      {
        rowNo: 2,
        raw: {
          物料编号: '10100001712',
          '物料名称(第二页)': '厚膜贴片电阻器',
          '物料组(第三页)': '厚膜贴片电阻器:1001',
          '制造厂名称(第二页)': 'WALSIN',
          制造商零件编号: 'WR08X3301FTL',
          封装: '0805',
          生命周期阶段: '批量',
        },
      },
    ])

    expect(record.normalized).toMatchObject({
      // 工作簿的纯数字原编号换成 AB 编号，原文留在 sourceMaterialCode，去重键仍是原文
      materialCode: 'AB10100001712',
      sourceMaterialCode: '10100001712',
      normalizedName: '厚膜贴片电阻器',
      manufacturerPN: 'WR08X3301FTL',
      lifecycleStatus: '批量',
    })
    expect(record.dedupeKey).toBe('10100001712')
    expect(record.validationErrors).toHaveLength(0)
  })

  it('converts legacy codes to AB codes and keeps the original in sourceMaterialCode', () => {
    const records = normalize([
      { rowNo: 2, raw: { 物料编号: '1712', '物料名称(第二页)': '短编号补零' } },
      { rowNo: 3, raw: { 物料编号: 'ab90000000001', '物料名称(第二页)': '已是 AB 编号' } },
    ])
    expect(records[0].normalized.materialCode).toBe('AB00000001712')
    expect(records[0].normalized.sourceMaterialCode).toBe('1712')
    expect(records[1].normalized.materialCode).toBe('AB90000000001')
    expect(records[1].normalized.sourceMaterialCode).toBe('ab90000000001')
    // 规则给不出的原文（带字母）：导入器是纯函数、查不了库，materialCode 留空，按「缺少物料编码」拦下
    const lettered = validate(normalize([{ rowNo: 4, raw: { 物料编号: 'M-001', '物料名称(第二页)': '带字母' } }]))
    expect(lettered[0].normalized.materialCode).toBe('')
    expect(lettered[0].normalized.sourceMaterialCode).toBe('M-001')
    expect(lettered[0].validationErrors).toContainEqual({ rowNo: 4, field: 'materialCode', message: '缺少物料编码' })
  })

  it('reads the three processing-fee columns: installation, fee code (raw + key) and total cost', () => {
    const records = normalize([
      {
        rowNo: 2,
        raw: {
          物料编号: '1712',
          '物料名称(第二页)': '贴片电阻',
          封装: '0805',
          '安装方式(第二页)': ' 贴片 ',
          '加工费用代码(第二页)': ' smt_0805 ',
          总成本: 0.45,
        },
      },
      {
        rowNo: 3,
        raw: {
          物料编号: 'M-002',
          '物料名称(第二页)': '机插二极管',
          封装: 'SOT-23',
          '安装方式(第二页)': '机插',
          '加工费用代码(第二页)': '-',
          总成本: '12.5',
        },
      },
      { rowNo: 4, raw: { 物料编号: 'M-003', '物料名称(第二页)': '没有这几列' } },
      { rowNo: 5, raw: { 物料编号: 'M-004', '物料名称(第二页)': '坏值', 总成本: '0.45元' } },
      { rowNo: 6, raw: { 物料编号: 'M-005', '物料名称(第二页)': '千分位文本', 总成本: '1,234.56' } },
    ])

    // 工序类别由安装方式归一（六个类别之一或 unknown），封装族与代码键都用 @autobom/core 的同一份归一
    expect(records.map((record) => record.normalized.processCategory)).toEqual(['smt', 'mi', 'unknown', 'unknown', 'unknown'])
    expect(records.map((record) => record.normalized.packageFamily)).toEqual(['0805', 'SOT', '', '', ''])
    // 原文去首尾空白后原样保留；全是分隔符的格子归一后是空串；没有这列是空串
    expect(records.map((record) => record.normalized.processingFeeCode)).toEqual([
      { raw: 'smt_0805', key: 'SMT-0805' },
      { raw: '-', key: '' },
      { raw: '', key: '' },
      { raw: '', key: '' },
      { raw: '', key: '' },
    ])
    // 总成本：数字与数字文字留原值（千分位逗号的文本格去掉逗号收下），带字的写法与空格子是 null
    expect(records.map((record) => record.normalized.libraryTotalCost)).toEqual([0.45, 12.5, null, null, 1234.56])
    // 表头候选用 shared 的同一份：工作簿第二页没有「(第二页)」后缀的列名也认得出（与存量回填的键一致）
    const suffixless = normalize([
      { rowNo: 2, raw: { 物料编号: 'M-006', '物料名称(第二页)': '无后缀列名', 安装方式: '贴片', 加工费用代码: ' smt_0603 ' } },
    ])
    expect(suffixless[0].normalized).toMatchObject({ processCategory: 'smt', processingFeeCode: { raw: 'smt_0603', key: 'SMT-0603' } })
    // 安装方式原文进归一化载荷（不落物料表）
    expect(records[0].normalized.installation).toBe('贴片')
    expect(records[2].normalized.installation).toBeUndefined()
  })

  it('parses the first worksheet with header on row 1', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-materials-test-'))
    const filePath = path.join(tempDir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('物料库')
      worksheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号'])
      worksheet.addRow(['M-001', '贴片电阻', 'RC0603FR-071KL'])
      await workbook.xlsx.writeFile(filePath)

      const records = await parse(filePath)
      expect(records).toHaveLength(1)
      expect(records[0].raw).toMatchObject({ 物料编号: 'M-001', 制造商零件编号: 'RC0603FR-071KL' })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('rejects unsupported workbook extensions in probe', async () => {
    const result = await probe('materials.xls')
    expect(result.matched).toBe(false)
    expect(result.reason).toContain('不支持')
  })
})
