import { describe, expect, it } from 'vitest'

import { extractPackageFromDescription, extractParameterHints, normalizePackage, packageHintOf } from './paramExtract'

describe('封装格原文的归一', () => {
  it('尺寸码：三位写法补成四位，认得出英文大小写', () => {
    expect(normalizePackage('603')).toBe('0603')
    expect(normalizePackage(' 0805 ')).toBe('0805')
    expect(normalizePackage('1206')).toBe('1206')
    expect(normalizePackage('Cap 0402')).toBe('0402')
  })

  it('带名字的封装：认出名字，统一成大写', () => {
    expect(normalizePackage('sot23')).toBe('SOT23')
    expect(normalizePackage('SOP-8')).toBe('SOP-8')
    expect(normalizePackage('TSSOP14')).toBe('TSSOP14')
    expect(normalizePackage('DIP-8')).toBe('DIP-8')
  })

  it('带脚数的 SOT-23、SOT-223 不再截短：五脚的 SOT-23-5 与三脚的 SOT-23 是两个封装', () => {
    expect(normalizePackage('SOT-23-5')).toBe('SOT-23-5')
    expect(normalizePackage('SOT23-5')).toBe('SOT23-5')
    expect(normalizePackage('sot-235')).toBe('SOT-235')
    expect(normalizePackage('SOT-23-5L')).toBe('SOT-23-5L')
    expect(normalizePackage('SOT-23-6')).toBe('SOT-23-6')
    expect(normalizePackage('SOT-223-3')).toBe('SOT-223-3')
    // 三脚的照旧
    expect(normalizePackage('SOT-23')).toBe('SOT-23')
    expect(normalizePackage('SOT23')).toBe('SOT23')
  })

  it('脚数后面还跟着别的字的不当成脚数：SOT-23-5V 里的 5V 是电压', () => {
    expect(normalizePackage('SOT-23-5V')).toBe('SOT-23')
    expect(normalizePackage('SOT-23-100mA')).toBe('SOT-23')
  })

  it('认不出的写法整格保留：下划线连着的尺寸码与厚度码、客户代号、大小写都照原样', () => {
    expect(normalizePackage('0603_06')).toBe('0603_06')
    expect(normalizePackage('_0603_')).toBe('_0603_')
    expect(normalizePackage('sod323')).toBe('sod323')
    expect(normalizePackage('relay_ld1')).toBe('relay_ld1')
  })
})

