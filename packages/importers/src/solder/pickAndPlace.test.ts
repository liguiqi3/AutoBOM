import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { parsePickAndPlace, probePickAndPlace, type SolderPlacement } from './pickAndPlace'

const buildXlsx = async (rows: Array<Array<string | number | null>>): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('PickPlace')
  for (const row of rows) sheet.addRow(row)
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('probePickAndPlace', () => {
  it('rejects unsupported extensions with a reason', async () => {
    const probe = await probePickAndPlace('board.pdf', Buffer.from('anything'))
    expect(probe).toMatchObject({ matched: false })
    expect(probe.reason).toContain('不支持的贴片坐标文件扩展名')
  })

  it('matches a csv with the pick and place headers', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\n'
    expect(await probePickAndPlace('board.csv', Buffer.from(csv))).toMatchObject({ matched: true })
  })

  it('reports a reason when the headers are missing', async () => {
    const csv = 'Foo,Bar\n1,2\n'
    const probe = await probePickAndPlace('board.csv', Buffer.from(csv))
    expect(probe.matched).toBe(false)
    expect(probe.reason).toContain('找不到贴片坐标表头')
  })

  it('reports a reason when the workbook is not valid xlsx', async () => {
    const probe = await probePickAndPlace('board.xlsx', Buffer.from('not a workbook'))
    expect(probe.matched).toBe(false)
    expect(probe.reason).toContain('读不出来')
  })
})

describe('parsePickAndPlace csv', () => {
  it('parses english headers with unit suffixes and quoted multi-ref cells', async () => {
    const csv = [
      'Designator,Footprint,Comment,Layer,Mid X (mm),Mid Y (mm),Rotation',
      '"R1,R2",0603,10k,T,1.5,2.5,90',
      'C1,C0603,"Cap, 100nF",B,3,4,0',
    ].join('\n')
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.sourceFormat).toBe('csv')
    expect(result.units).toBe('mm')
    expect(result.placements.map((placement) => [placement.ref, placement.x, placement.y, placement.layer, placement.rotation])).toEqual([
      ['R1', 1.5, 2.5, 'top', 90],
      ['R2', 1.5, 2.5, 'top', 90],
      ['C1', 3, 4, 'bottom', 0],
    ])
    expect(result.placements[2].comment).toBe('Cap, 100nF')
    // 多位号一格拆成多行：同一个位置出现两次
    expect(result.placements[0].x).toBe(result.placements[1].x)
  })

  it('warns when no unit declaration exists and defaults to mm', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.units).toBe('mm')
    expect(result.warnings.some((warning) => warning.includes('单位'))).toBe(true)
  })

  it('converts mil sources declared in the comment header to mm', async () => {
    const txt = ['## Pick and Place', '## Units: mils', 'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation', 'R1\t0603\t500\t320\tT\t90'].join('\n')
    const result = await parsePickAndPlace(Buffer.from(txt), 'board.txt')
    expect(result.units).toBe('mil')
    expect(result.placements[0]).toMatchObject({ x: 12.7, y: 8.128, rotation: 90, layer: 'top' })
  })

  it('converts inch sources to mm and says so', async () => {
    const csv = 'Units,inch\nDesignator,Footprint,Mid X,Mid Y\nR1,0603,1,0.5\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements[0]).toMatchObject({ x: 25.4, y: 12.7 })
    expect(result.warnings.some((warning) => warning.includes('inch'))).toBe(true)
  })

  it('accepts a per-row units column', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y,Units\nR1,0603,100,50,mils\nR2,0603,1,2,mm\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements[0].x).toBeCloseTo(2.54, 10)
    expect(result.placements[1].x).toBe(1)
  })

  it('keeps the first position for duplicated refs and warns', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\nR1,0603,9,9\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements).toHaveLength(1)
    expect(result.placements[0]).toMatchObject({ x: 1, y: 2 })
    expect(result.warnings.some((warning) => warning.includes('R1 重复'))).toBe(true)
  })

  it('skips rows without ref / footprint / numeric coordinates and warns', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\n,0603,1,1\nR2,,1,1\nR3,0603,abc,1\nR4,0603,5,5\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements.map((placement) => placement.ref)).toEqual(['R1', 'R4'])
    expect(result.warnings.some((warning) => warning.includes('跳过 3 行'))).toBe(true)
  })

  it('accepts a file without a footprint column: placements keep an empty footprint and it warns once', async () => {
    // 位号 + X、Y 是必需的；封装列没有时整份文件按空封装处理（板上是占位框），不是逐行报「位号或封装为空」
    const csv = 'Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,10,0,Top,0,10k\nC1,20,5,Bottom,90,100n\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements.map((placement) => [placement.ref, placement.footprint, placement.layer])).toEqual([
      ['R1', '', 'top'],
      ['C1', '', 'bottom'],
    ])
    expect(result.warnings.filter((warning) => warning.includes('没有封装列'))).toHaveLength(1)
    expect(result.warnings.some((warning) => warning.includes('跳过'))).toBe(false)
  })

  it('maps layer synonyms and warns about unrecognized values', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y,Layer\nR1,0603,1,2,T\nR2,0603,1,2,BottomLayer\nR3,0603,1,2,顶层\nR4,0603,1,2,背面\nR5,0603,1,2,Mystery\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements.map((placement) => placement.layer)).toEqual(['top', 'bottom', 'top', 'bottom', 'top'])
    expect(result.warnings.some((warning) => warning.includes('mystery'))).toBe(true)
  })

  it('defaults missing layer columns to top and warns once', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\nR2,0603,3,4\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements.every((placement) => placement.layer === 'top')).toBe(true)
    expect(result.warnings.filter((warning) => warning.includes('层列'))).toHaveLength(1)
  })

  it('defaults missing rotation to 0', async () => {
    const csv = 'Designator,Footprint,Mid X,Mid Y\nR1,0603,1,2\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    expect(result.placements[0].rotation).toBe(0)
  })

  it('throws a readable input error when the header is missing', async () => {
    await expect(parsePickAndPlace(Buffer.from('Foo,Bar\n1,2\n'), 'board.csv')).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('找不到贴片坐标表头'),
    })
  })

  it('throws for unsupported extensions', async () => {
    await expect(parsePickAndPlace(Buffer.from('x'), 'board.pdf')).rejects.toMatchObject({ status: 422 })
  })
})

