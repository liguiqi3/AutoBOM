import { dielectricKeyOf, packageKeyOf } from '@autobom/core'
import { bomImporter } from '@autobom/importers'
import type { ParsedRecord, ParameterPattern } from '@autobom/importers'

import type { MaterialSpec } from './fiction'

// 物料库里「标准化」几列的取值不手填：走 BOM 导入同一条参数提取算出来。
// 匹配时物料库的参数与 BOM 行的参数提示按字符串相等比较，两边出自同一个函数，写法才一致（10000.000000R 这种）。
// 封装例外：匹配管线按键比（@autobom/core 的 packageKeyOf），只差大小写与分隔符的写法是同一个封装

export const PARAMETER_KEYS = ['package', 'resistance', 'capacitance', 'tolerance', 'voltage', 'power', 'inductance', 'temperature'] as const
export type ParameterKey = (typeof PARAMETER_KEYS)[number]
export type ParameterValues = Partial<Record<ParameterKey, string>>

// 数值参数：对上一项才说明是哪一只料（与匹配管线同一组）；封装、公差、介质只是限定
const VALUE_KEYS: ReadonlyArray<ParameterKey> = ['resistance', 'capacitance', 'inductance', 'voltage', 'power']
// 参数候选至少要对上的项数（匹配方案 parameterMinMatched 的默认值）
const MIN_MATCHED = 2

// 行上的介质不是内置提取认出来的，是规则版本里「电容温度特性标准化」算子从文字里读出来的片段。
// 这里模拟导入后的行时带上同一条算子，读出来的提示才与真实导入写进行上的一致；写法与规则库（json/base_patterns.json）里的那一条相同，
// samplePack.test.ts 核对
export const TEMPERATURE_PATTERNS: ParameterPattern[] = [
  {
    name: '电容温度特性标准化',
    pattern:
      '(\\s|\\\\|/)(C0G|NP0|U2J|SL|N2800|SL0|T3M|X5F|Y5P|JB|2B4|X8R|X7R|X5R|Y5R|X7S|X6S|YR|X7T|X6T|X7U|Y5U|Z5U|Y5V|Z5V)(\\s|\\\\|/)',
  },
]

export type RowTextInput = { refdes?: string; packageRaw?: string; description?: string; manufacturerPN?: string }

// 导入器写进行上的提示里各项的名字；介质那一项叫 temperatureCharacteristic
const hintKeyOf: Record<ParameterKey, string> = {
  package: 'package',
  resistance: 'resistance',
  capacitance: 'capacitance',
  tolerance: 'tolerance',
  voltage: 'voltage',
  power: 'power',
  inductance: 'inductance',
  temperature: 'temperatureCharacteristic',
}

// 参数提示 → 比较用的值。介质只认行上写了的：至少两个字符才算（2026-12-14 之前的规则库里算子词表带单个字母，多是读错的公差码；那时的行存着这类提示），
// 记规范写法（NP0、NPO、C0G、COG 归成 C0G，见 @autobom/core 的 dielectricKeyOf）
export const valuesOfHints = (hints: Record<string, unknown>): ParameterValues => {
  const values: ParameterValues = {}
  for (const key of PARAMETER_KEYS) {
    const value = hints[hintKeyOf[key]]
    if (typeof value !== 'string' || !value) continue
    if (key === 'temperature') {
      const code = dielectricKeyOf(value)
      if (code.length >= 2) values.temperature = code
      continue
    }
    values[key] = value
  }
  return values
}

// 一行 BOM（位号、封装、描述、厂商料号）经导入器的归一化：推断出的类别与参数提示，与导入时写进行上的是同一个结果
export const analyzeRow = (input: RowTextInput): { category?: string; values: ParameterValues } => {
  const raw: Record<string, unknown> = {}
  if (input.refdes) raw['位号'] = input.refdes
  if (input.packageRaw) raw['客户封装'] = input.packageRaw
  if (input.description) raw['性能参数'] = input.description
  if (input.manufacturerPN) raw['厂商PN列'] = input.manufacturerPN
  const [record] = bomImporter.normalize([{ rowNo: 1, raw } as ParsedRecord], { parameterPatterns: TEMPERATURE_PATTERNS })
  const normalized = record.normalized.normalizedData
  return {
    category: typeof normalized.category === 'string' ? normalized.category : undefined,
    values: valuesOfHints((normalized.parameterHints ?? {}) as Record<string, unknown>),
  }
}