describe('匹配用的封装提示：只留认得出的封装名，或封装格里短短的一个写法', () => {
  it('封装格里短短的一个写法照原来的办法归一，认不出的整格照留', () => {
    expect(packageHintOf('sod323')).toBe('sod323')
    expect(packageHintOf('relay_ld1')).toBe('relay_ld1')
    expect(packageHintOf('HWQFN(32)')).toBe('HWQFN(32)')
    expect(packageHintOf('0603_06')).toBe('0603_06')
    expect(packageHintOf('Cap 0402')).toBe('0402')
  })

  it('短短的写法是复合写法时不从里面再抠封装名：库里写成 SMB(DO-214AA) 的要能对上', () => {
    expect(packageHintOf('SMB (DO-214AA)')).toBe('SMB (DO-214AA)')
    expect(packageHintOf('DO-214AC(SMA)')).toBe('DO-214AC(SMA)')
    expect(packageHintOf('sot23_5')).toBe('sot23_5')
  })

  it('封装格里写着一句话的，认出里面的封装名', () => {
    expect(packageHintOf('SMD, SOD-123, SMALL SIGNAL DIODE')).toBe('SOD-123')
    expect(packageHintOf('VISH\\N-MOSFET SO-8 Si4840BDY-T1-GE3_19A/40V')).toBe('SO-8')
    expect(packageHintOf('SMD, PG_TO252-5, 1.5A, LOW DROPOUT POSITIVE VOLTAGE REGULATOR')).toBe('TO252-5')
    expect(packageHintOf('MPS\\IC SOIC-8 EP MP24833-AGN-Z 内置电阻R1=2K2,R2=10K')).toBe('SOIC-8')
    expect(packageHintOf('DIODE, Signal, 75V 150mA SOD-123')).toBe('SOD-123')
  })

  it('封装格里像一句话的、或者太长的，又认不出封装名的，不算封装', () => {
    expect(packageHintOf('PTH, Wire-to-Board DIP HEADER, MALE, 0°, Pitch=2.54mm, Single Row')).toBeUndefined()
    expect(packageHintOf('STICK DOW CORNING® 744 ADHESIVE SEALANT WHITE')).toBeUndefined()
    expect(packageHintOf('贴片电阻 10K 1%')).toBeUndefined()
    // 短短的、只有两个词，但带着逗号：是一句话的开头，不是封装
    expect(packageHintOf('插件,卧式')).toBeUndefined()
    expect(packageHintOf('YAGE\\0603100NKX7R50VDC_CC0603KRX7R9BB104')).toBeUndefined()
    expect(packageHintOf('C_8x18_h14_R15||C_9x18_h17.5_R15')).toBeUndefined()
    expect(packageHintOf('DIOD\\NPNSOT-230.1A/50VDDTC143ECA-7-F_内置电阻R1=R2=4K7')).toBeUndefined()
  })

  it('空值与占位符不算封装', () => {
    expect(packageHintOf(undefined)).toBeUndefined()
    expect(packageHintOf('')).toBeUndefined()
    expect(packageHintOf('/')).toBeUndefined()
    expect(packageHintOf('无')).toBeUndefined()
  })

  it('从一段文字里找封装：只认得出封装名才算有，整段描述不留在封装里', () => {
    expect(extractPackageFromDescription('贴片电阻 10K 1%')).toBeUndefined()
    expect(extractPackageFromDescription('2.2UF')).toBeUndefined()
    expect(extractPackageFromDescription('PTH, Wire-to-Board DIP HEADER, MALE, 0°, Pitch=2.54mm, Single Row')).toBeUndefined()
    expect(extractPackageFromDescription('LDO 3.3V 150mA SOT-23')).toBe('SOT-23')
    expect(extractPackageFromDescription('Amp,2.5~ 5.5V,8MHz,SOT-23-5,125C')).toBe('SOT-23-5')
    expect(extractPackageFromDescription('贴片电阻 10K 1% 0603')).toBe('0603')
  })

  it('库里常见的家族都认得：二极管、三极管、集成电路与径向引线元件', () => {
    expect(extractPackageFromDescription('TVS SOD-123F 14V/200W SZSMF14AT1G')).toBe('SOD-123F')
    expect(extractPackageFromDescription('RECT DO-214AC(SMA) RS1K-E3/61T 1A/800V')).toBe('DO-214AC')
    expect(extractPackageFromDescription('NPN SOT-416FL 0.1A/50V')).toBe('SOT-416FL')
    expect(extractPackageFromDescription('TRIAC TO-220AB 8A/600V')).toBe('TO-220AB')
    expect(extractPackageFromDescription('BUF SC70-5')).toBe('SC70')
    expect(extractPackageFromDescription('MCU LQFP-44 10x10mm Pitch 0.80mm')).toBe('LQFP-44')
    expect(extractPackageFromDescription('EEPROM 16Gb FBGA96 H5ANAG8NCJR')).toBe('FBGA96')
    expect(extractPackageFromDescription('C-AL RAD10*12.5 470U')).toBe('RAD10')
  })

  it('不带数字的封装名认得三族：SMA 一族（带后缀）、DPAK 一族、MELF 一族', () => {
    expect(extractPackageFromDescription('SBD SMA 2A/100V SK210A')).toBe('SMA')
    expect(extractPackageFromDescription('SBD SMB 4A/200V VSSB420S-M3/5BT')).toBe('SMB')
    expect(extractPackageFromDescription('ER3D/MURS320/SMC')).toBe('SMC')
    expect(extractPackageFromDescription('SBD SMAF 2A/100V B2100AF-13')).toBe('SMAF')
    expect(extractPackageFromDescription('TVS SMBJ 400W')).toBe('SMBJ')
    expect(extractPackageFromDescription('S1MF-1A/1000V&(SMA-FL)')).toBe('SMA-FL')
    expect(extractPackageFromDescription('SMA - FL 1A')).toBe('SMA-FL')
    expect(extractPackageFromDescription('DIODE SMBflat')).toBe('SMBFLAT')
    expect(extractPackageFromDescription('FET, NMOS, 650V 9A DPAK')).toBe('DPAK')
    expect(extractPackageFromDescription('MOSFET N-CH 40V 557A D2PAK-7')).toBe('D2PAK')
    expect(extractPackageFromDescription('FET D - PAK 30V')).toBe('D-PAK')
    expect(extractPackageFromDescription('RES 10K 1% MINI-MELF')).toBe('MINI-MELF')
    expect(extractPackageFromDescription('RES 10K 1% Minimelf')).toBe('MINIMELF')
    expect(extractPackageFromDescription('RES 10K 1% MICRO MELF')).toBe('MICROMELF')
    expect(extractPackageFromDescription('DIODE LL34 MELF 1N4148')).toBe('MELF')
    // 「家族 + 数字」的写法优先，不带数字的封装名只在认不出它时才用：
    // 同一个封装的两个名字都写着（「SMA, DO214AC」）时认后面那个，与只写了 DO214AC 的行对得上
    expect(extractPackageFromDescription('RECT DO-214AC(SMA) S1M')).toBe('DO-214AC')
    expect(extractPackageFromDescription('RECT SMA(DO-214AC) S1M')).toBe('DO-214AC')
    expect(extractPackageFromDescription('SMD SMA, DO214AC 1A')).toBe('DO214AC')
    expect(extractPackageFromDescription('SMD SMA 1A')).toBe('SMA')
  })

  it('不带数字的封装名：前后紧挨着字母或数字的不算，词表里不是封装的词不认', () => {
    expect(extractPackageFromDescription('DIOT\\RECTSMA1A/1000VS1M')).toBeUndefined()
    expect(extractPackageFromDescription('TVS SMAJ5.0A')).toBeUndefined()
    expect(extractPackageFromDescription('TRANSFORMER 113')).toBeUndefined()
    expect(extractPackageFromDescription('SMD 1N4148')).toBeUndefined()
    expect(extractPackageFromDescription('SAME AS ABOVE')).toBeUndefined()
    expect(extractPackageFromDescription('DPAKAGE SEALANT')).toBeUndefined()
  })

  it('一句话里认封装名时，客户在封装名后面自己加的注记不跟着进提示', () => {
    expect(extractPackageFromDescription('TRIAC sot223_3pin 1A')).toBe('SOT223')
    expect(extractPackageFromDescription('MCU qfp120_05_170')).toBe('QFP120')
    expect(extractPackageFromDescription('DIODE DFN5*6-8')).toBe('DFN5')
  })

  it('脚数是封装名的一部分：连字符与下划线都认，脚数后面跟着别的字的不算脚数', () => {
    expect(extractPackageFromDescription('NPN SOT - 23 - 5 内置电阻')).toBe('SOT-23-5')
    expect(extractPackageFromDescription('NPN sot23_5 内置电阻')).toBe('SOT23_5')
    expect(extractPackageFromDescription('LDO SOT-23-5L 3.3V')).toBe('SOT-23-5L')
    expect(extractPackageFromDescription('LDO SOT-23-5V 3.3V')).toBe('SOT-23')
    expect(extractPackageFromDescription('LDO SOT-23-100mA')).toBe('SOT-23')
  })

  it('封装名前后紧挨着字母或数字的不算，数字后面紧跟小数点的不算', () => {
    expect(extractPackageFromDescription('DIOD\\NPNSOT-230.1A/50VDDTC143ECA-7-F')).toBeUndefined()
    expect(extractPackageFromDescription('BOUR\\INDRAD8.7*10(P=5)3R3uHM3.6A')).toBeUndefined()
    expect(extractPackageFromDescription('ISO-9001 认证')).toBeUndefined()
    expect(extractPackageFromDescription('PHOTO-220 贴片')).toBeUndefined()
    expect(extractPackageFromDescription('LDO SOT-230.1A/50V')).toBeUndefined()
  })

  it('归一之后的文字在连字符两边补了空格，照样认得出，提示里不留空白', () => {
    expect(extractPackageFromDescription('ZEN SOD - 123F 10V')).toBe('SOD-123F')
    expect(extractPackageFromDescription('MCU LQFP - 44')).toBe('LQFP-44')
  })

  it('整份参数提示：封装格里是一句话又认不出封装名的，不带封装；封装格空着时从描述里认', () => {
    const prose = 'PTH, RADIAL, D=9mm, H=13mm, W=5mm, PITCH=10mm, SAFETY CERAMIC'
    expect(extractParameterHints({ text: prose, packageRaw: prose }).package).toBeUndefined()
    expect(extractParameterHints({ text: '贴片电阻 10k 1%', packageRaw: '贴片电阻 10K 1%' }).package).toBeUndefined()
    expect(extractParameterHints({ text: 'LDO 3.3V 150mA SOT-23' }).package).toBe('SOT-23')
    expect(extractParameterHints({ text: '贴片电阻 100k 5%', packageRaw: 'SMD, SOD-123, SMALL SIGNAL DIODE' }).package).toBe('SOD-123')
    expect(extractParameterHints({ text: '贴片电阻 100k', packageRaw: '0603_06' })).toMatchObject({
      package: '0603_06',
      resistance: '100000.000000R',
    })
  })
})

