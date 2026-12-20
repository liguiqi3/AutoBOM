// 从封装名估占位框与焊盘：认英制尺寸码（0402 / 0603 / …，1 unit = 0.01 英寸）与常见的
// SOT-23 / SOD-123。认不出的给 2 × 2 mm 的占位框。焊盘只给「认出尺寸码的两脚器件」：
// 阻容感与 SOD-123 这类；SOT-23 是三脚，只给占位框不给焊盘。
export type FootprintEstimate = {
  length: number
  width: number
  twoPin: boolean
  recognized: boolean
}

// 英制尺寸码 → 本体长 × 宽（mm）
const IMPERIAL_CODES: Record<string, { length: number; width: number }> = {
  '0402': { length: 1.0, width: 0.5 },
  '0603': { length: 1.6, width: 0.8 },
  '0805': { length: 2.0, width: 1.25 },
  '1206': { length: 3.2, width: 1.6 },
  '1210': { length: 3.2, width: 2.5 },
  '2010': { length: 5.0, width: 2.5 },
  '2512': { length: 6.4, width: 3.2 },
}

const SOT_23 = /sot-?\s*23/i
const FALLBACK_SIZE = { length: 2, width: 2 }

// 估算占位框：返回长 × 宽（mm）。recognized = false 时是兜底的 2 × 2
export const estimateFootprint = (footprint: string): FootprintEstimate => {
  const name = footprint.trim()

  // 英制尺寸码：前后不紧挨数字（R0603、0603_C、CAP 0805 都认；R1608 不是 1608 的英制码也不在这张表里）
  for (const [code, size] of Object.entries(IMPERIAL_CODES)) {
    if (new RegExp(`(?:^|[^0-9])${code}(?![0-9])`, 'i').test(name)) {
      return { length: size.length, width: size.width, twoPin: true, recognized: true }
    }
  }
  if (SOT_23.test(name)) {
    return { length: 2.9, width: 1.3, twoPin: false, recognized: true }
  }
  if (/(?:^|[^0-9])sod-?\s*123(?![0-9])/i.test(name)) {
    return { length: 3.7, width: 1.6, twoPin: true, recognized: true }
  }
  return { length: FALLBACK_SIZE.length, width: FALLBACK_SIZE.width, twoPin: false, recognized: false }
}

// 两脚器件的两个焊盘：沿本体长轴两端。占位估算，不是真实焊盘尺寸：
// 焊盘长 = 本体长的 40%、宽 = 本体宽的 90%，中心距 = 本体长的 60%（两端各留 10%）
export const estimatedPads = (
  estimate: FootprintEstimate,
): Array<{ offset: number; size: [number, number] }> => {
  if (!estimate.twoPin) return []
  const padLength = round3(estimate.length * 0.4)
  const padWidth = round3(estimate.width * 0.9)
  const offset = round3(estimate.length * 0.3)
  return [
    { offset, size: [padLength, padWidth] },
    { offset: -offset, size: [padLength, padWidth] },
  ]
}

const round3 = (value: number): number => Number(value.toFixed(3))
