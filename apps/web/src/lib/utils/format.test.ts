import { describe, expect, it } from 'vitest'

import { formatParameterValue } from './format'

describe('参数值展示格式化', () => {
  it('按工程记数归一阻值、容值、功率、电压', () => {
    expect(formatParameterValue('1000.000000R')).toBe('1 kΩ')
    expect(formatParameterValue('47000R')).toBe('47 kΩ')
    expect(formatParameterValue('0.100000W')).toBe('100 mW')
    expect(formatParameterValue('25.0000VDC')).toBe('25 V')
    // 半导体的反向重复峰值电压展示成 V；交流耐压展示时写明 VAC（它是另一个量）
    expect(formatParameterValue('100.0000VRRM')).toBe('100 V')
    expect(formatParameterValue('275.0000VAC')).toBe('275 VAC')
    expect(formatParameterValue('3.30000000V')).toBe('3.3 V')
  })

  it('带词头的单位先折算到基本单位再选合适词头', () => {
    expect(formatParameterValue('4.70000000uf')).toBe('4.7 µF')
    expect(formatParameterValue('0.10000000UF')).toBe('100 nF')
    expect(formatParameterValue('220.00000NF')).toBe('220 nF')
    expect(formatParameterValue('47pF')).toBe('47 pF')
    expect(formatParameterValue('16MHZ')).toBe('16 MHz')
  })

  it('区分大小写的词头：m 为毫、M 为兆', () => {
    expect(formatParameterValue('100mV')).toBe('100 mV')
    expect(formatParameterValue('1MV')).toBe('1 MV')
  })

  it('识别不了的串与零值原样或最小改动地返回', () => {
    expect(formatParameterValue('0603')).toBe('0603')
    expect(formatParameterValue('1206_3 / P(2.5)*d(0.45)')).toBe('1206_3 / P(2.5)*d(0.45)')
    expect(formatParameterValue('F')).toBe('F')
    expect(formatParameterValue('±1%')).toBe('±1%')
    expect(formatParameterValue('0R')).toBe('0 R')
    expect(formatParameterValue('贴片电阻 10K')).toBe('贴片电阻 10K')
  })
})
