import { describe, expect, it } from 'vitest'

import { buildPcbdata, PCBDATA_FORMAT_VERSION, type PcbData, type PcbdataStats } from './pcbdata'
import type { SolderPlacement } from './pickAndPlace'
import type { SolderBomRow } from './solderBom'
import type { OutlineDrawing } from './drawing'

// 板框：0..40 × 0..30（AD 坐标系，Y 向上）。翻转中线 = 30
const rect: OutlineDrawing = {
  type: 'polygon',
  width: 0.15,
  polygons: [[[0, 0], [40, 0], [40, 30], [0, 30]]],
}

const placement = (overrides: Partial<SolderPlacement> & { ref: string }): SolderPlacement => ({
  footprint: '0603',
  x: 0,
  y: 0,
  layer: 'top',
  rotation: 0,
  ...overrides,
})

describe('PCBDATA_FORMAT_VERSION', () => {
  it('is 1', () => {
    expect(PCBDATA_FORMAT_VERSION).toBe(1)
  })
})

describe('buildPcbdata coordinates', () => {
  it('flips Y across the board bounding box and keeps X', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', x: 10, y: 20 })],
      outline: [rect],
    })
    expect(result.pcbdata.edges_bbox).toEqual({ minx: 0, miny: 0, maxx: 40, maxy: 30 })
    expect(result.pcbdata.footprints[0].center).toEqual([10, 10])
    // 板框本身也被翻转（包围盒不变）
    expect(result.pcbdata.edges[0]).toMatchObject({ type: 'polygon' })
    if (result.pcbdata.edges[0].type !== 'polygon') return
    expect(result.pcbdata.edges[0].polygons[0]).toEqual([[0, 30], [40, 30], [40, 0], [0, 0]])
  })

  it('maps AD top / bottom to F / B layers', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', layer: 'top' }), placement({ ref: 'C1', layer: 'bottom' })],
      outline: [rect],
    })
    expect(result.pcbdata.footprints.map((footprint) => footprint.layer)).toEqual(['F', 'B'])
    expect(result.stats).toMatchObject({ top: 1, bottom: 1 })
  })

  it('derives pad positions from the flipped geometry (rotation 90)', () => {
    // AD 里旋转 90°（逆时针、Y 向上）：0603 的两个焊盘在 AD 里沿 +Y 方向排开；
    // 翻转后焊盘沿屏幕 −Y（上方）与 +Y（下方）排开，角度原样填 90
    const result = buildPcbdata({ placements: [placement({ ref: 'R1', x: 10, y: 20, rotation: 90 })], outline: [rect] })
    const footprint = result.pcbdata.footprints[0]
    expect(footprint.center).toEqual([10, 10])
    expect(footprint.bbox).toEqual({ pos: [10, 10], angle: 90, relpos: [-0.8, -0.4], size: [1.6, 0.8] })
    expect(footprint.pads).toEqual([
      { layers: ['F'], pos: [10, 9.52], size: [0.64, 0.72], angle: 90, shape: 'rect', type: 'smd' },
      { layers: ['F'], pos: [10, 10.48], size: [0.64, 0.72], angle: 90, shape: 'rect', type: 'smd' },
    ])
  })

  it('keeps the rotation value for pads and bbox at 270 degrees', () => {
    const result = buildPcbdata({ placements: [placement({ ref: 'R1', x: 10, y: 20, rotation: 270 })], outline: [rect] })
    expect(result.pcbdata.footprints[0].pads?.map((pad) => pad.pos)).toEqual([
      [10, 10.48],
      [10, 9.52],
    ])
    expect(result.pcbdata.footprints[0].pads?.every((pad) => pad.angle === 270)).toBe(true)
  })

  it('flips arc angles by swapping and negating (normalized into [0, 360))', () => {
    const arc: OutlineDrawing = { type: 'arc', start: [20, 15], radius: 5, startangle: 0, endangle: 90, width: 0.15 }
    const result = buildPcbdata({ placements: [], outline: [arc] })
    expect(result.pcbdata.edges[0]).toMatchObject({ type: 'arc', start: [20, 15], startangle: 270, endangle: 360 })
  })

  it('counts pads only for recognized two-pin footprints and tracks fallback boxes', () => {
    const result = buildPcbdata({
      placements: [
        placement({ ref: 'R1', footprint: '0603' }),
        placement({ ref: 'U1', footprint: 'SOT-23' }),
        placement({ ref: 'D1', footprint: 'SOD-123' }),
        placement({ ref: 'J1', footprint: 'HDR-2.54' }),
      ],
      outline: [rect],
    })
    expect(result.stats).toMatchObject({ components: 4, withPads: 2, fallbackBbox: 1 })
    // 没有焊盘的封装也必须带 pads 键（空数组）：上游 populateMetadata 与首绘都按 for-of 无保护展开
    // mod.pads（ibom.js:916、render.js:353），缺键时页面初始化中断
    expect(result.pcbdata.footprints.find((footprint) => footprint.ref === 'U1')?.pads).toEqual([])
    expect(result.pcbdata.footprints.find((footprint) => footprint.ref === 'U1')?.bbox.size).toEqual([2.9, 1.3])
    expect(result.pcbdata.footprints.find((footprint) => footprint.ref === 'J1')?.bbox.size).toEqual([2, 2])
    // 底面器件的焊盘挂在 B 层
    const bottom = buildPcbdata({ placements: [placement({ ref: 'R1', layer: 'bottom' })], outline: [rect] })
    expect(bottom.pcbdata.footprints[0].pads?.every((pad) => pad.layers.includes('B'))).toBe(true)
  })

  it('estimates the board footprint from the BOM row when the placement file has no footprint column', () => {
    // 有的 CAD 导出不带 Footprint 列：左表的封装来自 BOM（fields 的口径），板上的外形与焊盘按同一个封装名估算；
    // 此前只看贴片文件的封装，这种板子一律画成 2 × 2 的占位框、没有焊盘
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', footprint: '' }), placement({ ref: 'C1', footprint: '', layer: 'bottom' })],
      bomRows: [
        { refs: ['R1'], value: '10k', footprint: 'R0603', quantity: 1, extra: {} },
        { refs: ['C1'], value: '100n', footprint: 'C0402', quantity: 1, extra: {} },
      ],
      outline: [rect],
    })
    expect(result.stats).toMatchObject({ components: 2, withPads: 2, fallbackBbox: 0 })
    expect(result.pcbdata.footprints[0].pads).toHaveLength(2)
    expect(result.pcbdata.footprints[1].pads?.every((pad) => pad.layers.includes('B'))).toBe(true)
  })

  it('prefers the BOM row footprint over the placement footprint, the same name the left table shows', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', footprint: 'OTHER', x: 1, y: 1 })],
      bomRows: [{ refs: ['R1'], value: '10k', footprint: '0603', quantity: 1, extra: {} }],
      outline: [rect],
    })
    expect(result.stats).toMatchObject({ withPads: 1, fallbackBbox: 0 })
    expect(result.pcbdata.footprints[0].bbox.size).toEqual([1.6, 0.8])
  })

  it('falls back to a 3 mm margin box around placements when there is no outline', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', x: 10, y: 10 }), placement({ ref: 'R2', x: 20, y: 5 })],
    })
    expect(result.pcbdata.edges_bbox).toEqual({ minx: 7, miny: 2, maxx: 23, maxy: 13 })
    expect(result.pcbdata.edges).toEqual([])
    expect(result.warnings.some((warning) => warning.includes('板框'))).toBe(true)
    // 翻转以这个包围盒为界：中线 = 2 + 13 = 15
    expect(result.pcbdata.footprints[0].center).toEqual([10, 5])
    expect(result.pcbdata.footprints[1].center).toEqual([20, 10])
  })

  it('throws when there is neither outline nor placements', () => {
    expect(() => buildPcbdata({ placements: [] })).toThrowError(/生成不了 pcbdata/)
  })
})

