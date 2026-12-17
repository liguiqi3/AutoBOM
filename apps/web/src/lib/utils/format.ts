// 参数值的展示格式化：把库内原始串（如 1000.000000R、4.70000000uf、0.100000W、25.0000VDC）
// 归一成工程师习惯的工程记数（1 kΩ、4.7 µF、100 mW、25 V）。只用于展示，原值保留在悬停提示里。
// 识别不了的串（封装 0603、公差代码、带尺寸的文本等）原样返回。

// 词头 → 数量级（区分大小写：m = 毫，M = 兆）
const prefixFactors: Record<string, number> = {
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  'µ': 1e-6,
  'μ': 1e-6,
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
}

// 基本单位记号（统一成大写比较）→ 规范单位
const baseUnits: Record<string, string> = {
  R: 'Ω',
  OHM: 'Ω',
  C: 'F',
  F: 'F',
  W: 'W',
  V: 'V',
  // 耐压的三种记法：直流（含半导体的反向重复峰值电压）展示成 V；交流是另一个量，展示时写明 VAC
  VDC: 'V',
  VRRM: 'V',
  VAC: 'VAC',
  H: 'H',
  HZ: 'Hz',
}

// 「数值 + 带词头的单位」整体记号：库内常见的微法/纳法/皮法与千赫/兆赫写法
const compoundUnits: Record<string, { factor: number; unit: string }> = {
  UF: { factor: 1e-6, unit: 'F' },
  NF: { factor: 1e-9, unit: 'F' },
  PF: { factor: 1e-12, unit: 'F' },
  KHZ: { factor: 1e3, unit: 'Hz' },
  MHZ: { factor: 1e6, unit: 'Hz' },
  GHZ: { factor: 1e9, unit: 'Hz' },
}

const scaleSteps: Array<[number, string]> = [
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
]

const trimNumber = (value: number) => String(Number(value.toPrecision(4)))

export const formatParameterValue = (raw: string): string => {
  const text = raw.trim()
  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*([^\d\s]+)$/)
  if (!match) return raw
  const value = Number(match[1])
  const token = match[2]
  if (!Number.isFinite(value)) return raw

  // 解析单位记号：先按整体记号，再按「词头 + 基本单位」
  let baseValue = value
  let unit = ''
  const whole = compoundUnits[token.toUpperCase()]
  if (whole) {
    baseValue = value * whole.factor
    unit = whole.unit
  } else if (baseUnits[token.toUpperCase()]) {
    unit = baseUnits[token.toUpperCase()]
  } else {
    const head = token[0]
    const rest = token.slice(1)
    if (prefixFactors[head] && baseUnits[rest.toUpperCase()]) {
      baseValue = value * prefixFactors[head]
      unit = baseUnits[rest.toUpperCase()]
    } else {
      return raw
    }
  }

  if (baseValue === 0) return `${trimNumber(value)} ${token}`
  const magnitude = Math.abs(baseValue)
  const step = scaleSteps.find(([scale]) => magnitude >= scale)
  // 小于最小词头（皮）时不强行换算，保留原记号
  if (!step) return raw
  return `${trimNumber(baseValue / step[0])} ${step[1]}${unit}`
}