describe('parsePickAndPlace txt named files with comma separated content', () => {
  it('falls back to csv when no whitespace header row exists (CAD exports often name a csv .txt)', async () => {
    const content = ['## Pick and Place', '## Units: mm', 'Designator,Footprint,Mid X,Mid Y,Layer,Comment', 'R1,0603,1,2,Top,"10k, 1%"', 'C1,C0603,3,4,Bottom,100n'].join('\r\n')
    expect(await probePickAndPlace('board.txt', Buffer.from(content))).toMatchObject({ matched: true })
    const result = await parsePickAndPlace(Buffer.from(content), 'board.txt')
    expect(result.sourceFormat).toBe('txt')
    expect(result.units).toBe('mm')
    expect(result.placements.map((placement) => [placement.ref, placement.x, placement.y, placement.layer, placement.comment])).toEqual([
      ['R1', 1, 2, 'top', '10k, 1%'],
      ['C1', 3, 4, 'bottom', '100n'],
    ])
  })

  it('still reports the missing header when a .txt has commas but no pick and place columns', async () => {
    const probe = await probePickAndPlace('board.txt', Buffer.from('Foo,Bar\n1,2\n'))
    expect(probe.matched).toBe(false)
    expect(probe.reason).toContain('找不到贴片坐标表头')
    await expect(parsePickAndPlace(Buffer.from('Foo,Bar\n1,2\n'), 'board.txt')).rejects.toMatchObject({ status: 422 })
  })

  it('keeps reading tab separated files by whitespace even when comment values contain commas', async () => {
    const txt = ['Designator\tFootprint\tMid X\tMid Y\tComment', 'R1\t0603\t1\t2\t10k, 1%', 'C1,C2\t0603\t3\t4\t100n'].join('\n')
    const result = await parsePickAndPlace(Buffer.from(txt), 'board.txt')
    expect(result.placements.map((placement) => placement.ref)).toEqual(['R1', 'C1', 'C2'])
    expect(result.placements[0].comment).toBe('10k, 1%')
  })
})

describe('parsePickAndPlace encodings', () => {
  it('decodes UTF-8 with BOM', async () => {
    const csv = '\uFEFFDesignator,Footprint,Mid X,Mid Y\nR1,0603,1,2\n'
    const result = await parsePickAndPlace(Buffer.from(csv, 'utf8'), 'board.csv')
    expect(result.placements[0].ref).toBe('R1')
  })

  it('decodes GBK Chinese headers and layer values', async () => {
    // 「位号,封装,中心X(mm),中心Y(mm),层\nR1,0603,1,2,顶层\n」的 GBK 字节（外部工具转的固定序列）
    const gbk = Buffer.from(
      'cebbbac52cb7e2d7b02cd6d0d0c458286d6d292cd6d0d0c459286d6d292cb2e30a52312c303630332c312c322cb6a5b2e30a',
      'hex',
    )
    const result = await parsePickAndPlace(gbk, 'board.csv')
    expect(result.placements[0]).toMatchObject({ ref: 'R1', footprint: '0603', x: 1, y: 2, layer: 'top' })
  })
})

describe('parsePickAndPlace xlsx', () => {
  it('parses a single sheet with a units row above the header', async () => {
    const buffer = await buildXlsx([
      ['单位', 'mm'],
      ['位号', '封装', '注释', '层', '中心X(mm)', '中心Y(mm)', '旋转'],
      ['R1', '0603', '10k', '顶层', 12.5, 8.2, 90],
      ['C1', '0603', '100nF', '底层', 18, 6, 0],
    ])
    const result = await parsePickAndPlace(buffer, 'board.xlsx')
    expect(result.sourceFormat).toBe('xlsx')
    expect(result.units).toBe('mm')
    expect(result.warnings.some((warning) => warning.includes('单位'))).toBe(false)
    expect(result.placements.map((placement) => [placement.ref, placement.x, placement.y, placement.layer])).toEqual([
      ['R1', 12.5, 8.2, 'top'],
      ['C1', 18, 6, 'bottom'],
    ])
  })

  it('warns when the units row is absent', async () => {
    const buffer = await buildXlsx([
      ['位号', '封装', '中心X(mm)', '中心Y(mm)'],
      ['R1', '0603', 1, 2],
    ])
    const result = await parsePickAndPlace(buffer, 'board.xlsx')
    expect(result.warnings.some((warning) => warning.includes('单位'))).toBe(true)
  })
})

describe('placement shape', () => {
  it('carries ref / footprint / x / y / layer / rotation / comment fields', async () => {
    const csv = 'Designator,Footprint,Comment,Mid X,Mid Y\nR1,0603,10k,1,2\n'
    const result = await parsePickAndPlace(Buffer.from(csv), 'board.csv')
    const placement: SolderPlacement = result.placements[0]
    expect(placement).toEqual({ ref: 'R1', footprint: '0603', x: 1, y: 2, layer: 'top', rotation: 0, comment: '10k' })
  })
})