describe('buildPcbdata bom grouping', () => {
  const rows: SolderBomRow[] = [
    { refs: ['R1', 'R2'], value: '10k', footprint: '0603', quantity: 2, extra: {} },
    { refs: ['C1'], value: '100nF', footprint: '0603', quantity: 1, extra: {} },
    { refs: ['C3'], value: '100nF', footprint: '0603', quantity: 1, extra: {} },
  ]

  it('groups by value and footprint across both sides', () => {
    const result = buildPcbdata({
      placements: [
        placement({ ref: 'R1', x: 1, y: 1 }),
        placement({ ref: 'R2', x: 2, y: 1 }),
        placement({ ref: 'C1', x: 3, y: 1, layer: 'bottom' }),
      ],
      bomRows: rows,
      outline: [rect],
    })
    expect(result.stats).toMatchObject({ components: 3, groups: 2 })
    expect(result.pcbdata.bom.both).toEqual([[['C1', 2]], [['R1', 0], ['R2', 1]]])
    // F / B 各是只含这一面的行
    expect(result.pcbdata.bom.F).toEqual([[['R1', 0], ['R2', 1]]])
    expect(result.pcbdata.bom.B).toEqual([[['C1', 2]]])
  })

  it('reports bom-only refs in skippedRefs with a warning', () => {
    const result = buildPcbdata({ placements: [placement({ ref: 'R1' })], bomRows: rows, outline: [rect] })
    // R2 在 BOM 的第一行里但坐标里没有
    expect(result.pcbdata.bom.skippedRefs).toEqual(['R2', 'C1', 'C3'])
    expect(result.warnings.some((warning) => warning.includes('R2、C1、C3'))).toBe(true)
  })

  it('gives placements without a bom row their own group and warns', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1' }), placement({ ref: 'X9', comment: '跳线' })],
      bomRows: rows,
      outline: [rect],
    })
    // R2 / C1 / C3 只在 BOM 里，没有坐标，不成组（进 skippedRefs）；X9 只有坐标，自成一组
    expect(result.pcbdata.bom.both).toEqual([[['R1', 0]], [['X9', 1]]])
    expect(result.pcbdata.bom.skippedRefs).toEqual(['R2', 'C1', 'C3'])
    expect(result.warnings.some((warning) => warning.includes('X9'))).toBe(true)
  })

  it('keeps a ref that exists on both sides as two footprint ids in one group', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1', layer: 'top' }), placement({ ref: 'R1', layer: 'bottom' })],
      outline: [rect],
    })
    expect(result.pcbdata.footprints).toHaveLength(2)
    expect(result.pcbdata.footprints[0].layer).toBe('F')
    expect(result.pcbdata.footprints[1].layer).toBe('B')
    expect(result.pcbdata.bom.both).toEqual([[['R1', 0], ['R1', 1]]])
    expect(result.stats).toMatchObject({ components: 2, top: 1, bottom: 1 })
  })

  it('uses one group per ref when no bom rows are given', () => {
    const result = buildPcbdata({
      placements: [placement({ ref: 'R1' }), placement({ ref: 'R2' })],
      outline: [rect],
    })
    expect(result.pcbdata.bom.both).toEqual([[['R1', 0]], [['R2', 1]]])
    expect(result.warnings.some((warning) => warning.includes('BOM'))).toBe(false)
  })

  it('fills metadata from title / revision and defaults the rest to empty strings', () => {
    const result = buildPcbdata({ placements: [placement({ ref: 'R1' })], outline: [rect], title: '示例板', revision: 'B' })
    // 上游 populateMetadata 无条件渲染 revision / company / date：一律给字符串，别让它显示字面量 undefined
    expect(result.pcbdata.metadata).toEqual({ title: '示例板', revision: 'B', company: '', date: '' })
    const bare = buildPcbdata({ placements: [placement({ ref: 'R1' })], outline: [rect] })
    expect(bare.pcbdata.metadata).toEqual({ title: '', revision: '', company: '', date: '' })
  })

  it('pcbdata 顶层带上 ibom_version：上游 populateMetadata 取不到它会在页面初始化时抛错、画布空白', () => {
    const result = buildPcbdata({ placements: [placement({ ref: 'R1' })], outline: [rect] })
    expect(result.pcbdata.ibom_version).toBe('v2.12.0')
    // 不只是值对：它必须满足上游取前缀的正则（/^v\d+\.\d+/，ibom.js:940-941），否则 exec 返回 null
    expect(result.pcbdata.ibom_version).toMatch(/^v\d+\.\d+/)
  })
})

