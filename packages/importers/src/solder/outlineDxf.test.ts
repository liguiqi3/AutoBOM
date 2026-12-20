import { describe, expect, it } from 'vitest'

import { parseOutlineDxf, probeOutline } from './outlineDxf'

// 按组码 / 值成对拼一段 DXF ENTITIES 文本
const dxf = (entities: string, header = ''): Buffer =>
  Buffer.from(
    [
      '0',
      'SECTION',
      '2',
      'HEADER',
      ...(header ? header.split('\n') : []),
      '0',
      'ENDSEC',
      '0',
      'SECTION',
      '2',
      'ENTITIES',
      ...entities.split('\n').filter((line) => line !== ''),
      '0',
      'ENDSEC',
      '0',
      'EOF',
      '',
    ].join('\n'),
    'utf8',
  )

describe('probeOutline', () => {
  it('accepts .dxf regardless of case and rejects other extensions', () => {
    expect(probeOutline('board.dxf')).toBe(true)
    expect(probeOutline('BOARD.DXF')).toBe(true)
    expect(probeOutline('board.step')).toBe(false)
    expect(probeOutline('board')).toBe(false)
  })
})

describe('parseOutlineDxf entities', () => {
  it('reads LINE as segment', () => {
    const result = parseOutlineDxf(dxf(['0', 'LINE', '10', '0', '20', '0', '11', '40', '21', '0'].join('\n')))
    expect(result.drawings).toEqual([{ type: 'segment', start: [0, 0], end: [40, 0], width: 0.15 }])
    expect(result.warnings).toEqual([])
  })

  it('reads CIRCLE with radius', () => {
    const result = parseOutlineDxf(dxf(['0', 'CIRCLE', '10', '20', '20', '15', '40', '2.5'].join('\n')))
    expect(result.drawings).toEqual([{ type: 'circle', start: [20, 15], radius: 2.5, width: 0.15 }])
  })

  it('reads ARC with start / end angles', () => {
    const result = parseOutlineDxf(dxf(['0', 'ARC', '10', '20', '20', '15', '40', '5', '50', '0', '51', '90'].join('\n')))
    expect(result.drawings).toEqual([
      { type: 'arc', start: [20, 15], radius: 5, startangle: 0, endangle: 90, width: 0.15 },
    ])
  })

  it('reads a closed LWPOLYLINE as polygon', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'LWPOLYLINE', '90', '3', '70', '1', '10', '0', '20', '0', '10', '40', '20', '0', '10', '40', '20', '30'].join('\n')),
    )
    expect(result.drawings).toEqual([
      { type: 'polygon', filled: false, width: 0.15, polygons: [[[0, 0], [40, 0], [40, 30]]] },
    ])
  })

  it('reads an open LWPOLYLINE as chained segments', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'LWPOLYLINE', '90', '3', '70', '0', '10', '0', '20', '0', '10', '10', '20', '5', '10', '20', '20', '0'].join('\n')),
    )
    expect(result.drawings).toEqual([
      { type: 'segment', start: [0, 0], end: [10, 5], width: 0.15 },
      { type: 'segment', start: [10, 5], end: [20, 0], width: 0.15 },
    ])
  })

  it('reads POLYLINE with VERTEX entities (closing flag 70 = 1) as polygon', () => {
    const result = parseOutlineDxf(
      dxf(
        [
          '0',
          'POLYLINE',
          '70',
          '1',
          '0',
          'VERTEX',
          '10',
          '0',
          '20',
          '0',
          '0',
          'VERTEX',
          '10',
          '30',
          '20',
          '0',
          '0',
          'VERTEX',
          '10',
          '30',
          '20',
          '20',
          '0',
          'SEQEND',
        ].join('\n'),
      ),
    )
    expect(result.drawings).toEqual([{ type: 'polygon', filled: false, width: 0.15, polygons: [[[0, 0], [30, 0], [30, 20]]] }])
  })

  it('turns a bulged polyline segment into an arc (semicircle check)', () => {
    // bulge = 1 是半圆：从 (0,0) 逆时针到 (1,0)，圆心在弦中点，半径 0.5，
    // 起止角 180° → 360°（经过 270°，即 Y 向上坐标里的下半圆）
    const result = parseOutlineDxf(
      dxf(['0', 'LWPOLYLINE', '90', '2', '70', '0', '10', '0', '20', '0', '42', '1', '10', '1', '20', '0'].join('\n')),
    )
    expect(result.drawings).toEqual([
      { type: 'arc', start: [0.5, 0], radius: 0.5, startangle: 180, endangle: 360, width: 0.15 },
    ])
  })

  it('turns a quarter bulge into an arc with matching angles', () => {
    // bulge = tan(22.5°) ≈ 0.41421356：90° 圆弧。圆心在弦的左侧 (0.5, 0.5)，
    // 弧沿角度增大的方向从起点 (0,0)（−135°）画到终点 (1,0)（−45°），经过 270° 方向（弦的右侧）
    const result = parseOutlineDxf(
      dxf(
        [
          '0',
          'LWPOLYLINE',
          '90',
          '2',
          '70',
          '0',
          '10',
          '0',
          '20',
          '0',
          '42',
          '0.4142135623730951',
          '10',
          '1',
          '20',
          '0',
        ].join('\n'),
      ),
    )
    expect(result.drawings).toHaveLength(1)
    const arc = result.drawings[0]
    expect(arc.type).toBe('arc')
    if (arc.type !== 'arc') return
    expect(arc.radius).toBeCloseTo(0.707107, 5)
    expect(arc.start[0]).toBeCloseTo(0.5, 5)
    expect(arc.start[1]).toBeCloseTo(0.5, 5)
    expect(arc.startangle).toBeCloseTo(225, 3)
    expect(arc.endangle).toBeCloseTo(315, 3)
  })

  it('approximates a full ellipse as a closed polygon and warns', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'ELLIPSE', '10', '10', '20', '10', '11', '5', '21', '0', '40', '0.5', '41', '0', '42', '6.283185307179586'].join('\n')),
    )
    expect(result.drawings).toHaveLength(1)
    expect(result.drawings[0].type).toBe('polygon')
    if (result.drawings[0].type !== 'polygon') return
    // 顶点在 (5,10) 与 (15,10) 附近：长短轴分别是 5 与 2.5
    const xs = result.drawings[0].polygons[0].map((point) => point[0])
    const ys = result.drawings[0].polygons[0].map((point) => point[1])
    expect(Math.min(...xs)).toBeCloseTo(5, 3)
    expect(Math.max(...xs)).toBeCloseTo(15, 3)
    expect(Math.min(...ys)).toBeCloseTo(7.5, 3)
    expect(Math.max(...ys)).toBeCloseTo(12.5, 3)
    expect(result.warnings.some((warning) => warning.includes('椭圆'))).toBe(true)
  })

  it('approximates a partial ellipse as an open polyline and warns', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'ELLIPSE', '10', '10', '20', '10', '11', '5', '21', '0', '40', '0.5', '41', '0', '42', '1.5707963267948966'].join('\n')),
    )
    expect(result.drawings.every((drawing) => drawing.type === 'segment')).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('部分椭圆'))).toBe(true)
  })

  it('aggregates unsupported entity types into one warning', () => {
    const result = parseOutlineDxf(
      dxf(
        ['0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0', '0', 'INSERT', '2', 'SOME_BLOCK', '0', 'INSERT', '2', 'OTHER'].join('\n'),
      ),
    )
    expect(result.drawings).toHaveLength(1)
    expect(result.warnings.some((warning) => warning.includes('INSERT×2'))).toBe(true)
  })

  it('converts inches to mm when $INSUNITS = 1 and warns', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0.5'].join('\n'), ['9', '$INSUNITS', '70', '1'].join('\n')),
    )
    expect(result.drawings).toEqual([{ type: 'segment', start: [0, 0], end: [25.4, 12.7], width: 0.15 }])
    expect(result.warnings.some((warning) => warning.includes('inch'))).toBe(true)
  })

  it('treats a missing $INSUNITS as mm without warnings', () => {
    const result = parseOutlineDxf(dxf(['0', 'LINE', '10', '0', '20', '0', '11', '40', '21', '0'].join('\n')))
    expect(result.drawings[0]).toMatchObject({ end: [40, 0] })
    expect(result.warnings).toEqual([])
  })

  it('warns about unknown $INSUNITS values', () => {
    const result = parseOutlineDxf(
      dxf(['0', 'LINE', '10', '0', '20', '0', '11', '40', '21', '0'].join('\n'), ['9', '$INSUNITS', '70', '6'].join('\n')),
    )
    expect(result.warnings.some((warning) => warning.includes('$INSUNITS'))).toBe(true)
  })

  it('throws on binary DXF', () => {
    const binary = Buffer.concat([Buffer.from('AutoCAD Binary DXF\r\n\u001a\u0000', 'utf8'), Buffer.from([1, 2, 3])])
    expect(() => parseOutlineDxf(binary)).toThrowError(/二进制/)
  })

  it('throws on non-DXF content', () => {
    expect(() => parseOutlineDxf(Buffer.from('hello, not a dxf'))).toThrowError(/SECTION/)
  })

  it('throws when ENTITIES has no usable drawings', () => {
    expect(() => parseOutlineDxf(dxf(''))).toThrowError(/没有可用的板框图元/)
  })
})
