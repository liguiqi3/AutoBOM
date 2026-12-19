import ExcelJS from 'exceljs'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { translate } from '@/i18n/dictionaries'
import { putObject } from '@/lib/storage/objectStorage'

import { createBomConversionExport } from './conversionExport'
import { buildSamplePreviewInput, evaluateExportTemplate, renderExportFileName, sanitizeSheetName } from './exportTemplateEngine'
import { INTERNAL_EXPORT_SOURCES, isInternalExportSource, LEGACY_INTERNAL_COLUMNS, LEGACY_SHEET_COLUMNS, presetTemplate } from './exportLabels'
import { EXPORT_FIELD_KEYS, EXPORT_TEMPLATE_PRESETS, exportTemplatePayloadSchema, type ExportTemplateView } from './exportTemplateSchema'

vi.mock('@/lib/storage/objectStorage', () => ({
  putObject: vi.fn(async () => ({ filename: 'custom.xlsx', size: 256, sha256: 'def', storageKey: 'export/custom.xlsx', bucket: 'autobom' })),
}))

describe('BOM 导出模板纯函数引擎（v0.17.0）', () => {
  it('三套内置预设全部通过 Zod 校验并在示例 BOM 上正常求值', () => {
    const sample = buildSamplePreviewInput()
    for (const preset of EXPORT_TEMPLATE_PRESETS) {
      const parsed = exportTemplatePayloadSchema.safeParse(presetTemplate(preset, 'zh'))
      expect(parsed.success, `preset ${preset.id}`).toBe(true)
      const result = evaluateExportTemplate(presetTemplate(preset, 'zh'), sample, { sampleSource: 'mock' })
      expect(result.filename.endsWith('.xlsx')).toBe(true)
      expect(result.sheets.length).toBe(preset.sheets.length)
    }
  })

  it('行模式、排除状态、排序、字段回退、原始列、物料扩展参数与模板拼接全部按规则求值', () => {
    const sample = buildSamplePreviewInput()
    const result = evaluateExportTemplate(
      {
        name: '自定义测试',
        fileNamePattern: '{customer}/{bomName}:{template}_{date}',
        sheets: [
          {
            id: 's1',
            name: '交付表',
            rowMode: 'one_per_row',
            excludeStatuses: ['ignored'],
            sortBy: 'qty_desc',
            columns: [
              { id: 'c1', header: '位号', source: 'row.refdes' },
              { id: 'c2', header: '数量', source: 'row.qty' },
              { id: 'c3', header: '交付编码', source: 'resolved.materialCode', defaultValue: '待加码' },
              { id: 'c4', header: '单位', source: 'raw.column', rawKey: '单位' },
              { id: 'c5', header: 'AML', source: 'candidate.param', paramKey: 'AML等级(第二页)', defaultValue: '-' },
              { id: 'c6', header: '回退料号', source: 'review.manufacturerPN', fallback: 'row.manufacturerPN' },
              { id: 'c7', header: '固定', source: 'custom.constant', constant: 'L' },
              { id: 'c8', header: '拼接', source: 'custom.template', template: '{resolved.manufacturer} / {resolved.manufacturerPN}' },
            ],
          },
          {
            id: 's2',
            name: '候选展开',
            rowMode: 'expand_candidates',
            maxCandidates: 2,
            excludeStatuses: ['ignored'],
            columns: [
              { id: 'e1', header: '行号', source: 'row.rowNo' },
              { id: 'e2', header: '名次', source: 'candidate.rank', defaultValue: '无' },
              { id: 'e3', header: '编码', source: 'candidate.materialCode', defaultValue: '无匹配' },
            ],
          },
          {
            id: 's3',
            name: '未匹配',
            rowMode: 'unmatched_only',
            excludeStatuses: ['ignored'],
            columns: [{ id: 'u1', header: '位号', source: 'row.refdes' }],
          },
          {
            id: 's4',
            name: '汇总',
            rowMode: 'summary',
            columns: [],
          },
        ],
      },
      sample,
    )

    // 文件名里的 / : 都被清洗成 _
    expect(result.filename).not.toMatch(/[/:]/)
    expect(result.filename.endsWith('.xlsx')).toBe(true)

    // 交付表排除了 sample-4（ignored），按 qty_desc 排序：C1(4) → R1(3) → U1(1)
    const delivery = result.sheets[0]
    expect(delivery.rows).toHaveLength(3)
    expect(delivery.rows[0][0]).toBe('C1,C3,C8,C12')
    expect(delivery.rows[0][1]).toBe(4)
    expect(delivery.rows[0][2]).toBe('10200018820') // 未人工确认自动回退第 1 候选
    expect(delivery.rows[0][5]).toBe('CL10B104KB8NNNC') // review.manufacturerPN 为空回退 row.manufacturerPN
    expect(delivery.rows[0][6]).toBe('L')
    expect(delivery.rows[0][7]).toBe('Samsung / CL10B104KB8NNNC')

    expect(delivery.rows[1][0]).toBe('R1,R2,R5')
    expect(delivery.rows[1][3]).toBe('PCS')
    expect(delivery.rows[1][4]).toBe('1')

    expect(delivery.rows[2][0]).toBe('U1')
    expect(delivery.rows[2][2]).toBe('待加码') // 无候选且无人工确认用默认值
    expect(delivery.rows[2][7]).toBe('') // 拼接两边均为空时清理孤立分隔符

    // 展开候选：sample-1 有 2 候选 + sample-2 有 1 候选 + sample-3 无候选保留 1 行 = 4 行
    expect(result.sheets[1].rows).toHaveLength(4)
    expect(result.sheets[1].rows[3]).toEqual([3, '无', '无匹配'])

    // 仅未匹配：只有 sample-3（U1）
    expect(result.sheets[2].rows).toEqual([['U1']])

    // 统计汇总
    const summaryRows = result.sheets[3].rows
    expect(summaryRows.find((r) => r[0] === 'BOM 总行数')?.[1]).toBe(4)
    expect(summaryRows.find((r) => r[0] === '综合匹配率')?.[1]).toBe('50.0%')
  })

  it('文件名与工作表名清洗：去掉非法字符、截断 31 字符并去重', () => {
    expect(renderExportFileName('../bad:name*?', { bomName: 'a.xlsx', customerName: 'c', templateName: 't' })).toBe('.._bad_name_.xlsx')
    const used = new Set<string>()
    expect(sanitizeSheetName('A/B?C*D[E]:F', used)).toBe('A_B_C_D_E_F')
    expect(sanitizeSheetName('A/B?C*D[E]:F', used)).toBe('A_B_C_D_E_F_2')
    const long = sanitizeSheetName('这是一个非常非常非常非常非常非常非常非常长的工作表名称超过三十一个字', used)
    expect(long.length).toBeLessThanOrEqual(31)
  })

  it('createBomConversionExport 按自定义模板生成真实 Excel 工作簿，支持开关传统页与人工确认页', async () => {
    const mockPayload = {
      findByID: vi.fn(async () => ({ id: 'm1', materialCode: 'M-100', normalizedName: '贴片电阻 10K', manufacturerPN: 'RC10K', manufacturer: 'YAGEO', lifecycleStatus: 'Active', category: '电阻' })),
      find: vi.fn(async () => ({ docs: [] })),
      create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'sf-1', originalFilename: data.originalFilename })),
    } as unknown as Payload

    const preset = presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh')
    const template: ExportTemplateView = {
      id: 'tpl-1',
      name: preset.name,
      code: 'erp-delivery',
      customerId: '',
      customerName: '',
      description: '',
      isDefault: false,
      status: 'active',
      fileNamePattern: '{customer}_{bomName}_定制',
      includeLegacySheet: true,
      includeReviewSheet: true,
      sheets: preset.sheets,
      createdAt: '',
      updatedAt: '',
    }

    const stored = await createBomConversionExport(mockPayload, {
      bomFile: { id: 'b1', versionLabel: 'ctrl.xlsx', projectName: 'P1' },
      customerName: 'ACME',
      rows: [
        { id: 'r1', rowNo: 1, refdes: 'R1', qty: 2, description: '10K', currentStatus: 'confirmed' },
        { id: 'r2', rowNo: 2, refdes: 'TP1', qty: 1, description: 'DNP', currentStatus: 'ignored' },
      ],
      candidatesByRow: new Map([['r1', [{ material: 'm1', rank: 1, score: 99, matchSource: 'pn', reasonSummary: 'PN命中' }]]]),
      openRows: 1,
      template,
    })

    expect(stored.originalFilename).toBe('ACME_ctrl_定制.xlsx')
    const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
    if (!buffer) throw new Error('missing workbook buffer')
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    expect(wb.worksheets.map((s) => s.name)).toEqual(['ERP交付清单', '未匹配待处理', '转化汇总', 'BOM转化结果', '人工确认结果'])
    const delivery = wb.getWorksheet('ERP交付清单') as ExcelJS.Worksheet
    // 行 1 是表头，行 2 是 R1（r2 已忽略被排除），行 3 空行 + 行 4 草稿提示
    expect((delivery.getRow(2).values as unknown[]).slice(1, 6)).toEqual([1, '—', 'R1', 2, 'M-100'])
    expect(String(delivery.getRow(4).getCell(1).value || '')).toContain('草稿结果')
  })

  it('N4-02 导出数据源 resolved.confidence 与 row.unmatchedReason 正常求值', () => {
    const sample = buildSamplePreviewInput()
    const rows = [
      {
        ...sample.rows[0],
        normalizedData: { matchingDiagnostics: { topConfidence: 'high', unmatchedReason: null } },
      },
      {
        ...sample.rows[2],
        normalizedData: { matchingDiagnostics: { topConfidence: null, unmatchedReason: 'pn_not_in_library' } },
      },
    ]
    const result = evaluateExportTemplate(
      {
        name: '置信与原因导出',
        fileNamePattern: '{bomName}_diag',
        sheets: [
          {
            id: 's-diag',
            name: '诊断清单',
            rowMode: 'one_per_row',
            excludeStatuses: [],
            columns: [
              { id: 'c1', header: '位号', source: 'row.refdes' },
              { id: 'c2', header: '置信分级', source: 'resolved.confidence', defaultValue: '—' },
              { id: 'c3', header: '未匹配原因', source: 'row.unmatchedReason', defaultValue: '—' },
            ],
          },
        ],
      },
      { ...sample, rows },
    )
    const sheet = result.sheets[0]
    expect(sheet.rows[0]).toEqual([sample.rows[0].refdes, '高置信', '—'])
    expect(sheet.rows[1]).toEqual([sample.rows[2].refdes, '—', '库中无此料号'])
  })

  it('贴装层的两个数据源（清单第 193 节）：row.layerNo 一层时是数字、写在几层时连起来；row.layerLabel 是「第 N 层」，按导出语言', () => {
    const sample = buildSamplePreviewInput()
    const layers = ['Top', 'Bottom', '1/2', '第3层', 'SMD', '']
    const rows = layers.map((layer, index) => ({ ...sample.rows[0], id: `layer-${index}`, rowNo: index + 1, layer }))
    const template: Parameters<typeof evaluateExportTemplate>[0] = {
      name: '按层交付',
      fileNamePattern: '{bomName}_layer',
      sheets: [
        {
          id: 's-layer',
          name: '层',
          rowMode: 'one_per_row',
          excludeStatuses: [],
          columns: [
            { id: 'c1', header: '层号', source: 'row.layerNo' },
            { id: 'c2', header: '层', source: 'row.layerLabel' },
          ],
        },
      ],
    }
    // 认不出层号的（SMD）与没有写层的：两个数据源都是空
    expect(evaluateExportTemplate(template, { ...sample, rows }).sheets[0].rows).toEqual([
      [1, '第 1 层'],
      [2, '第 2 层'],
      ['1、2', '第 1、2 层'],
      [3, '第 3 层'],
      ['', ''],
      ['', ''],
    ])
    expect(evaluateExportTemplate(template, { ...sample, rows }, { locale: 'en' }).sheets[0].rows).toEqual([
      [1, 'Layer 1'],
      [2, 'Layer 2'],
      ['1, 2', 'Layers 1, 2'],
      [3, 'Layer 3'],
      ['', ''],
      ['', ''],
    ])
  })
})

