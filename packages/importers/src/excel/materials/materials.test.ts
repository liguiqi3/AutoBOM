import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { normalize, parse, probe } from './index'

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
      materialCode: '10100001712',
      normalizedName: '厚膜贴片电阻器',
      manufacturerPN: 'WR08X3301FTL',
      lifecycleStatus: '批量',
    })
    expect(record.dedupeKey).toBe('10100001712')
    expect(record.validationErrors).toHaveLength(0)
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
