// 金额的舍入与汇总。单价保留 4 位小数、金额保留 2 位，四舍五入；先把乘过系数的结果收进 15 位有效数字，
// 免得 1.005 这类十进制小数在二进制里的误差把该进位的舍掉
export const roundHalfUp = (value: number, decimals: number): number => {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const shifted = Number((value * factor).toPrecision(15))
  // 负数按绝对值四舍五入再还原符号（Math.round 对 -0.5 的处理是向正无穷，不是「远离零」）
  const rounded = Math.round(Math.abs(shifted))
  return (value < 0 ? -rounded : rounded) / factor
}

export const roundUnit = (value: number) => roundHalfUp(value, 4)
export const roundAmount = (value: number) => roundHalfUp(value, 2)
export const roundRate = (value: number) => roundHalfUp(value, 6)

export const sumAmounts = (values: number[]) => roundAmount(values.reduce((total, value) => total + value, 0))

// 百分比：占比的分子分母都为 0 时记 0；分母为 0 时不除
export const percentage = (part: number, whole: number, decimals = 2) => (whole === 0 ? 0 : roundHalfUp((part / whole) * 100, decimals))

export const formatMoney = (value: number | null | undefined, decimals = 2) =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