describe('耐压的单位：交流如实归 VAC，写了 VRRM 的照留，其余归 VDC', () => {
  it('交流的几种写法都归 VAC：VAC、V AC、V-AC、AC 写在数字前面', () => {
    expect(extractParameterHints({ text: '安规电容 0.47uF 275VAC X2' }).voltage).toBe('275.0000VAC')
    expect(extractParameterHints({ text: 'CAP 0.33uF 250V AC' }).voltage).toBe('250.0000VAC')
    expect(extractParameterHints({ text: 'Film cap 305V-AC' }).voltage).toBe('305.0000VAC')
    expect(extractParameterHints({ text: 'AC 220V input' }).voltage).toBe('220.0000VAC')
    expect(extractParameterHints({ text: 'AC250V' }).voltage).toBe('250.0000VAC')
    expect(extractParameterHints({ text: 'vac 100 v' }).voltage).toBe('100.0000VDC')
  })

  it('字母与数字连着写的交流耐压也认（安规电容的描述常这么写）；直流的写法仍然要求数字前面是一个完整的词', () => {
    expect(extractParameterHints({ text: 'EXCAP\\X2RADB15470NM305VAC_18*9*17.5' }).voltage).toBe('305.0000VAC')
    expect(extractParameterHints({ text: 'EXCAP\\X2RADB15470NK275VAC_L=4mm' }).voltage).toBe('275.0000VAC')
    // 料号里的数字后面虽然跟着 V，但数字不是独立的词：不当成耐压
    expect(extractParameterHints({ text: '0603B104K500CT' }).voltage).toBeUndefined()
    expect(extractParameterHints({ text: 'GRM188R71H104KA93D' }).voltage).toBeUndefined()
  })

  it('写了 VRRM 的照留；V、VDC 与不带单位的电压都归 VDC', () => {
    expect(extractParameterHints({ text: 'DIODE 100VRRM SMA' }).voltage).toBe('100.0000VRRM')
    expect(extractParameterHints({ text: '整流二极管 1000V' }).voltage).toBe('1000.0000VDC')
    expect(extractParameterHints({ text: 'MOSFET 100VDC N-channel' }).voltage).toBe('100.0000VDC')
    expect(extractParameterHints({ text: 'Cap 50v' }).voltage).toBe('50.0000VDC')
    expect(extractParameterHints({ text: 'TVS 5.6V' }).voltage).toBe('5.6000VDC')
  })

  it('「AC/DC」这类不是交流耐压的写法不认；单词里的 AC、AC 后面紧跟别的字母或符号的不认', () => {
    expect(extractParameterHints({ text: 'AC/DC 12V' }).voltage).toBe('12.0000VDC')
    expect(extractParameterHints({ text: 'AC-DC 12V' }).voltage).toBe('12.0000VDC')
    expect(extractParameterHints({ text: 'BLACK 5V' }).voltage).toBe('5.0000VDC')
    // 写了安规等级、耐压不带单位的，照「不带单位的电压归 VDC」，不从等级去推断交流
    expect(extractParameterHints({ text: 'X2 0.47uF 275V' }).voltage).toBe('275.0000VDC')
  })
})

