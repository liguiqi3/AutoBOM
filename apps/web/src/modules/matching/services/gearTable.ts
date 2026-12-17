// 这个包是原生 ESM，引入 JSON 要带导入属性：带上之后不经 tsx 的加载器、直接用 Playwright 或 Node 引到这个模块时也读得到
import gearMapping from './gearMapping.json' with { type: 'json' }

// 档位库（内容来自旧系统 Local_Parameters_Standardize_Gear_Mapping_Lib.json，P1-01 补齐）：
// 各类别的标准档位值表；精确关参无匹配时按“最邻近档位值”回退查询（matchSource=gear）。
// 表是通用的标准值（阻值、容值、感值与封装），不涉及客户，所以随代码自带（gearMapping.json）；
// 不再在运行时去读仓库根目录 json/ 下的旧系统文件——那一目录是业务数据，全新的克隆里不一定有

export type GearValueKey = 'resistance' | 'capacitance' | 'inductance'

export type GearFamily = {
  valueKey: GearValueKey
  libKey: string
  label: string
  // material_parameters 存储格式 ↔ 档位库单位（阻值 Ω / 容值 F / 感值 H）
  parse: (text: string) => number | undefined
  format: (value: number) => string
}

export const gearFamilies: GearFamily[] = [
  {
    valueKey: 'resistance',
    libKey: '电阻类本地阻值库',
    label: '阻值',
    parse: (text) => Number(String(text).replace(/R$/i, '')),
    format: (value) => `${value.toFixed(6)}R`,
  },
  {
    valueKey: 'capacitance',
    libKey: '电容类本地容量库',
    label: '容值',
    parse: (text) => Number(String(text).replace(/uf$/i, '')) * 1e-6,
    format: (value) => `${(value * 1e6).toFixed(9)}uf`,
  },
  {
    valueKey: 'inductance',
    libKey: '电感类本地电感量库',
    label: '感值',
    parse: (text) => Number(String(text).replace(/mH$/i, '')) * 1e-3,
    format: (value) => `${(value * 1e3).toFixed(12)}mH`,
  },
]

export const parseGearLibraries = (parsed: Record<string, unknown>): Partial<Record<GearValueKey, number[]>> => {
  const libs: Partial<Record<GearValueKey, number[]>> = {}
  for (const family of gearFamilies) {
    const raw = parsed[family.libKey]
    libs[family.valueKey] = Array.isArray(raw)
      ? raw.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      : []
  }
  return libs
}

// 调用方按行 await（档位回退在匹配里逐行触发），所以保持异步的签名；表随代码自带，读不到文件这种失败不存在了
export const loadGearLibraries = async (): Promise<Partial<Record<GearValueKey, number[]>>> =>
  parseGearLibraries(gearMapping as Record<string, unknown>)

// 纯函数：取最邻近的 count 个档位值（升序返回）；原值恰在库中时排除自身——
// 精确值已无匹配才走档位，邻近档位才是候选
export const snapToGearValues = (value: number, gears: number[], count = 2): number[] =>
  [...new Set(gears)]
    .filter((gear) => Number.isFinite(gear) && gear !== value)
    .sort((left, right) => Math.abs(left - value) - Math.abs(right - value))
    .slice(0, count)
    .sort((left, right) => left - right)