// 物料库里的一个物料的参数（由物料库名称、料号与封装提取；物料库一行没有位号，类别直接用物料组）
export const materialParameters = (item: MaterialSpec): ParameterValues => analyzeRow({ packageRaw: item.package, description: item.description, manufacturerPN: item.manufacturerPN }).values

// 库里记着的介质：空值与「没有温度特性」都当没记（与匹配管线同一个口径）
const noTemperatureText = 'no_temp_char'
const classOneSpellings = ['NP0', 'NPO', 'C0G', 'COG']
const recordedTemperature = (stored: string | undefined): boolean => Boolean(stored) && stored !== noTemperatureText
// 行上写明了介质时，这条记录进不进候选：库里没记的照旧是候选；记着的按库里存着的写法比，NP0、NPO、C0G、COG 是同一种介质
const temperatureAllows = (stored: string | undefined, stated: string | undefined): boolean =>
  !stated || !recordedTemperature(stored) || (stated === 'C0G' ? classOneSpellings.includes(stored as string) : stored === stated)

// 这一项行上与物料库里是不是对上了：封装按键比（没有封装的写法不比，也不算对上）；介质要库里记着同一个才算对上；其余按原文比
const matchedValue = (key: ParameterKey, stored: string | undefined, hint: string): boolean => {
  if (key === 'package') return packageKeyOf(hint) !== '' && packageKeyOf(hint) === packageKeyOf(stored)
  if (key === 'temperature') return recordedTemperature(stored) && temperatureAllows(stored, hint)
  return stored === hint
}

// subset 的每一项在 superset 里都有对得上的值（行上写明的介质：库里没记的也算对得上，进不进候选看它）
export const covers = (superset: ParameterValues, subset: ParameterValues): boolean =>
  PARAMETER_KEYS.every((key) => !subset[key] || (key === 'temperature' ? temperatureAllows(superset[key], subset[key]) : matchedValue(key, superset[key], subset[key]!)))

// 对上的项数：行上有提示的项里对上的（封装、公差与数值参数），加上对上的介质
const matchedCount = (stored: ParameterValues, row: ParameterValues): number =>
  PARAMETER_KEYS.filter((key) => Boolean(row[key]) && matchedValue(key, stored[key], row[key]!)).length
// 至少对上一项数值参数：只对上封装、公差的记录，与这一行是不是同一只料都说不准
const matchedValueParameter = (stored: ParameterValues, row: ParameterValues): boolean =>
  VALUE_KEYS.some((key) => Boolean(row[key]) && stored[key] === row[key])

const omit = (values: ParameterValues, keys: ParameterKey[]): ParameterValues =>
  Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key as ParameterKey))) as ParameterValues

// 行的类别里的类别词：参数查询按它筛物料库的类别（未识别的类别词不筛）。与匹配管线里的 categoryKeyword 同口径
const categoryKeywordOf = (category?: string): string | undefined => {
  if (!category) return undefined
  for (const word of ['电阻', '电容', '电感', '分立', '连接']) if (category.includes(word)) return word
  const legacy = category.replace(/类$/, '')
  return /[\u4e00-\u9fff]/.test(legacy) ? legacy : undefined
}

// 参数匹配的三档查询（与匹配管线 findParameterCandidates 同口径）：
//   precise  行上有的参数全部相等；relaxed 去掉公差与功率；minimal 再去掉封装。
//   每一档至少对上 MIN_MATCHED 项，其中至少一项是数值参数（数值参数一项都没有的行因此哪一档都对不上，不用单独拦）；物料库的类别还要含行类别里的类别词。
//   行上写了介质时三档都带着：记着别的介质的记录不取，记着同一个介质的算对上一项，没记的不加不减
export type ParameterStage = 'precise' | 'relaxed' | 'minimal'

// 这一行靠参数匹配能不能找到这只物料；找不到是 null
export const parameterStage = (item: { category?: string; values: ParameterValues }, row: { category?: string; values: ParameterValues }): ParameterStage | null => {
  const keyword = categoryKeywordOf(row.category)
  if (keyword && !String(item.category || '').includes(keyword)) return null
  const tiers: Array<[ParameterStage, ParameterValues]> = [
    ['precise', row.values],
    ['relaxed', omit(row.values, ['tolerance', 'power'])],
    ['minimal', omit(row.values, ['package'])],
  ]
  const hit = tiers.find(
    ([, subset]) =>
      covers(item.values, subset) && matchedCount(item.values, row.values) >= MIN_MATCHED && matchedValueParameter(item.values, row.values),
  )
  return hit ? hit[0] : null
}
