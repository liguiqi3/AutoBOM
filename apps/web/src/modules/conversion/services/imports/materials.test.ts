import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import ExcelJS from 'exceljs'
import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { insertMaterialStagingRows, readMaterialSource, upsertMaterialsWithParams } from './materials'

describe('快速物料导入暂存', () => {
  it('保留原始行、无效行及重复行，并只提交有效唯一物料', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-material-staging-'))
    const file = path.join(dir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('物料库')
      sheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号'])
      sheet.addRow(['M-001', '贴片电阻', 'PN-A'])
      sheet.addRow(['M-001', '重复物料', 'PN-B'])
      sheet.addRow(['M-002', '', 'PN-C'])
      sheet.addRow(['', '缺少编码', 'PN-D'])
      await workbook.xlsx.writeFile(file)

      const { records, staging } = await readMaterialSource(file)
      expect(records).toHaveLength(1)
      expect(records[0].materialCode).toBe('M-001')
      expect(staging.map((row) => row.validationStatus)).toEqual(['valid', 'skipped', 'invalid', 'invalid'])
      expect(staging[0].rawPayload).toMatchObject({ 物料编号: 'M-001', 制造商零件编号: 'PN-A' })
      expect(staging[2].validationErrors[0].message).toContain('物料名称为空')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('暂存批量插入保留来源任务、源文件和行号', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const client = { query } as unknown as Client
    await insertMaterialStagingRows(client, [{
      rowNo: 7,
      rawPayload: { 物料编号: 'M-007' },
      normalizedPayload: { materialCode: 'M-007' },
      validationStatus: 'valid',
      validationErrors: [],
      dedupeKey: 'M-007',
    }], 'job-id', 'file-id')

    expect(query).toHaveBeenCalledOnce()
    expect(query.mock.calls[0][0]).toContain('insert into staging_material_records')
    expect(query.mock.calls[0][1].slice(0, 3)).toEqual(['job-id', 'file-id', 7])
  })

  it('整份导入直接写参数表时自己补上封装键（不经过集合的钩子），封装原文照旧保留', async () => {
    const record = (materialCode: string, pack?: string) => ({
      materialCode,
      normalizedName: `${materialCode} 的名称`,
      lifecycleStatus: 'active' as const,
      parameters: { category: '稳压二极管', package: pack, voltage: '5.6000VDC', extraParameters: {} },
    })
    const records = [record('M-001', 'SOD-323'), record('M-002', ' sod323 '), record('M-003'), record('M-004', '0603_06')]
    const calls: Array<{ sql: string; values: unknown[] }> = []
    const query = vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ sql: text, values: values ?? [] })
      if (/insert into materials/i.test(text)) return { rows: records.map((item, index) => ({ id: `id-${index + 1}`, material_code: item.materialCode })) }
      return { rows: [] }
    })
    const client = { query } as unknown as Client

    const ids = await upsertMaterialsWithParams(client, records, 'job-id')

    expect(ids.size).toBe(4)
    const insert = calls.find((call) => /insert into material_parameters/i.test(call.sql))
    expect(insert?.sql).toContain('material_id, category, package, package_key, capacitance')
    // 每条参数记录 11 个值：物料、分类、封装、封装键、容量、阻值、公差、电压、功率、电感、温度；扩展参数在第 12 个
    expect(insert?.values).toHaveLength(4 * 12)
    const keys = insert?.values.filter((_, index) => index % 12 === 3)
    expect(keys).toEqual(['SOD323', 'SOD323', '', '0603'])
    const packages = insert?.values.filter((_, index) => index % 12 === 2)
    expect(packages).toEqual(['SOD-323', ' sod323 ', undefined, '0603_06'])
  })
})
