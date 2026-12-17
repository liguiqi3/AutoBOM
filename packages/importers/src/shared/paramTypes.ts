// 参数算子类型体系（v0.5.2 规则中心）：
// 遗留 base_patterns.json 的算子名（电阻阻值标准化 / 电容容量标准化 …）本身携带参数类型语义，
// 这里提供统一的 名称→参数类型 推断，供正则导入落库与运行期参数提取共用。
export type ParamType =
  | 'resistance'
  | 'capacitance'
  | 'inductance'
  | 'tolerance'
  | 'voltage'
  | 'current'
  | 'power'
  | 'package'
  | 'temperatureCharacteristic'
  | 'lifetime'
  | 'operatingTemperature'
  | 'regex'

// 名称里的参数类型关键词，按顺序匹配、先命中者生效。
// 推断规则与界面提示共用这份清单：算子名称不含其中任何关键词时会被当成通用正则，导入时被跳过
export const PARAM_TYPE_KEYWORDS: ReadonlyArray<readonly [keyword: string, type: ParamType]> = [
  ['温度特性', 'temperatureCharacteristic'],
  ['工作温度', 'operatingTemperature'],
  ['寿命', 'lifetime'],
  ['阻值', 'resistance'],
  ['容量', 'capacitance'],
  ['电感量', 'inductance'],
  ['公差', 'tolerance'],
  ['功率', 'power'],
  ['封装', 'package'],
  ['电压', 'voltage'],
  ['电流', 'current'],
]

const typeRules: Array<[RegExp, ParamType]> = PARAM_TYPE_KEYWORDS.map(([keyword, type]) => [new RegExp(keyword), type])

export const inferParamType = (name: string): ParamType => {
  const value = String(name || '')
  for (const [rule, type] of typeRules) {
    if (rule.test(value)) return type
  }
  return 'regex'
}

// 这些类型有内置工程记数归一化器（2N2/22K2 等），算子命中的片段会再过归一化
export const NORMALIZABLE_PARAM_TYPES: ParamType[] = [
  'resistance',
  'capacitance',
  'inductance',
  'tolerance',
  'voltage',
  'power',
]

// 这些类型没有数值归一化器，算子命中的片段按原文存入 parameterHints
export const RAW_PARAM_TYPES: ParamType[] = [
  'current',
  'temperatureCharacteristic',
  'lifetime',
  'operatingTemperature',
]

export const PARAM_TYPE_LABELS: Record<ParamType, string> = {
  resistance: '阻值',
  capacitance: '容量',
  inductance: '电感量',
  tolerance: '公差',
  voltage: '电压',
  current: '电流',
  power: '功率',
  package: '封装',
  temperatureCharacteristic: '温度特性',
  lifetime: '寿命',
  operatingTemperature: '工作温度',
  regex: '通用正则',
}