// 上游初始化与首次绘制路径上对 pcbdata 结构字段的无保护读取（v2.12.0 vendor，逐处核过）：
//   render.js:345  for (var drawing of footprint.drawings) —— 每个封装的 drawings 必须是数组；
//   render.js:353  for (var pad of footprint.pads) 与 ibom.js:916 的同一写法 —— pads 同上；
//   render.js:413  pcbdata.drawings[layername][layer]（silkscreen / fabrication 两层默认渲染）——
//                  顶层 drawings 的四组都必须是数组。
// 缺了任何一样，查看器的 window.onload 或首次绘制都会抛 TypeError，画布空白。
describe('buildPcbdata 产出首绘要用的结构字段', () => {
  it('每个封装带 drawings 与 pads 空数组，顶层带 drawings 的四组空数组', () => {
    const result = buildPcbdata({
      placements: [
        placement({ ref: 'R1', footprint: '0603' }),
        placement({ ref: 'U1', footprint: 'SOT-23' }),
        placement({ ref: 'J1', footprint: 'HDR-2.54' }),
      ],
      outline: [rect],
    })
    for (const footprint of result.pcbdata.footprints) {
      expect(Array.isArray(footprint.drawings), `${footprint.ref} 的 drawings 应当是数组`).toBe(true)
      expect(Array.isArray(footprint.pads), `${footprint.ref} 的 pads 应当是数组`).toBe(true)
    }
    expect(result.pcbdata.drawings).toEqual({ silkscreen: { F: [], B: [] }, fabrication: { F: [], B: [] } })
  })
})

describe('buildPcbdata result shape', () => {
  it('returns pcbdata / stats / warnings with the agreed keys', () => {
    const result = buildPcbdata({ placements: [placement({ ref: 'R1' })], outline: [rect], title: 't' })
    expect(Object.keys(result).sort()).toEqual(['pcbdata', 'stats', 'warnings'])
    const pcbdata: PcbData = result.pcbdata
    expect(Object.keys(pcbdata).sort()).toEqual(['bom', 'drawings', 'edges', 'edges_bbox', 'footprints', 'ibom_version', 'metadata'])
    const stats: PcbdataStats = result.stats
    expect(Object.keys(stats).sort()).toEqual(['bottom', 'components', 'fallbackBbox', 'groups', 'top', 'withPads'])
  })
})
