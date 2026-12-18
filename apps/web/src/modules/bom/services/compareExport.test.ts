import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { translate } from '@/i18n/dictionaries'

import { createBomCompareWorkbook } from './compareExport'
import type { BomCompareReport, BomCompareRow, BomMaterialDiffEntry, BomVersionRef } from './versionDiff'

// BOM 换版对比的 Excel（清单第 187 节）：差异汇总、物料汇总、逐行差异三张表；表名、表头与写进去的叫法按导出语言走，数字还是数字

const say = (locale: 'zh' | 'en' | 'de', key: string) => translate(locale, key)

const ref = (id: string, versionLabel: string): BomVersionRef => ({
  id,
  versionLabel,
  customerId: 'c1',
  customerName: 'ACME',
  projectId: '',
  projectName: '',
  parseStatus: 'completed',
  rowCount: 4,
  createdAt: '2026-12-01T08:00:00.000Z',
})

const side = (qty: number | null, rowNos: number[], refdes: string, source: 'review' | 'auto' | '' = 'review') => ({
  qty,
  incompleteQty: qty === null,
  rowCount: rowNos.length,
  rowNos,
  refdes: refdes.split(' ').filter(Boolean),
  source,
  decidedRows: source === 'review' ? rowNos.length : 0,
})

const row = (rowId: string, rowNo: number, patch: Partial<BomCompareRow['base']> = {}): NonNullable<BomCompareRow['base']> => ({
  rowId,
  rowNo,
  refdes: 'R1',
  customerPartNumber: '',
  manufacturerPN: 'PN-A',
  description: '贴片电阻 10k',
  packageRaw: '0603',
  qty: 2,
  layer: 'top',
  currentStatus: 'matched',
  review: null,
  ...patch,
})

const buildReport = (): BomCompareReport => ({
  base: ref('b1', 'OLD'),
  target: ref('t1', 'NEW'),
  summary: { baseRowCount: 4, targetRowCount: 4, unchanged: 1, refdesMoved: 0, changed: 1, added: 1, removed: 1, carryEligibleUnchanged: 1, carryEligibleMoved: 0 },
  rows: [
    {
      kind: 'unchanged',
      base: row('b1', 1, { currentStatus: 'confirmed', review: { action: 'confirm_candidate', selectedMaterialId: 'm1', selectedMaterialCode: 'M-100', selectedMaterialName: '贴片电阻 10k', comment: '', reviewedAt: '' } }),
      target: row('t1', 1),
      changes: [],
      addedRefdes: [],
      removedRefdes: [],
      canCarryOver: true,
      canCarryOverIfMoved: false,
      layerNos: [1],
    },
    { kind: 'changed', base: row('b2', 2, { refdes: 'R2', manufacturerPN: 'PN-A' }), target: row('t2', 2, { refdes: 'R2', manufacturerPN: 'PN-B' }), changes: [{ field: 'manufacturerPN', before: 'PN-A', after: 'PN-B' }], addedRefdes: [], removedRefdes: [], canCarryOver: false, canCarryOverIfMoved: false, layerNos: [1] },
    { kind: 'added', base: null, target: row('t3', 3, { refdes: 'L1', manufacturerPN: '=SUM(A1)', description: '电感' }), changes: [], addedRefdes: ['L1'], removedRefdes: [], canCarryOver: false, canCarryOverIfMoved: false, layerNos: [1] },
    { kind: 'removed', base: row('b3', 3, { refdes: 'R3' }), target: null, changes: [], addedRefdes: [], removedRefdes: ['R3'], canCarryOver: false, canCarryOverIfMoved: false, layerNos: [1] },
  ],
  materials: {
    summary: { baseMaterials: 2, targetMaterials: 2, added: 1, removed: 0, qtyIncreased: 1, qtyDecreased: 0, refdesChanged: 0, unchanged: 1, swaps: 1 },
    entries: [
      {
        key: 'mpn:PN-B',
        matched: false,
        materialCode: '',
        materialName: '',
        manufacturerPN: '=SUM(A1)',
        customerPartNumber: '',
        description: '电感',
        packageRaw: '0603',
        base: null,
        target: side(2, [2, 3], 'R2 L1', 'auto'),
        qtyDelta: null,
        kind: 'added',
        addedRefdes: ['L1', 'R2'],
        removedRefdes: [],
        replaces: [{ key: 'mat:M-100', code: 'M-100', name: '贴片电阻 10k', manufacturerPN: 'PN-A', refdes: 'R2', rowNos: [2] }],
        replacedBy: [],
      },
      {
        key: 'mat:M-100',
        matched: true,
        materialCode: 'M-100',
        materialName: '贴片电阻 10k',
        manufacturerPN: 'PN-A',
        customerPartNumber: 'CP-1',
        description: '贴片电阻 10k',
        packageRaw: '0603',
        base: side(4, [1, 2], 'R1 R2'),
        target: side(4, [1], 'R1', 'auto'),
        qtyDelta: 0,
        kind: 'unchanged',
        addedRefdes: [],
        removedRefdes: ['R2'],
        replaces: [],
        replacedBy: [{ key: 'mpn:PN-B', code: '', name: '', manufacturerPN: '=SUM(A1)', refdes: 'R2', rowNos: [2] }],
      } as BomMaterialDiffEntry,
    ],
  },
})

