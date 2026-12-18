import ExcelJS from 'exceljs'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { putObject } from '@/lib/storage/objectStorage'

import { createBomConversionExport } from './conversionExport'
import { buildSamplePreviewInput, evaluateExportTemplate, renderExportFileName, sanitizeSheetName } from './exportTemplateEngine'
import { presetTemplate } from './exportLabels'
import { EXPORT_TEMPLATE_PRESETS, exportTemplatePayloadSchema, type ExportTemplateView } from './exportTemplateSchema'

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
