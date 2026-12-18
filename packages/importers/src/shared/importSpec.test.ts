import ExcelJS from 'exceljs'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bomImporter } from '../excel/bom'
import {
  applyImportSpec,
  countRefdes,
  emptyImportSpec,
  importSpecSchema,
  isEmptyImportSpec,
  legacyProfileToSpec,
  materializeSpecValues,
  matchRowFilter,
  resolveColumnMapping,
  suggestColumnsFromHeaders,
  verdictOfRow,
  type ImportSpec,
} from './importSpec'

// 结构化导入规格（v0.18.0）：行过滤、列映射、推导字段、旧写法兼容，以及与 bomImporter 链路新旧口径的等价性
const row = (values: Record<string, unknown>, rowNo = 1) => ({ rowNo, raw: values })

describe('结构化导入规格', () => {
  let dir = ''
  let file = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-spec-'))
    file = path.join(dir, 'bom.xlsx')
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('客户BOM')
    ws.addRow(['序号', '位号', '数量', '客户物料号', '厂商料号', '规格描述', '贴装说明', '备注'])
    ws.addRow([1, 'R1,R2', 2, 'C-001', 'RC0603FR-0710KL', '10K 1% 0603', 'SMT', ''])
    ws.addRow([2, 'C1-C4', '', 'C-002', 'CL10B104KB8NNNC', '100nF 50V X7R', 'SMT', ''])
    ws.addRow([3, 'TP1', 1, 'C-003', '', '测试点', 'DNP', '不贴'])
    ws.addRow(['合计', '', 3, '', '', '', '', ''])
    ws.addRow([4, 'R5', 1, 'C-004', '', '压接端子', '不装', ''])
    await wb.xlsx.writeFile(file)
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('行过滤：空列、关键字、正则、DNP 各自命中；内部键不参与空判断；返回命中的规则 ID', () => {
    const filters: ImportSpec['rowFilters'] = [
      { id: 'f-empty', type: 'empty_columns', sources: ['厂商料号', '规格描述'] },
      { id: 'f-total', type: 'contains', sources: ['序号'], value: '合计|小计|total' },
      { id: 'f-dnp', type: 'dnp', sources: ['贴装说明', '备注'] },
      { id: 'f-re', type: 'regex', sources: ['规格描述'], value: '^nc\\b' },
    ]
    expect(verdictOfRow({ 序号: '合计' }, filters)).toEqual({ skip: true, filterId: 'f-total' })
    // 「空列」规则只在来源列至少出现一个时生效：只有序号的那一行不该被它误伤，哪怕它排在关键字规则前面
    expect(matchRowFilter({ 序号: '合计' }, filters[0])).toBe(false)
    expect(matchRowFilter({ 厂商料号: '', 规格描述: 'x' }, filters[0])).toBe(false)
    expect(matchRowFilter({ 厂商料号: '', 规格描述: '  ' }, filters[0])).toBe(true)
    expect(verdictOfRow({ 厂商料号: '', 规格描述: '' }, filters)).toEqual({ skip: true, filterId: 'f-empty' })
    expect(verdictOfRow({ 贴装说明: 'DNP' }, filters)).toEqual({ skip: true, filterId: 'f-dnp' })
    expect(verdictOfRow({ 备注: '不贴' }, filters).filterId).toBe('f-dnp')
    expect(verdictOfRow({ 贴装说明: '不装' }, filters).filterId).toBe('f-dnp')
    expect(verdictOfRow({ 规格描述: 'NC, 0402' }, filters).filterId).toBe('f-re')
    expect(verdictOfRow({ 序号: 1, 位号: 'R1' }, filters)).toEqual({ skip: false })
    // __sheetName / __arrangement 是 parse 写进去的内部键：一行只有它们时仍然算空
    expect(matchRowFilter({ __sheetName: '客户BOM' }, { id: 'x', type: 'empty_columns', sources: [] })).toBe(false)
    expect(verdictOfRow({ __sheetName: '客户BOM' }, [{ id: 'all', type: 'always' }]).skip).toBe(true)
    // 「DNP」只认短文本，长描述里碰巧出现字母组合不算
    expect(matchRowFilter({ 备注: 'dnp note with a very long explanation text exceeding forty chars' }, { id: 'd', type: 'dnp', sources: ['备注'] })).toBe(false)
    expect(matchRowFilter({ 备注: 'NC' }, { id: 'd', type: 'dnp', sources: ['备注'] })).toBe(true)
    expect(matchRowFilter({ 备注: 'N/C' }, { id: 'd', type: 'dnp', sources: ['备注'] })).toBe(true)
    expect(matchRowFilter({ 备注: 'NOT FITTED' }, { id: 'd', type: 'dnp', sources: ['备注'] })).toBe(true)
    expect(matchRowFilter({ 备注: 'CON' }, { id: 'd', type: 'dnp', sources: ['备注'] })).toBe(false)
  })

  it('列映射：priority 取第一个非空、concat 拼接、正则清洗（含删除）、空值回退', () => {
    const raw = { 厂商料号: ' RC0603FR-0710KL ', 备用料号: 'RC0603FR-0710KL', 客户物料号: 'C-001', 规格: '10K', 封装: '0603' }
    expect(resolveColumnMapping(raw, { id: 'a', target: 'manufacturerPN', sources: ['不存在', '厂商料号', '备用料号'] })).toBe('RC0603FR-0710KL')
    expect(resolveColumnMapping(raw, { id: 'b', target: 'description', sources: ['规格', '封装'], mode: 'concat', joiner: ' ' })).toBe('10K 0603')
    expect(resolveColumnMapping(raw, { id: 'c', target: 'manufacturerPN', sources: ['厂商料号'], find: '^RC', replace: '' })).toBe('0603FR-0710KL')
    expect(resolveColumnMapping(raw, { id: 'd', target: 'package', sources: ['没有这列'], fallback: '0402' })).toBe('0402')
    expect(resolveColumnMapping(raw, { id: 'e', target: 'package', sources: ['没有这列'] })).toBe('')
    // 坏正则按不匹配处理（不抛错）
    expect(resolveColumnMapping(raw, { id: 'f', target: 'package', sources: ['封装'], find: '(', replace: 'x' })).toBe('0603')
  })

  it('推导字段：位号个数推数量（含 R1-R5 区间展开）、常量；applyImportSpec 的完整顺序与 __spec 落地', () => {
    expect(countRefdes('R1,R2,R5')).toBe(3)
    expect(countRefdes('C1-C4')).toBe(4)
    expect(countRefdes('R1~R5, R9')).toBe(6)
    expect(countRefdes('R1…R2；R7')).toBe(3)
    expect(countRefdes('R9-R1')).toBe(1)
    expect(countRefdes('R1-R9999')).toBe(1)
    expect(countRefdes('')).toBe(0)

    const spec: ImportSpec = {
      version: 1,
      rowFilters: [{ id: 'skip-total', type: 'contains', sources: ['序号'], value: '合计' }],
      columns: [
        { id: 'pn', target: 'manufacturerPN', sources: ['厂商料号'] },
        { id: 'desc', target: 'description', sources: ['规格描述'] },
      ],
      derivedFields: [{ id: 'qty', type: 'refdes_count', target: 'qty', source: '位号' }],
    }
    const applied = applyImportSpec(
      [
        row({ 序号: 1, 位号: 'C1-C4', 厂商料号: 'CL10B104KB8NNNC', 规格描述: '100nF' }, 2),
        row({ 序号: '合计', 位号: '' }, 5),
      ],
      spec,
    )
    expect(applied.skipped).toEqual([{ rowNo: 5, filterId: 'skip-total' }])
    expect(applied.records).toHaveLength(1)
    expect(applied.records[0].raw.__spec).toEqual({ manufacturerPN: 'CL10B104KB8NNNC', description: '100nF', qty: '4' })
    const landed = materializeSpecValues(applied.records)
    expect(landed[0].raw.制造商零件编号).toBe('CL10B104KB8NNNC')
    expect(landed[0].raw.数量).toBe('4')
    expect(landed[0].raw.__spec).toBeUndefined()
    expect(landed[0].raw.厂商料号).toBe('CL10B104KB8NNNC')

    // 常量与用户正则编译失败的提示
    const constant = applyImportSpec([row({ 位号: 'R1' })], { version: 1, derivedFields: [{ id: 'c', type: 'constant', target: 'layer', value: 'TOP' }] })
    expect(constant.records[0].raw.__spec).toEqual({ layer: 'TOP' })
    const bad = applyImportSpec([row({ a: 'x' })], { version: 1, rowFilters: [{ id: 'r', type: 'regex', sources: ['a'], value: '(' }] })
    expect(bad.skipped).toEqual([])
    expect(bad.warnings[0]).toContain('正则不合法')
  })

  it('旧写法翻译成规格：列头别名、sheet / 表头行、必填、预处理都保留；新旧合并时同一目标字段以新规格为准', async () => {
    const legacy = legacyProfileToSpec({
      sheetRules: { sheetName: '客户BOM' },
      rowStartRules: { headerRow: 1 },
      headerMappings: { manufacturerPN: ['厂商料号'], customerPN: ['客户物料号'] },
      requiredFields: ['manufacturerPN', '不存在的字段'],
      preprocessRules: { renameHeaders: { 规格描述: '性能参数合并' } },
    })
    expect(importSpecSchema.safeParse(legacy).success).toBe(true)
    expect(legacy.sheet).toEqual({ name: '客户BOM', headerRow: 1 })
    expect(legacy.columns?.map((c) => [c.target, c.sources])).toEqual([
      ['manufacturerPN', ['厂商料号']],
      ['customerPN', ['客户物料号']],
    ])
    expect(legacy.requiredFields).toEqual(['manufacturerPN'])
    expect(legacy.preprocessRules?.renameHeaders).toEqual({ 规格描述: '性能参数合并' })
    expect(isEmptyImportSpec(legacy)).toBe(false)
    expect(isEmptyImportSpec(emptyImportSpec())).toBe(true)

    // 等价性：旧链路（normalize 的 headerMappings）与新链路（规格落到标准键）对同一份文件给出同样的标准字段
    const parsed = await bomImporter.parse(file, { sheetName: '客户BOM' })
    const legacyNormalized = bomImporter.normalize(parsed, { headerMappings: { manufacturerPN: ['厂商料号'], customerPN: ['客户物料号'], description: ['规格描述'] } })
    const specParsed = applyImportSpec(parsed, legacy)
    const newNormalized = bomImporter.normalize(materializeSpecValues(specParsed.records))
    const pick = (records: typeof legacyNormalized) => records.map((r) => [r.normalized.manufacturerPN, r.normalized.customerPartNumber, r.normalized.description])
    expect(new Set(pick(newNormalized).map(String))).toEqual(new Set(pick(legacyNormalized).map(String)))
    expect(pick(newNormalized)[0]).toEqual(['RC0603FR-0710KL', 'C-001', '10K 1% 0603'])
  })

  it('上传前预览的建议：按表头给标准字段挑列，一列只给一个字段，输出按标准字段固定顺序', () => {
    // IMPORT_TARGET_FIELDS 的顺序：manufacturerPN, customerPN, description, category, manufacturer, supplier, refdes, qty, package, layer, customerGrade
    const suggested = suggestColumnsFromHeaders(['序号', '位号', '数量', '客户物料号', '厂商料号', '规格描述', '贴装说明'])
    expect(suggested.map((c) => [c.target, c.sources[0]])).toEqual([
      ['manufacturerPN', '厂商料号'],
      ['customerPN', '客户物料号'],
      ['description', '规格描述'],
      ['refdes', '位号'],
      ['qty', '数量'],
    ])
    // 英文表头与「客户料号」不会被误判成制造商 PN
    const english = suggestColumnsFromHeaders(['RefDes', 'Qty', 'Customer PN', 'Manufacturer PN', 'Description', 'Package'])
    expect(english.map((c) => [c.target, c.sources[0]])).toEqual([
      ['manufacturerPN', 'Manufacturer PN'],
      ['customerPN', 'Customer PN'],
      ['description', 'Description'],
      ['refdes', 'RefDes'],
      ['qty', 'Qty'],
      ['package', 'Package'],
    ])
    expect(suggestColumnsFromHeaders(['客户料号']).map((c) => c.target)).toEqual(['customerPN'])
    // 「客户物料号」给客户料号而不是制造商 PN（放宽后的制造商 PN 规则也认「物料号」，靠先判客户料号避免）
    expect(suggestColumnsFromHeaders(['客户物料号', '供应商料号']).map((c) => [c.target, c.sources[0]])).toEqual([
      ['manufacturerPN', '供应商料号'],
      ['customerPN', '客户物料号'],
    ])
    expect(suggestColumnsFromHeaders([])).toEqual([])
  })

  it('上传前预览的建议：「层」只认本身在说层或贴装面的表头，质量说明栏（带「是否 / 正确」）不会被认成层', () => {
    // 说明栏排在前面：此前只要表头里带「层」就认，这一栏会被当成层
    const noted = suggestColumnsFromHeaders(['位号', '器件分层是否正确（顶层插件、底层插件、顶层贴片、低层贴片）', 'PCB板层'])
    expect(noted.map((c) => [c.target, c.sources[0]])).toEqual([
      ['refdes', '位号'],
      ['layer', 'PCB板层'],
    ])
    // 各种常见的层的表头都认；夹着「说明」「备注」的不认
    const layerOf = (headers: string[]) => suggestColumnsFromHeaders(headers).find((c) => c.target === 'layer')?.sources[0]
    expect(layerOf(['层'])).toBe('层')
    expect(layerOf(['客户PCB板层'])).toBe('客户PCB板层')
    expect(layerOf(['Layer'])).toBe('Layer')
    expect(layerOf(['PCB Layer'])).toBe('PCB Layer')
    expect(layerOf(['Side'])).toBe('Side')
    expect(layerOf(['贴装面'])).toBe('贴装面')
    expect(layerOf(['装配面'])).toBe('装配面')
    expect(layerOf(['层别'])).toBe('层别')
    expect(layerOf(['层（顶层 / 底层）'])).toBe('层（顶层 / 底层）')
    expect(layerOf(['分层说明'])).toBeUndefined()
    expect(layerOf(['分层检查'])).toBeUndefined()
    expect(layerOf(['表面处理'])).toBeUndefined()
    expect(layerOf(['Consideration:'])).toBeUndefined()
  })
})
