import ExcelJS from 'exceljs'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applyImportSpec, materializeSpecValues, type ImportSpec } from '../../shared/importSpec'
import { bomImporter } from './index'
import { previewBomFile, probeWorkbook } from './preview'

// 上传前实时预览：探测 sheet 与表头、建议列映射，并且与 Worker 的正式解析同一口径
describe('BOM 上传前预览', () => {
  let dir = ''
  let file = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-preview-'))
    file = path.join(dir, 'demo.xlsx')
    const wb = new ExcelJS.Workbook()
    const cover = wb.addWorksheet('封面')
    cover.addRow(['项目 BOM 清单', '版本 A'])
    cover.addRow(['日期', '2026-12-02'])
    const ws = wb.addWorksheet('客户BOM')
    ws.addRow(['某某项目 物料清单'])
    ws.addRow(['序号', '位号', '数量', '客户物料号', '厂商料号', '规格描述', '贴装说明'])
    ws.addRow([1, 'R1,R2', 2, 'C-001', 'RC0603FR-0710KL', '10K 1% 0603', 'SMT'])
    ws.addRow([2, 'C1-C4', '', 'C-002', 'CL10B104KB8NNNC', '100nF 50V X7R', 'SMT'])
    ws.addRow([3, 'TP1', 1, 'C-003', '', '测试点', 'DNP'])
    ws.addRow(['合计', '', 7, '', '', '', ''])
    ws.addRow([4, 'R5', 1, 'C-004', '', '压接端子', 'SMT'])
    await wb.xlsx.writeFile(file)
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('探测：没有表头的 sheet 返回 null，有表头的给出表头行、列名、建议映射与数据行数', async () => {
    const { sheets } = await probeWorkbook(file)
    expect(sheets.map((s) => s.name)).toEqual(['封面', '客户BOM'])
    expect(sheets[0]).toMatchObject({ headerRow: null, headers: [], suggestedColumns: [], dataRowCount: 0 })
    expect(sheets[1].headerRow).toBe(2)
    expect(sheets[1].headers).toEqual(['序号', '位号', '数量', '客户物料号', '厂商料号', '规格描述', '贴装说明'])
    expect(sheets[1].dataRowCount).toBe(5)
    expect(sheets[1].suggestedColumns.map((c) => [c.target, c.sources[0]])).toEqual([
      ['manufacturerPN', '厂商料号'],
      ['customerPN', '客户物料号'],
      ['description', '规格描述'],
      ['refdes', '位号'],
      ['qty', '数量'],
    ])
  })

  it('预览与正式解析同一口径：没给规格时默认套用建议列映射（厂商料号 → 制造商 PN），关掉建议后与 Worker 的原始解析逐项一致', async () => {
    const preview = await previewBomFile(file, { limit: 30 })
    expect(preview.activeSheet).toBe('客户BOM')
    expect(preview.specSource).toBe('suggested')
    // 传只有 { version: 1 } 的空规格（设计器新建页的初始态）同样自动套用建议，不把「还没配」当成「不要映射」
    const withEmptySpec = await previewBomFile(file, { spec: { version: 1 }, limit: 30 })
    expect(withEmptySpec.specSource).toBe('suggested')
    expect(withEmptySpec.rows[0].manufacturerPN).toBe('RC0603FR-0710KL')
    expect(preview.totalParsed).toBe(5)
    expect(preview.totalSkipped).toBe(0)
    expect(preview.rows).toHaveLength(5)
    expect(preview.rows[0]).toMatchObject({ rowNo: 3, refdes: 'R1,R2', customerPN: 'C-001', manufacturerPN: 'RC0603FR-0710KL', qty: 2, package: '0603' })
    expect(preview.rows[0].raw['厂商料号']).toBe('RC0603FR-0710KL')

    // 关掉建议 = Worker 不带配置时的原始结果，逐项对照
    const raw = await previewBomFile(file, { limit: 30, useSuggestions: false })
    expect(raw.specSource).toBe('none')
    const workerParsed = await bomImporter.parse(file, { arrangement: '列' })
    const workerNormalized = bomImporter.normalize(workerParsed)
    expect(workerParsed).toHaveLength(raw.totalParsed)
    expect(workerNormalized.map((r) => [r.normalized.refdes, r.normalized.manufacturerPN ?? '', r.normalized.qty ?? null])).toEqual(
      raw.rows.map((r) => [r.refdes, r.manufacturerPN, r.qty]),
    )
    // 内置匹配器不认「厂商料号」：原始解析里制造商 PN 为空——这正是需要导入配置的地方
    expect(raw.rows[0].manufacturerPN).toBe('')
  })

  it('按规格预览：合计行与 DNP 行被跳过并指出规则，位号个数推出数量；与 Worker 的规格链路逐项一致', async () => {
    const spec: ImportSpec = {
      version: 1,
      rowFilters: [
        { id: 'skip-total', type: 'contains', sources: ['序号'], value: '合计' },
        { id: 'skip-dnp', type: 'dnp', sources: ['贴装说明'] },
      ],
      columns: [{ id: 'pn', target: 'manufacturerPN', sources: ['厂商料号'] }],
      derivedFields: [{ id: 'qty', type: 'refdes_count', target: 'qty', source: '位号' }],
    }
    const preview = await previewBomFile(file, { spec, limit: 30 })
    expect(preview.specSource).toBe('explicit')
    expect(preview.totalParsed).toBe(5)
    expect(preview.totalSkipped).toBe(2)
    expect(preview.totalAfterFilter).toBe(3)
    // 文件里的顺序：第 5 行 TP1（DNP）、第 6 行合计
    expect(preview.skippedRows).toEqual([
      { rowNo: 5, filterId: 'skip-dnp' },
      { rowNo: 6, filterId: 'skip-total' },
    ])
    expect(preview.rows.map((r) => r.refdes)).toEqual(['R1,R2', 'C1-C4', 'R5'])
    // 位号个数推出的数量：R1,R2 → 2，C1-C4 → 4（区间展开）
    expect(preview.rows.map((r) => r.qty)).toEqual([2, 4, 1])
    expect(preview.warnings).toEqual([])

    // 与 Worker 的链路（parse → applyImportSpec → materialize → normalize）逐项对照
    const parsed = await bomImporter.parse(file, { arrangement: '列' })
    const applied = applyImportSpec(parsed, spec)
    const workerNormalized = bomImporter.normalize(materializeSpecValues(applied.records))
    expect(workerNormalized.map((r) => [r.normalized.refdes, r.normalized.qty])).toEqual(preview.rows.map((r) => [r.refdes, r.qty]))
  })

  it('规格指定 sheet 名称或正则时按规格选；不存在的 sheet 名报可读错误；坏正则在警告里而不是抛错', async () => {
    const byName = await previewBomFile(file, { spec: { version: 1, sheet: { name: '封面' } } })
    // 封面没有表头：parse 得到 0 行，预览照常返回空而不是报错
    expect(byName.activeSheet).toBe('封面')
    expect(byName.totalParsed).toBe(0)
    expect(byName.rows).toEqual([])

    const byPattern = await previewBomFile(file, { spec: { version: 1, sheet: { pattern: '^客户' } } })
    expect(byPattern.activeSheet).toBe('客户BOM')
    expect(byPattern.totalParsed).toBe(5)

    const badPattern = await previewBomFile(file, { spec: { version: 1, sheet: { pattern: '(' } } })
    expect(badPattern.activeSheet).toBe('客户BOM')

    // 不存在的 sheet 名：原因是写给调用方看的，带着 422（应用的路由据此回原因，不按意外错误处理）
    await expect(previewBomFile(file, { spec: { version: 1, sheet: { name: '不存在的表' } } })).rejects.toMatchObject({
      message: expect.stringContaining('导入配置指定的工作表不存在：不存在的表'),
      status: 422,
    })
  })

  it('文件里没有工作表：报带 422 的可读错误', async () => {
    const empty = path.join(dir, `empty-${Date.now()}.xlsx`)
    await writeFile(empty, await new ExcelJS.Workbook().xlsx.writeBuffer())
    await expect(previewBomFile(empty)).rejects.toMatchObject({ message: expect.stringContaining('文件里没有工作表'), status: 422 })
  })
})
