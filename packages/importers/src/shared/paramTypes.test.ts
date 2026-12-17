import { describe, expect, it } from 'vitest'

import { inferParamType, PARAM_TYPE_LABELS, type ParamType } from './paramTypes'

// 算子名 → 参数类型映射是规则中心的数据契约：
// 导入落库（extractType 列）、运行期参数提取（分派归一化器）、页面分组展示共用。
// 遗留 base_patterns.json 的全部 18 个算子名必须映射到非兜底类型。
describe('inferParamType', () => {
  const legacyOperators: Array<[string, ParamType]> = [
    ['电阻阻值标准化', 'resistance'],
    ['电阻公差标准化', 'tolerance'],
    ['电阻功率标准化', 'power'],
    ['电阻封装标准化', 'package'],
    ['电容容量标准化', 'capacitance'],
    ['电容公差标准化', 'tolerance'],
    ['电容电压标准化', 'voltage'],
    ['电容封装标准化', 'package'],
    ['电容温度特性标准化', 'temperatureCharacteristic'],
    ['电容寿命标准化', 'lifetime'],
    ['电容工作温度标准化', 'operatingTemperature'],
    ['分立式电压标准化', 'voltage'],
    ['分立式电流标准化', 'current'],
    ['分立式封装标准化', 'package'],
    ['电感量标准化', 'inductance'],
    ['电感公差标准化', 'tolerance'],
    ['电感额定电流标准化', 'current'],
    ['电感封装标准化', 'package'],
  ]

  it('maps every legacy operator name to its parameter type', () => {
    for (const [name, expected] of legacyOperators) {
      expect(inferParamType(name), name).toBe(expected)
    }
  })

  it('disambiguates working temperature before generic temperature rules', () => {
    // 工作温度 含“温度”但不含“温度特性”，应命中 operatingTemperature 而非误入其它温度类
    expect(inferParamType('电容工作温度标准化')).toBe('operatingTemperature')
    expect(inferParamType('电容温度特性标准化')).toBe('temperatureCharacteristic')
  })

  it('prefers inductance wording over resistance for 电感量', () => {
    expect(inferParamType('电感量标准化')).toBe('inductance')
  })

  it('falls back to generic regex for unknown operator names', () => {
    expect(inferParamType('自定义算子')).toBe('regex')
    expect(inferParamType('')).toBe('regex')
  })
})

describe('PARAM_TYPE_LABELS', () => {
  it('has a non-empty Chinese label for every ParamType', () => {
    const allTypes: ParamType[] = [
      'resistance',
      'capacitance',
      'inductance',
      'tolerance',
      'voltage',
      'current',
      'power',
      'package',
      'temperatureCharacteristic',
      'lifetime',
      'operatingTemperature',
      'regex',
    ]
    for (const type of allTypes) {
      expect(PARAM_TYPE_LABELS[type], type).toBeTruthy()
    }
  })
})
