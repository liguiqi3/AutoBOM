import { describe, expect, it } from 'vitest'

import { packageFamilyOf } from './packageFamily'

describe('封装族：尺寸码、公制换算与字母族', () => {
  it('英制尺寸码（原文或键、带厚度码都算）', () => {
    for (const size of ['01005', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512']) {
      expect(packageFamilyOf(size)).toEqual({ kind: 'size', family: size })
    }
    // 与封装键同一道归一：四位尺寸码后面接的厚度码吞掉
    expect(packageFamilyOf('0603_06')).toEqual({ kind: 'size', family: '0603' })
    expect(packageFamilyOf('1206-075')).toEqual({ kind: 'size', family: '1206' })
    expect(packageFamilyOf(' 0805 ')).toEqual({ kind: 'size', family: '0805' })
    expect(packageFamilyOf('sod-123')).toEqual({ kind: 'family', family: 'SOD' })
  })

  it('公制尺寸码换成英制档（1005 是英制 0402，不是 0201：0.6×0.3 的英制 0201 对应公制 0603）', () => {
    expect(packageFamilyOf('1005')).toEqual({ kind: 'size', family: '0402' })
    expect(packageFamilyOf('1608')).toEqual({ kind: 'size', family: '0603' })
    expect(packageFamilyOf('2012')).toEqual({ kind: 'size', family: '0805' })
    expect(packageFamilyOf('3216')).toEqual({ kind: 'size', family: '1206' })
    expect(packageFamilyOf('3225')).toEqual({ kind: 'size', family: '1210' })
    expect(packageFamilyOf('4532')).toEqual({ kind: 'size', family: '1812' })
    expect(packageFamilyOf('5025')).toEqual({ kind: 'size', family: '2010' })
    expect(packageFamilyOf('6432')).toEqual({ kind: 'size', family: '2512' })
  })

  it('字母族按开头认，长的在前；别名折到所属族', () => {
    expect(packageFamilyOf('SOT-23')).toEqual({ kind: 'family', family: 'SOT' })
    expect(packageFamilyOf('sot235')).toEqual({ kind: 'family', family: 'SOT' })
    expect(packageFamilyOf('TSOT23')).toEqual({ kind: 'family', family: 'SOT' })
    expect(packageFamilyOf('TSSOP10')).toEqual({ kind: 'family', family: 'TSSOP' })
    expect(packageFamilyOf('SSOP16')).toEqual({ kind: 'family', family: 'SSOP' })
    expect(packageFamilyOf('HVSSOP-8')).toEqual({ kind: 'family', family: 'SSOP' })
    expect(packageFamilyOf('MSOP8')).toEqual({ kind: 'family', family: 'MSOP' })
    expect(packageFamilyOf('SOIC8')).toEqual({ kind: 'family', family: 'SOP' })
    expect(packageFamilyOf('SOP-8')).toEqual({ kind: 'family', family: 'SOP' })
    expect(packageFamilyOf('LQFP64')).toEqual({ kind: 'family', family: 'LQFP' })
    expect(packageFamilyOf('QFP44')).toEqual({ kind: 'family', family: 'QFP' })
    expect(packageFamilyOf('TQFP-48')).toEqual({ kind: 'family', family: 'QFP' })
    expect(packageFamilyOf('QFN32')).toEqual({ kind: 'family', family: 'QFN' })
    expect(packageFamilyOf('DFN2020')).toEqual({ kind: 'family', family: 'DFN' })
    expect(packageFamilyOf('BGA-256')).toEqual({ kind: 'family', family: 'BGA' })
    expect(packageFamilyOf('FBGA100')).toEqual({ kind: 'family', family: 'BGA' })
    expect(packageFamilyOf('LGA12')).toEqual({ kind: 'family', family: 'LGA' })
    expect(packageFamilyOf('TO220')).toEqual({ kind: 'family', family: 'TO' })
    expect(packageFamilyOf('TO-252')).toEqual({ kind: 'family', family: 'TO' })
    expect(packageFamilyOf('DPAK')).toEqual({ kind: 'family', family: 'DPAK' })
    expect(packageFamilyOf('D2PAK')).toEqual({ kind: 'family', family: 'D2PAK' })
    expect(packageFamilyOf('DIP8')).toEqual({ kind: 'family', family: 'DIP' })
    expect(packageFamilyOf('PDIP-16')).toEqual({ kind: 'family', family: 'DIP' })
    expect(packageFamilyOf('SIP-4')).toEqual({ kind: 'family', family: 'SIP' })
    expect(packageFamilyOf('MELF')).toEqual({ kind: 'family', family: 'MELF' })
    expect(packageFamilyOf('MINIMELF')).toEqual({ kind: 'family', family: 'MELF' })
    expect(packageFamilyOf('MICROMELF')).toEqual({ kind: 'family', family: 'MELF' })
  })

  it('认不出与没有封装的给 none', () => {
    expect(packageFamilyOf('')).toEqual({ kind: 'none', family: '' })
    expect(packageFamilyOf('N/A')).toEqual({ kind: 'none', family: '' })
    expect(packageFamilyOf('无')).toEqual({ kind: 'none', family: '' })
    expect(packageFamilyOf('/')).toEqual({ kind: 'none', family: '' })
    // 不是尺寸码开头的客户代号与描述不硬认
    expect(packageFamilyOf('RELAYLD1')).toEqual({ kind: 'none', family: '' })
    expect(packageFamilyOf('LED-英制0603方顶')).toEqual({ kind: 'none', family: '' })
    expect(packageFamilyOf('l(1.0)')).toEqual({ kind: 'none', family: '' })
  })
})