// 内部列的隐藏（清单第 194 节）：维护人框选的「自用列」默认写成 Excel 隐藏列——数据还在文件里，可取消隐藏，不是删除
describe('导出的内部列默认隐藏（清单第 194 节）', () => {
  const materialPayload = {
    findByID: vi.fn(async ({ collection }: { collection: string }) =>
      collection === 'materials'
        ? { id: 'm1', materialCode: 'M-100', normalizedName: '贴片电阻 10K', manufacturerPN: 'RC10K', manufacturer: 'YAGEO', lifecycleStatus: 'Active', category: '电阻' }
        : {}),
    find: vi.fn(async ({ collection }: { collection: string }) =>
      collection === 'material-parameters' ? { docs: [{ extraParameters: { '品牌/规格': 'YAGEO 10K 1% 0603' } }] } : { docs: [] }),
    create: vi.fn(async ({ data }: { data: { originalFilename: string } }) => ({ id: 'sf-1', originalFilename: data.originalFilename })),
  } as unknown as Payload

  const legacyInput = {
    bomFile: { id: 'b1', versionLabel: 'ctrl.xlsx', projectName: 'P1' },
    customerName: 'ACME',
    rows: [{ id: 'r1', rowNo: 1, refdes: 'R1', qty: 2, description: '10K', currentStatus: 'confirmed' }],
    candidatesByRow: new Map([['r1', [{ material: 'm1', rank: 1, score: 99, matchSource: 'pn', reasonSummary: 'PN命中' }]]]),
  }

  const legacyColumnOf = (column: (typeof LEGACY_SHEET_COLUMNS)[number]) => LEGACY_SHEET_COLUMNS.indexOf(column) + 1

  const readLegacySheet = async (): Promise<ExcelJS.Worksheet> => {
    const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
    if (!buffer) throw new Error('missing workbook buffer')
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    const sheet = wb.getWorksheet(translate('zh', 'exp.conversionName'))
    if (!sheet) throw new Error('导出里没有「BOM转化结果」页')
    return sheet
  }

  it('LEGACY_INTERNAL_COLUMNS 恰好是六列、都在传统 30 列里；INTERNAL_EXPORT_SOURCES 都在数据源目录里', () => {
    expect(LEGACY_INTERNAL_COLUMNS).toHaveLength(6)
    expect(new Set(LEGACY_INTERNAL_COLUMNS).size).toBe(6)
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(LEGACY_SHEET_COLUMNS, column).toContain(column)
      expect(isInternalExportSource(column), column).toBe(false) // 列键不是数据源键：判断函数只认数据源
    }
    expect(new Set(INTERNAL_EXPORT_SOURCES).size).toBe(INTERNAL_EXPORT_SOURCES.length)
    for (const source of INTERNAL_EXPORT_SOURCES) expect(EXPORT_FIELD_KEYS.has(source), source).toBe(true)
    expect(INTERNAL_EXPORT_SOURCES).toContain('meta.customerName')
    expect(INTERNAL_EXPORT_SOURCES).toContain('norm.signature')
    expect(INTERNAL_EXPORT_SOURCES).toContain('norm.manufacturerPNs')
    expect(INTERNAL_EXPORT_SOURCES).toContain('resolved.materialCode')
    expect(INTERNAL_EXPORT_SOURCES).toContain('resolved.materialName')
  })

  it('isInternalExportSource：内部数据源是 true，其余常见数据源是 false', () => {
    for (const source of ['row.refdes', 'row.description', 'norm.category', 'norm.package', 'norm.hints', 'resolved.manufacturerPN', 'resolved.manufacturer', 'candidate.materialCode', 'candidate.materialName', 'review.materialCode', 'review.materialName', 'meta.bomName', 'custom.constant', 'custom.template']) {
      expect(isInternalExportSource(source), source).toBe(false)
    }
    // 品牌/规格没有专属数据源（走 candidate.param + paramKey），不在清单里
    expect(isInternalExportSource('candidate.param')).toBe(false)
  })

  it('传统 30 列默认把六个内部列写成隐藏列（带 outlineLevel），表头与数据照旧写进文件', async () => {
    const stored = await createBomConversionExport(materialPayload, { ...legacyInput })
    expect(stored.originalFilename).toBe('ctrl-BOM转化结果.xlsx')
    const sheet = await readLegacySheet()
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      const excelColumn = sheet.getColumn(legacyColumnOf(column))
      expect(excelColumn.hidden, column).toBe(true)
      expect(excelColumn.outlineLevel, column).toBe(1)
      // 表头照旧写出
      expect(String(sheet.getRow(1).getCell(legacyColumnOf(column)).value), column).toBe(translate('zh', column))
    }
    // 数据还在文件里：客户名在基础行、物料编号在候选行（都可取消隐藏看到）
    expect(sheet.getCell(2, legacyColumnOf('exp.col.customer')).value).toBe('ACME')
    expect(sheet.getCell(4, legacyColumnOf('exp.col.materialCode')).value).toBe('M-100')
    // 非内部列不受影响
    const visible = sheet.getColumn(legacyColumnOf('exp.col.no'))
    expect(visible.hidden).not.toBe(true)
    expect(visible.outlineLevel).not.toBe(1)
  })

  it('showInternalColumns: true 时六个内部列照常显示', async () => {
    await createBomConversionExport(materialPayload, { ...legacyInput, showInternalColumns: true })
    const sheet = await readLegacySheet()
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(sheet.getColumn(legacyColumnOf(column)).hidden, column).not.toBe(true)
      expect(sheet.getColumn(legacyColumnOf(column)).outlineLevel, column).not.toBe(1)
    }
  })

  it('从预置建模板：内部数据源的列默认 hidden = true，其余 false（候选的编码 / 名称不默认隐藏）', () => {
    const erp = presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh')
    const delivery = erp.sheets[0].columns
    expect(delivery.find((c) => c.id === 'c5')).toMatchObject({ hidden: true }) // resolved.materialCode
    expect(delivery.find((c) => c.id === 'c6')).toMatchObject({ hidden: true }) // resolved.materialName
    expect(delivery.find((c) => c.id === 'c2')).toMatchObject({ hidden: false }) // row.customerPN
    for (const column of erp.sheets[1].columns) expect(column.hidden, column.id).toBe(false) // 未匹配清单没有内部数据源

    const engineering = presetTemplate(EXPORT_TEMPLATE_PRESETS[1], 'zh')
    // candidate.materialCode / candidate.materialName 不在内部数据源清单里（研发自己看的候选对比页）
    expect(engineering.sheets[0].columns.find((c) => c.id === 'e6')).toMatchObject({ hidden: false })
    expect(engineering.sheets[0].columns.find((c) => c.id === 'e7')).toMatchObject({ hidden: false })

    const plus = presetTemplate(EXPORT_TEMPLATE_PRESETS[2], 'zh')
    expect(plus.sheets[0].columns.find((c) => c.id === 'l2')).toMatchObject({ hidden: true }) // meta.customerName
    expect(plus.sheets[0].columns.find((c) => c.id === 'l5')).toMatchObject({ hidden: true }) // resolved.materialCode
    expect(plus.sheets[0].columns.find((c) => c.id === 'l6')).toMatchObject({ hidden: true }) // resolved.materialName
    expect(plus.sheets[0].columns.find((c) => c.id === 'l1')).toMatchObject({ hidden: false })
  })

  it('模板列按 hidden 写出：老模板没写 hidden 时内部数据源默认隐藏，写明的开关优先', async () => {
    const template: ExportTemplateView = {
      id: 'tpl-old',
      name: '老模板',
      code: 'old',
      customerId: '',
      customerName: '',
      description: '',
      isDefault: false,
      status: 'active',
      fileNamePattern: '{bomName}_老模板',
      includeLegacySheet: false,
      includeReviewSheet: false,
      sheets: [
        {
          id: 's1',
          name: '交付简表',
          rowMode: 'one_per_row',
          columns: [
            { id: 'c1', header: '位号', source: 'row.refdes' }, // 老模板没写 hidden：非内部源 → 显示
            { id: 'c2', header: '客户', source: 'meta.customerName' }, // 老模板没写 hidden：内部源 → 隐藏
            { id: 'c3', header: '编码', source: 'resolved.materialCode', hidden: false }, // 写明的 false 优先
            { id: 'c4', header: '行号', source: 'row.rowNo', hidden: true }, // 写明的 true 优先
          ],
        },
      ],
      createdAt: '',
      updatedAt: '',
    }
    const stored = await createBomConversionExport(materialPayload, {
      ...legacyInput,
      candidatesByRow: new Map(),
      template,
    })
    expect(stored.originalFilename).toBe('ctrl_老模板.xlsx')
    const buffer = vi.mocked(putObject).mock.calls.at(-1)?.[0].buffer
    if (!buffer) throw new Error('missing workbook buffer')
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    const sheet = wb.getWorksheet('交付简表')
    if (!sheet) throw new Error('导出里没有「交付简表」页')
    expect(sheet.getColumn(1).hidden).not.toBe(true)
    expect(sheet.getColumn(2).hidden).toBe(true)
    expect(sheet.getColumn(2).outlineLevel).toBe(1)
    expect(sheet.getColumn(3).hidden).not.toBe(true)
    expect(sheet.getColumn(3).outlineLevel).not.toBe(1)
    expect(sheet.getColumn(4).hidden).toBe(true)
    expect(sheet.getColumn(4).outlineLevel).toBe(1)
    // 隐藏列的数据照常写进文件
    expect(sheet.getCell(2, 2).value).toBe('ACME')
  })
})
