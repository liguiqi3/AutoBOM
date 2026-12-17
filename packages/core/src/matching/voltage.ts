// 耐压的规范写法（清单第 178 节）：数值相同就是同一个参数，不区分库里记的是 VDC 还是 VRRM。
// 库里的记法跟着类别走：电容的耐压记 VDC（交流耐压的记 VAC），半导体（二极管、可控硅、桥堆、场效应管、IGBT）记 VRRM；
// 行上的提示多半来自「100V」这样的写法，归一之后是 VDC。同一只 100 V 的二极管，行上写 100.0000VDC、库里记 100.0000VRRM，
// 按字符串比永远对不上。所以直流这一边——VDC、VRRM、不带字母的 V——归成同一种写法。
// 交流耐压是另一个量：275 VAC 的安规电容不是 275 VDC 的电容，不与直流互相折算。
// 认不出「数字 + 单位」的写法时是空串（空值、no_voltage 这类「没记」的写法都是空串），两边不比较。
// 参数匹配（行上的耐压与库里的耐压比）与并列判断（两只候选的规格是不是相同）共用这一处，道理同 dielectricKeyOf
const voltagePattern = /^(\d+(?:\.\d+)?)\s*(VDC|VRRM|VAC|V)$/i

export const voltageKeyOf = (value: unknown): string => {
  const match = String(value ?? '').trim().toUpperCase().match(voltagePattern)
  if (!match) return ''
  return `${Number(match[1])}${match[2] === 'VAC' ? 'VAC' : 'V'}`
}

// 与行上的耐压同一种参数的库里写法：查询条件按字符串等值比，这里把可能出现的写法都列出来。
// 数字有两种写法：导入器归一之后的（四位小数）与不带小数的（25V）；单位在直流这一边有三种，交流只有 VAC。
// 认不出行上的写法时是空数组，调用方按原文查
export const voltageSpellingsOf = (value: unknown): string[] => {
  const match = String(value ?? '').trim().toUpperCase().match(voltagePattern)
  if (!match) return []
  const number = Number(match[1])
  const units = match[2] === 'VAC' ? ['VAC'] : ['VDC', 'VRRM', 'V']
  return [...new Set(units.flatMap((unit) => [`${number.toFixed(4)}${unit}`, `${number}${unit}`]))]
}
