import { describe, expect, it } from 'vitest'

import { packageKeyOf } from './packageKey'

describe('封装键：行的封装与物料库的封装按键比', () => {
  it('只差大小写与分隔符的写法是同一个封装', () => {
    const same = [
      ['SOT-23', 'SOT23'],
      ['sot23', 'SOT23'],
      ['Sot_23', 'SOT23'],
      ['sod323', 'SOD-323'],
      ['DO214AA', 'DO-214AA'],
      ['so8', 'SO8'],
      ['so14', 'SO-14'],
      ['Axial', 'AXIAL'],
      ['P(5)*d(0.6)', 'p(5)*d(0.6)'],
      ['d(0.65)', 'd( 0.65)'],
      ['d(0.65)', 'd(0.65 )'],
      ['_0603_', '0603'],
      [' 0805 ', '0805'],
      ['SOT23-5', 'SOT-23-5'],
      ['sot23_5', 'SOT235'],
    ]
    for (const [left, right] of same) expect(packageKeyOf(left), `${left} 与 ${right}`).toBe(packageKeyOf(right))
    expect(packageKeyOf('SOT-23')).toBe('SOT23')
    expect(packageKeyOf('P(5)*d(0.6)')).toBe('P(5)*D(0.6)')
    expect(packageKeyOf('_SOT-323')).toBe('SOT323')
  })

  it('封装不同的写法键也不同：脚数、后缀、尺寸码都不能并', () => {
    const different = [
      ['SOT-23-5', 'SOT-23'],
      ['SOT23-5', 'SOT-23-6'],
      ['SOD-123', 'SOD-123FL'],
      ['SOD-323', 'SOD-323F'],
      ['0603', '0805'],
      ['SOT-353', 'SC70'],
      ['SO8', 'SOIC-8'],
      ['TO-252-2', 'TO-252'],
      ['SOT-89-3', 'SOT-89'],
    ]
    for (const [left, right] of different) expect(packageKeyOf(left), `${left} 与 ${right}`).not.toBe(packageKeyOf(right))
  })

  it('尺寸码后面接厚度码的按尺寸码算；尺寸码之间要有分隔符，厚度码是数字', () => {
    expect(packageKeyOf('0603_06')).toBe('0603')
    expect(packageKeyOf('1206_075')).toBe('1206')
    expect(packageKeyOf('0805-155')).toBe('0805')
    expect(packageKeyOf('1210 30')).toBe('1210')
    expect(packageKeyOf('1206_3')).toBe('1206')
    expect(packageKeyOf('_0603_06')).toBe('0603')
    expect(packageKeyOf('0603_0.6')).toBe('0603')
    expect(packageKeyOf('0603_06')).toBe(packageKeyOf('0603'))
    expect(packageKeyOf('2520_10')).toBe('2520')
    expect(packageKeyOf('1206-8')).toBe('1206')
    // 中间没有分隔符的不算：那可能是另一种封装的编码
    expect(packageKeyOf('060306')).toBe('060306')
    // 厚度码后面还有别的也不算
    expect(packageKeyOf('0603_06L')).toBe('060306L')
    // 2010、2512、1812 这些尺寸码本身照旧；不是四位的也不按尺寸码处理
    expect(packageKeyOf('2010')).toBe('2010')
    expect(packageKeyOf('2512')).toBe('2512')
    expect(packageKeyOf('5630')).toBe('5630')
    expect(packageKeyOf('060_06')).toBe('06006')
  })

  it('没有封装的写法键是空的', () => {
    for (const value of [undefined, null, '', '   ', '/', '//', '-', '--', '_', '__', '.', '()', '*', '/ -', ')', '0']) {
      expect(packageKeyOf(value), String(value)).toBe('')
    }
    for (const value of ['no_package', 'NO_PACKAGE', 'no-package', '数据缺失', 'n.v.', 'N.V.', 'N/A', 'na', 'None', 'null', '无', ' NO_PACKAGE ']) {
      expect(packageKeyOf(value), String(value)).toBe('')
    }
  })

  it('点号不当分隔符：尺寸式写法里的小数点保留', () => {
    expect(packageKeyOf('l(1.0)')).toBe('L(1.0)')
    expect(packageKeyOf('l(10)')).toBe('L(10)')
    expect(packageKeyOf('P(2.5)*d(0.5)')).toBe('P(2.5)*D(0.5)')
    expect(packageKeyOf('P(2.54)*d(0.5)')).toBe('P(2.54)*D(0.5)')
  })

  it('描述文字、客户代号原样当键（去掉分隔符），不会误并', () => {
    expect(packageKeyOf('relay_ld1')).toBe('RELAYLD1')
    expect(packageKeyOf('PTH, Wire-to-Board DIP HEADER, MALE, 0°, Pitch=2.54mm, Single Row')).toBe('PTH,WIRETOBOARDDIPHEADER,MALE,0°,PITCH=2.54MM,SINGLEROW')
    expect(packageKeyOf('SMA, DO214AC')).toBe('SMA,DO214AC')
    expect(packageKeyOf('C_8x18_h14_R15||C_9x18_h17.5_R15')).toBe('C8X18H14R15||C9X18H17.5R15')
    expect(packageKeyOf('LED-英制0603方顶')).toBe('LED英制0603方顶')
  })

  it('不是文字的输入先转成文字再算', () => {
    expect(packageKeyOf(1206)).toBe('1206')
    expect(packageKeyOf(1206)).toBe(packageKeyOf('1206'))
  })
})
