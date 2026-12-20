import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { parseSolderBom } from './solderBom'

const buildXlsx = async (rows: Array<Array<string | number | null>>): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOM')
  for (const row of rows) sheet.addRow(row)
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('parseSolderBom xlsx', () => {
  it('expands ref ranges, counts refs as quantity and keeps extra columns', async () => {
    const buffer = await buildXlsx([
      ['位号', '值', '封装', '数量', '备注'],
      ['R1-R3', '10k', '0603', null, '1%'],
      ['C1,C2', '100nF', '0603', 2, null],
      ['U1', 'MCU', 'SOT-23', 1, '主控'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows).toHaveLength(3)
    expect(result.rows[0]).toMatchObject({ refs: ['R1', 'R2', 'R3'], value: '10k', footprint: '0603', quantity: 3, extra: { 备注: '1%' } })
    expect(result.rows[1]).toMatchObject({ refs: ['C1', 'C2'], value: '100nF', quantity: 2 })
    expect(result.rows[2]).toMatchObject({ refs: ['U1'], value: 'MCU', quantity: 1, extra: { 备注: '主控' } })
    expect(result.warnings).toEqual([])
  })

  it('falls back to the comment column as the value column', async () => {
    const buffer = await buildXlsx([
      ['Designator', 'Comment', 'Package'],
      ['R1', '10k', '0603'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows[0]).toMatchObject({ value: '10k' })
  })

  it('splits a separate comment column from the value column', async () => {
    const buffer = await buildXlsx([
      ['Designator', 'Value', 'Comment', 'Package'],
      ['R1', '10k', '出厂校准电阻', '0603'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows[0]).toMatchObject({ value: '10k', comment: '出厂校准电阻' })
    expect(result.rows[0].extra).toEqual({})
  })

  it('keeps duplicate refs in the first row and warns', async () => {
    const buffer = await buildXlsx([
      ['位号', '值'],
      ['R1,C1', '10k'],
      ['R1', '其它'],
      ['C1', '其它'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].refs).toEqual(['R1', 'C1'])
    expect(result.warnings.filter((warning) => warning.includes('已经出现过'))).toHaveLength(2)
  })

  it('warns about ranges that cannot be expanded and keeps them whole', async () => {
    const buffer = await buildXlsx([
      ['位号', '值'],
      ['R1-C5', 'mix'],
      ['R201-R1', 'reversed'],
      [`R1-R${201}`, 'too wide'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows.map((row) => row.refs)).toEqual([['R1-C5'], ['R201-R1'], ['R1-R201']])
    expect(result.warnings.filter((warning) => warning.includes('不展开'))).toHaveLength(3)
  })

  it('skips rows without refs and warns', async () => {
    const buffer = await buildXlsx([
      ['位号', '值'],
      [null, '孤行'],
      ['R1', '10k'],
      [null, null, null],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows).toHaveLength(1)
    expect(result.warnings.some((warning) => warning.includes('跳过 1 行'))).toBe(true)
  })

  it('warns when a quantity cell is not a number and uses the ref count', async () => {
    const buffer = await buildXlsx([
      ['位号', '值', '数量'],
      ['R1,R2', '10k', '两只'],
    ])
    const result = await parseSolderBom(buffer, 'bom.xlsx')
    expect(result.rows[0].quantity).toBe(2)
    expect(result.warnings.some((warning) => warning.includes('数量'))).toBe(true)
  })

  it('throws a readable error when the ref column is missing', async () => {
    const buffer = await buildXlsx([
      ['值', '封装'],
      ['10k', '0603'],
    ])
    await expect(parseSolderBom(buffer, 'bom.xlsx')).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('位号'),
    })
  })

  it('throws for unsupported extensions', async () => {
    await expect(parseSolderBom(Buffer.from('x'), 'bom.pdf')).rejects.toMatchObject({ status: 422 })
  })
})

describe('parseSolderBom csv / txt', () => {
  it('parses english csv with ranges and extra columns', async () => {
    const csv = 'Designator,Value,Footprint,MPN\nR1-R2,10k,0603,RS-03K1002\nC1,100nF,0603,\n'
    const result = await parseSolderBom(Buffer.from(csv), 'bom.csv')
    expect(result.rows[0]).toMatchObject({ refs: ['R1', 'R2'], value: '10k', footprint: '0603', quantity: 2, extra: { MPN: 'RS-03K1002' } })
    // 空单元格不进 extra
    expect(result.rows[1].extra).toEqual({})
  })

  it('parses whitespace separated txt with ranges and spaces in refs', async () => {
    const txt = 'Designator Value Footprint\nR1-R2 10k 0603\nU1 MCU SOT-23\n'
    const result = await parseSolderBom(Buffer.from(txt), 'bom.txt')
    expect(result.rows.map((row) => row.refs)).toEqual([['R1', 'R2'], ['U1']])
  })

  it('throws when there is no ref column at all', async () => {
    await expect(parseSolderBom(Buffer.from('Foo,Bar\n1,2\n'), 'bom.csv')).rejects.toMatchObject({ status: 422 })
  })
})
