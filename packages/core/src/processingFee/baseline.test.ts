import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList, STANDARD_UPLIFT_PER_PIECE_CNY } from './baseline'

describe('生成的第一版加工费基线：纯函数、输出确定', () => {
  it('两次调用结果相同（深比较一致，深拷贝不共享数组）', () => {
    const first = generateBaselineFeeList()
    const second = generateBaselineFeeList()
    expect(second).toEqual(first)
    expect(second.baseFees).not.toBe(first.baseFees)
    expect(second.dfmChecks).not.toBe(first.dfmChecks)
    expect(second.sources).not.toBe(first.sources)
  })

  it('标明「生成」：source 是 generated，note 写明来路，不含上调', () => {
    const list = generateBaselineFeeList()
    expect(list.source).toBe('generated')
    expect(list.note).toBe('开发生成的第一版，按小批量贴片加工的量级定的，不是真实报价，可在规则库里替换')
    expect(list.uplift).toBeUndefined()
    expect(list.version).toBe('generated-1')
  })

  it('基线：贴片按尺寸与族、贴片默认、机插 / 径向 / 轴向 / 铆钉 / 其它', () => {
    const list = generateBaselineFeeList()
    const byId = new Map(list.baseFees.map((rule) => [rule.id, rule.feeCNY]))
    // 贴片按尺寸
    expect(byId.get('smt-size-01005')).toBe(0.3)
    expect(byId.get('smt-size-0201')).toBe(0.2)
    expect(byId.get('smt-size-0402')).toBe(0.1)
    expect(byId.get('smt-size-0603')).toBe(0.1)
    expect(byId.get('smt-size-0805')).toBe(0.12)
    expect(byId.get('smt-size-1206')).toBe(0.12)
    expect(byId.get('smt-size-1210')).toBe(0.15)
    expect(byId.get('smt-size-1812')).toBe(0.18)
    expect(byId.get('smt-size-2010')).toBe(0.2)
    expect(byId.get('smt-size-2512')).toBe(0.25)
    // 贴片按族
    for (const family of ['SOT', 'SOD', 'MELF']) expect(byId.get(`smt-family-${family}`)).toBe(0.15)
    for (const family of ['SOP', 'SSOP', 'TSSOP', 'MSOP']) expect(byId.get(`smt-family-${family}`)).toBe(0.3)
    for (const family of ['QFP', 'LQFP', 'LGA']) expect(byId.get(`smt-family-${family}`)).toBe(0.5)
    for (const family of ['QFN', 'DFN']) expect(byId.get(`smt-family-${family}`)).toBe(0.45)
    expect(byId.get('smt-family-BGA')).toBe(1.5)
    for (const family of ['DPAK', 'D2PAK', 'TO']) expect(byId.get(`smt-family-${family}`)).toBe(0.3)
    // 贴片默认与其余工序
    expect(byId.get('smt-default')).toBe(0.15)
    expect(byId.get('mi')).toBe(0.15)
    expect(byId.get('ri')).toBe(0.12)
    expect(byId.get('ai')).toBe(0.1)
    expect(byId.get('rivet')).toBe(0.3)
    expect(byId.get('other')).toBe(0.25)
    // id 不重复，每条都有工序类别
    expect(new Set(list.baseFees.map((rule) => rule.id)).size).toBe(list.baseFees.length)
    for (const rule of list.baseFees) {
      expect(['smt', 'mi', 'ri', 'ai', 'rivet', 'other']).toContain(rule.processCategory)
      expect(rule.feeCNY).toBeGreaterThan(0)
    }
  })

  it('DFM 检查项：八条、id 与文案按生成的第一版', () => {
    const list = generateBaselineFeeList()
    expect(list.dfmChecks.map((check) => check.id)).toEqual([
      'tiny-package',
      'fine-pitch-ic',
      'bga',
      'double-sided',
      'mixed-technology',
      'manual-insertion',
      'connector',
      'large-heavy',
    ])
    const byId = new Map(list.dfmChecks.map((check) => [check.id, check]))
    expect(byId.get('tiny-package')).toMatchObject({ risk: 'medium', adjustmentPerPieceCNY: 0.1 })
    expect(byId.get('fine-pitch-ic')).toMatchObject({ risk: 'low', adjustmentPerPieceCNY: 0.05 })
    expect(byId.get('bga')).toMatchObject({ risk: 'high', adjustmentPerPieceCNY: 0.5 })
    expect(byId.get('double-sided')).toMatchObject({ risk: 'low', adjustmentPerPieceCNY: 0.05 })
    expect(byId.get('mixed-technology')).toMatchObject({ risk: 'medium', adjustmentPerPieceCNY: 0.2 })
    // 手插件较多这条不调金额
    expect(byId.get('manual-insertion')?.adjustmentPerPieceCNY).toBeUndefined()
    expect(byId.get('manual-insertion')?.risk).toBe('low')
    expect(byId.get('connector')).toMatchObject({ risk: 'low', adjustmentPerPieceCNY: 0.05 })
    expect(byId.get('large-heavy')).toMatchObject({ risk: 'low', adjustmentPerPieceCNY: 0.05 })
    for (const check of list.dfmChecks) {
      expect(check.title.trim()).not.toBe('')
      expect(check.message.trim()).not.toBe('')
    }
  })

  it('公开出处只记核实过的两处，数字不编出处', () => {
    const list = generateBaselineFeeList()
    expect(list.sources).toHaveLength(2)
    for (const ref of list.sources) {
      expect(ref.url).toMatch(/^https:\/\//)
      expect(ref.title.trim()).not.toBe('')
      expect(ref.date).toBe('2026-12-19')
      expect(ref.usedFor.trim()).not.toBe('')
    }
    expect(list.sources.map((ref) => ref.url)).toEqual([
      'https://jlcpcb.com/capabilities/pcb-assembly-capabilities',
      'https://www.eurocircuits.com/technical-guidelines/pcb-assembly-guidelines/',
    ])
  })

  it('统一上调是 0.3 元（维护人 2026-12-19 的口径，基线本身不含）', () => {
    expect(STANDARD_UPLIFT_PER_PIECE_CNY).toBe(0.3)
  })
})
