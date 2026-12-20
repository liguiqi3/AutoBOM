// 金额的小数位口径：本模块里所有算出来的金额（基线、上调、拆分、DFM 调整额）
// 统一保留 4 位小数、四舍五入。只在这里写一份，别处不要再写一遍。

// 四舍五入到 digits 位小数（金额默认 4 位）。非有限值原样返回；超大的数（≥1e15）不做位移，原样返回。
// 用 e 记法把小数点搬过去再取整，按值的十进制最短表示四舍五入，避开 0.1+0.2 这类二进制尾巴；
// 负数按绝对值四舍五入再带回符号（对金额就是「四舍五入」，不是朝 +∞ 收）。
export const roundMoney = (value: number, digits = 4): number => {
  if (!Number.isFinite(value)) return value
  const magnitude = Math.abs(value)
  if (magnitude >= 1e15) return value
  const text = magnitude.toString()
  // 科学记数法（1.5e-7 这类）拼进 e 记法会变成非法数字，先展开成定点文字
  const decimal = text.includes('e') ? magnitude.toFixed(12) : text
  const shifted = Number(`${decimal}e${digits}`)
  const rounded = Math.round(shifted)
  const unshifted = Number(`${rounded}e-${digits}`)
  return value < 0 ? -unshifted : unshifted
}
