import type { ParameterValues } from './parameters'
import type { MaterialSpec } from './fiction'

// 物料库工作簿：第一个工作表、第一行是表头，列名是导入器认的那一套（见 modules/conversion 的 materials 导入）。
// 「标准化」几列的值由 parameters.ts 算出来，不在这里手写

export const MATERIAL_HEADERS = [
  '物料编号',
  '物料名称',
  '物料组(第三页)',
  '制造厂名称(第二页)',
  '制造商零件编号',
  '封装描述(第二页)',
  '生命周期阶段',
  '电阻阻值标准化',
  '电容容量标准化',
  '电阻公差标准化',
  '电容公差标准化',
  '电感公差标准化',
  '电容电压标准化',
  '分立式电压标准化',
  '电阻功率标准化',
  '电感量标准化',
  '电容温度特性标准化',
] as const

export type MaterialRow = Record<(typeof MATERIAL_HEADERS)[number], string>

// 没有值的列写空格子
const text = (value: string | undefined) => value ?? ''

// 十七列每行都有（没值的留空），与 MATERIAL_HEADERS 的类型一致；公差与电压各有两三列，
// 按物料种类写进对应的那一列（导入器取其中第一个非空的值）；介质只有电容记
export const buildMaterialRow = (item: MaterialSpec, parameters: ParameterValues): MaterialRow => ({
  物料编号: item.code,
  物料名称: item.name,
  '物料组(第三页)': item.category,
  '制造厂名称(第二页)': item.manufacturer,
  制造商零件编号: item.manufacturerPN,
  // 封装照实写（SOT-23-5 就是 SOT-23-5）：物料库的封装列导入时不再归一
  '封装描述(第二页)': item.package,
  生命周期阶段: item.lifecycle,
  电阻阻值标准化: text(parameters.resistance),
  电容容量标准化: text(parameters.capacitance),
  电阻公差标准化: item.family === 'resistor' ? text(parameters.tolerance) : '',
  电容公差标准化: item.family === 'capacitor' ? text(parameters.tolerance) : '',
  电感公差标准化: item.family === 'inductor' || item.family === 'other' ? text(parameters.tolerance) : '',
  电容电压标准化: item.family === 'capacitor' ? text(parameters.voltage) : '',
  分立式电压标准化: item.family === 'capacitor' ? '' : text(parameters.voltage),
  电阻功率标准化: text(parameters.power),
  电感量标准化: text(parameters.inductance),
  电容温度特性标准化: item.family === 'capacitor' ? text(parameters.temperature) : '',
})

export const buildMaterialRows = (catalog: MaterialSpec[], parametersOf: (item: MaterialSpec) => ParameterValues): MaterialRow[] =>
  catalog.map((item) => buildMaterialRow(item, parametersOf(item)))

// 导入器读物料库时取到的参数：各列里第一个非空的值。自检按它判断，不按提取出来的值
// （导入器读介质时还认「电容工作温度标准化」，示例库不写那一列）
export const storedParameters = (row: MaterialRow): ParameterValues => {
  const first = (...keys: string[]): string | undefined => keys.map((key) => row[key as keyof MaterialRow]).find((value) => value) || undefined
  return {
    package: row['封装描述(第二页)'],
    resistance: first('电阻阻值标准化'),
    capacitance: first('电容容量标准化'),
    tolerance: first('电阻公差标准化', '电容公差标准化', '电感公差标准化'),
    voltage: first('电容电压标准化', '分立式电压标准化'),
    power: first('电阻功率标准化'),
    inductance: first('电感量标准化'),
    temperature: first('电容温度特性标准化'),
  }
}
