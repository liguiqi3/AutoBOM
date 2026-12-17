import { describe, expect, it } from 'vitest'

import {
  detectCategoryCycle,
  evaluateMaterialQuality,
  mergeCategoryTemplates,
  normalizeCategoryTemplate,
  normalizeDuplicateKey,
} from './governance'

describe('materials governance core (N7-01 / N7-02)', () => {
  it('detectCategoryCycle 拦截自环与多级循环，放行合法树', () => {
    const tree = [
      { id: 'root', parentId: null },
      { id: 'passives', parentId: 'root' },
      { id: 'resistors', parentId: 'passives' },
    ]
    expect(detectCategoryCycle(tree, 'resistors', 'resistors')).toBe(true)
    expect(detectCategoryCycle(tree, 'root', 'resistors')).toBe(true)
    expect(detectCategoryCycle(tree, 'passives', 'resistors')).toBe(true)
    expect(detectCategoryCycle(tree, 'resistors', 'root')).toBe(false)
    expect(detectCategoryCycle(tree, 'resistors', null)).toBe(false)
  })

  it('mergeCategoryTemplates 按根到叶继承并由子类目覆盖同名参数', () => {
    const nodes = [
      {
        id: 'root',
        code: 'PASSIVE',
        name: '被动器件',
        parentId: null,
        parameterTemplate: [
          { key: 'tolerance', label: '精度', dataType: 'string' as const, required: false },
          { key: 'package', label: '封装', dataType: 'string' as const, required: true },
        ],
      },
      {
        id: 'res',
        code: 'RES',
        name: '电阻',
        parentId: 'root',
        parameterTemplate: [
          { key: 'resistance', label: '阻值', dataType: 'number' as const, unit: 'Ω', required: true },
          { key: 'tolerance', label: '阻值精度', dataType: 'enum' as const, required: true, enumValues: ['1%', '5%'] },
        ],
      },
    ]
    const merged = mergeCategoryTemplates(nodes, 'res')
    expect(merged.map((s) => s.key)).toEqual(['tolerance', 'package', 'resistance'])
    expect(merged.find((s) => s.key === 'tolerance')).toMatchObject({ label: '阻值精度', dataType: 'enum', required: true })
    expect(normalizeCategoryTemplate([{ key: '  ' }, { key: 'v', dataType: 'number', unit: 'V', required: true }])).toHaveLength(1)
  })

  it('evaluateMaterialQuality 按核心字段与类目模板精准评分并列出缺失与类型异常', () => {
    const template = [
      { key: 'resistance', label: '阻值', dataType: 'number' as const, unit: 'Ω', required: true },
      { key: 'tolerance', label: '精度', dataType: 'enum' as const, required: true, enumValues: ['1%', '5%'] },
    ]

    // 满分物料
    const perfect = evaluateMaterialQuality(
      {
        materialCode: 'M-1001',
        normalizedName: '贴片电阻 1K 1% 0603',
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: 'RC0603FR-071KL',
        defaultPackage: '0603',
        lifecycleStatus: 'active',
      },
      [
        { paramName: 'resistance', paramValueNum: 1000, paramValueText: '1000' },
        { paramName: 'tolerance', paramValueText: '1%' },
      ],
      template,
    )
    expect(perfect).toMatchObject({ score: 100, grade: 'A', missingFields: [], matchedParams: 2, requiredParams: 2 })

    // 缺制造商、未知生命周期、缺阻值、精度枚举不匹配
    const weak = evaluateMaterialQuality(
      {
        materialCode: 'M-1002',
        normalizedName: '贴片电阻',
        category: '电阻',
        manufacturer: '',
        manufacturerPN: 'RC0603-X',
        defaultPackage: '0603',
        lifecycleStatus: 'unknown',
      },
      [{ paramName: 'tolerance', paramValueText: '10%' }],
      template,
    )
    expect(weak.score).toBe(45)
    expect(weak.grade).toBe('D')
    expect(weak.missingFields.map((m) => `${m.kind}:${m.field}`)).toEqual([
      'core:manufacturer',
      'core:lifecycleStatus',
      'parameter:param:resistance',
      'type_mismatch:param:tolerance',
    ])
  })

  it('normalizeDuplicateKey 统一大小写与分隔符', () => {
    expect(normalizeDuplicateKey(' rc0603fr-07 1kl ')).toBe('RC0603FR071KL')
    expect(normalizeDuplicateKey('RC0603FR_07/1KL')).toBe('RC0603FR071KL')
    expect(normalizeDuplicateKey('')).toBe('')
  })
})
