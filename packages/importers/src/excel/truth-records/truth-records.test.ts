import { describe, expect, it } from 'vitest'

import { normalize, validate } from './index'

describe('truth records importer', () => {
  it('builds input signature from client, refdes, category and package', () => {
    const [record] = normalize([
      {
        rowNo: 2,
        raw: { 客户名: 'Aurora', 位号RE: 'R\\d+', 类别确认: '电阻', 封装: '0805' },
      },
    ])

    expect(record.normalized.inputSignature).toBe('Aurora|R\\d+|电阻|0805')
    expect(record.normalized.category).toBe('电阻')
    expect(record.dedupeKey).toBe('Aurora|R\\d+|电阻|0805')
  })

  it('filters empty signature parts like the importer does', () => {
    const [record] = normalize([{ rowNo: 3, raw: { 客户名: 'Aurora', 位号RE: 'BAT', 类别确认: '线材' } }])
    expect(record.normalized.inputSignature).toBe('Aurora|BAT|线材')
  })

  it('flags rows without any signature content', () => {
    const [record] = validate(normalize([{ rowNo: 4, raw: { 备注: '空行' } }]))
    expect(record.validationErrors).toHaveLength(1)
    expect(record.validationErrors[0].message).toContain('真值输入签名')
  })

  it('reads the optional expected material column; the key is left out when the column is missing or the cell is empty', () => {
    const [bound, blank, missing] = normalize([
      { rowNo: 2, raw: { 客户名: 'Aurora', 位号RE: 'R\\d+', 类别确认: '电阻', 封装: '0603', 期望物料: ' AB00000000001 ' } },
      { rowNo: 3, raw: { 客户名: 'Aurora', 位号RE: 'C\\d+', 类别确认: '电容', 封装: '0805', 期望物料: '   ' } },
      { rowNo: 4, raw: { 客户名: 'Aurora', 位号RE: 'L\\d+', 类别确认: '电感', 封装: '0603' } },
    ])
    // 去掉首尾空白；签名与去重键不含这一列
    expect(bound.normalized.expectedMaterialText).toBe('AB00000000001')
    expect(bound.normalized.inputSignature).toBe('Aurora|R\\d+|电阻|0603')
    expect(blank.normalized).not.toHaveProperty('expectedMaterialText')
    expect(missing.normalized).not.toHaveProperty('expectedMaterialText')
    // 换成物料是应用里的事：导入器不填物料的 ID
    expect(bound.normalized).not.toHaveProperty('expectedMaterial')
  })

  it('also accepts 期望物料编码 as the header, and reads a numeric cell as text', () => {
    const [record] = normalize([{ rowNo: 5, raw: { 客户名: 'Aurora', 位号RE: 'R\\d+', 类别确认: '电阻', 期望物料编码: 1001 } }])
    expect(record.normalized.expectedMaterialText).toBe('1001')
  })
})