const load = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}

describe('BOM 换版对比的 Excel', () => {
  it('中文：三张表的名字、汇总表的信息与计数、物料汇总的行', async () => {
    const { buffer, filename } = await createBomCompareWorkbook({ report: buildReport(), customerName: 'ACME' })
    const workbook = await load(buffer)

    expect(filename).toBe('BOM对比-OLD-NEW.xlsx')
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['差异汇总', '物料汇总', '逐行差异'])
    const summary = workbook.getWorksheet('差异汇总')!
    expect(summary.getCell('A1').value).toBe('客户')
    expect(summary.getCell('B1').value).toBe('ACME')
    expect(summary.getCell('A2').value).toBe('基准版本（旧版）')
    expect(String(summary.getCell('B2').value)).toContain('OLD · 2026')
    expect(summary.getCell('B4').value).toBeTruthy()
    // 第一张计数表（逐行）与第二张计数表（物料）各 6、7 行
    const labels = Array.from({ length: summary.rowCount }, (_, index) => String(summary.getRow(index + 1).getCell(1).value ?? ''))
    expect(labels).toEqual(
      expect.arrayContaining(['项目', '未变化', '位号移动', '变更', '新增', '删除', '可沿用结论', '新增物料', '删掉的物料', '用量增加', '用量减少', '位号变化', '没变', '换料（对）']),
    )
    const countOf = (label: string) => {
      for (let index = 1; index <= summary.rowCount; index += 1) if (summary.getRow(index).getCell(1).value === label) return summary.getRow(index).getCell(2).value
      throw new Error(`汇总里没有「${label}」`)
    }
    expect(countOf('变更')).toBe(1)
    expect(countOf('换料（对）')).toBe(1)

    const materials = workbook.getWorksheet('物料汇总')!
    const header = Array.from({ length: 19 }, (_, index) => String(materials.getRow(1).getCell(index + 1).value))
    expect(header.slice(0, 10)).toEqual(['差异类型', '物料编码', '物料名称', '原厂料号', '客户料号', '描述', '封装', '旧版用量', '新版用量', '增减'])
    expect(materials.rowCount).toBe(3)
    // 第一行是没对上物料的那一组：物料编码写「没对上物料」，以 = 开头的料号前加了一个撇号，免得被 Excel 当成公式
    expect(materials.getRow(2).getCell(1).value).toBe('新增物料')
    expect(materials.getRow(2).getCell(2).value).toBe('没对上物料')
    expect(materials.getRow(2).getCell(4).value).toBe("'=SUM(A1)")
    expect(materials.getRow(2).getCell(9).value).toBe(2)
    // 新增的物料没有旧版用量：增减留空，不写 0
    expect(materials.getRow(2).getCell(10).value).toBe('')
    expect(materials.getRow(2).getCell(17).value).toBe('M-100 贴片电阻 10k (R2)')
    expect(materials.getRow(3).getCell(2).value).toBe('M-100')
    expect(materials.getRow(3).getCell(8).value).toBe(4)
    expect(materials.getRow(3).getCell(10).value).toBe(0)
    expect(materials.getRow(3).getCell(14).value).toBe('R2')
    expect(materials.getRow(3).getCell(19).value).toBe('人工确认')
  })

  it('英文与德文：表名、表头与状态叫法跟着导出语言走', async () => {
    const en = await load((await createBomCompareWorkbook({ report: buildReport(), customerName: 'ACME', locale: 'en' })).buffer)
    expect(en.worksheets.map((sheet) => sheet.name)).toEqual(['Summary', 'By material', 'Row by row'])
    const rows = en.getWorksheet('Row by row')!
    const header = Array.from({ length: 21 }, (_, index) => String(rows.getRow(1).getCell(index + 1).value))
    expect(header.slice(0, 8)).toEqual([
      say('en', 'cmp.col.kind'),
      say('en', 'cmp.export.baseRows'),
      say('en', 'cmp.export.targetRows'),
      'Base Refdes',
      'Target Refdes',
      'Base Manufacturer PN',
      'Target Manufacturer PN',
      'Base Customer PN',
    ])
    expect(rows.rowCount).toBe(5)
    // 旧版的人工结论：结论的叫法 · 选中的物料
    expect(rows.getRow(2).getCell(1).value).toBe(say('en', 'cmp.kind.unchanged'))
    expect(rows.getRow(2).getCell(19).value).toBe(`${say('en', 'status.confirm_candidate')} · M-100`)
    expect(rows.getRow(2).getCell(20).value).toBe(say('en', 'status.matched'))
    expect(rows.getRow(2).getCell(21).value).toBe(say('en', 'cmp.kpi.carryable'))
    expect(rows.getRow(3).getCell(1).value).toBe(say('en', 'cmp.kind.changed'))
    expect(rows.getRow(3).getCell(18).value).toBe(`${say('en', 'cmp.field.manufacturerPN')}: PN-A → PN-B`)
    expect(rows.getRow(3).getCell(19).value).toBe('')
    expect(rows.getRow(4).getCell(1).value).toBe(say('en', 'cmp.kind.added'))
    expect(rows.getRow(4).getCell(2).value).toBe('')
    expect(rows.getRow(4).getCell(4).value).toBe('—')
    expect(rows.getRow(4).getCell(7).value).toBe("'=SUM(A1)")
    expect(rows.getRow(4).getCell(18).value).toBe('')
    expect(rows.getRow(5).getCell(1).value).toBe(say('en', 'cmp.kind.removed'))
    expect(rows.getRow(5).getCell(20).value).toBe('')
    expect(rows.getRow(5).getCell(21).value).toBe('')

    // 版本标签默认是上传的文件名：文件名里去掉表格的扩展名，不能用的字符换成下划线
    const { buffer, filename } = await createBomCompareWorkbook({ report: { ...buildReport(), base: { ...ref('b1', 'A/B:OLD?.XLSX') } }, customerName: 'ACME', locale: 'de' })
    expect(filename).toBe('BOM-Vergleich-A_B_OLD_-NEW.xlsx')
    const de = await load(buffer)
    expect(de.worksheets.map((sheet) => sheet.name)).toEqual(['Zusammenfassung', 'Nach Material', 'Zeilenweise'])
    expect(de.getWorksheet('Zeilenweise')!.getRow(2).getCell(1).value).toBe(say('de', 'cmp.kind.unchanged'))
  })
})