describe('容值与电感的单位不分大小写', () => {
  it('大写的微法、纳法、皮法读得出：只写了大写单位的行原先读不出容值', () => {
    expect(extractParameterHints({ text: '2.2UF' }).capacitance).toBe('2.200000000uf')
    expect(extractParameterHints({ text: '1.0UF' }).capacitance).toBe('1.000000000uf')
    expect(extractParameterHints({ text: '100UF 16V' }).capacitance).toBe('100.000000000uf')
    expect(extractParameterHints({ text: '100NF' }).capacitance).toBe('0.100000000uf')
    expect(extractParameterHints({ text: '22PF' }).capacitance).toBe('0.000022000uf')
    expect(extractParameterHints({ text: '10Pf' }).capacitance).toBe('0.000010000uf')
    // 原来认得的写法照旧
    expect(extractParameterHints({ text: '2.2uF' }).capacitance).toBe('2.200000000uf')
    expect(extractParameterHints({ text: '2.2µf' }).capacitance).toBe('2.200000000uf')
    expect(extractParameterHints({ text: '100nF' }).capacitance).toBe('0.100000000uf')
  })

  it('大写的电感单位读得出', () => {
    expect(extractParameterHints({ text: '10UH' }).inductance).toBe('0.010000000000mH')
    expect(extractParameterHints({ text: '4.7UH 1A' }).inductance).toBe('0.004700000000mH')
    expect(extractParameterHints({ text: '100NH' }).inductance).toBe('0.000100000000mH')
    expect(extractParameterHints({ text: '2.2MH' }).inductance).toBe('2.200000000000mH')
    expect(extractParameterHints({ text: '4.7uH' }).inductance).toBe('0.004700000000mH')
  })

  it('单位后面紧挨着字母或数字的不算：料号里的数字不当成容值', () => {
    expect(extractParameterHints({ text: '10UFC1' }).capacitance).toBeUndefined()
    expect(extractParameterHints({ text: '2.2UF50V' }).capacitance).toBeUndefined()
  })
})
