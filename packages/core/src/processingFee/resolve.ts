// 取费与总成本拆分。
// 取费（resolveBaseFee）：从具体到宽——同工序 + 同封装族（尺寸码或字母族都算族）→ 同工序的默认档。
// 推断口径（写在测试里）：工序认不出而封装是尺寸码时按贴片算——电阻电容这类无源件的工作簿
// 常常不填安装方式，只有一个尺寸码，贴片是这类封装唯一的现实工序。
// 拆分（splitTotalCost）：工作簿「总成本」= 采购成本 + 加工费（维护人 2026-12-19 的读法），
// 采购成本 = 总成本 − 基线加工费（不含上调），加工费 = 基线；总成本明显是占位大数的不拆、标出来。
import { packageFamilyOf } from './packageFamily'
import { normalizeProcessCategory } from './processCategory'
import { normalizeFeeCode, splitFeeCode } from './feeCode'
import { roundMoney } from './money'
import type { ProcessCategoryOrUnknown, ProcessingFeeList } from './types'

// 占位总成本的门槛：工作簿里没填真实成本的格子常见 0 或一串占位数字（如七位数）；
// 不小于 1,000,000 或不大于 0 的按占位处理，不拆。
export const PLACEHOLDER_TOTAL_MIN_CNY = 1_000_000

export type ResolveBaseFeeInput = {
  // 工序：可以是归一好的类别，也可以是工作簿原文（贴片、SMT、机插……），认不出按 unknown 算
  processCategory?: unknown
  // 封装：可以是封装键，也可以是封装原文（0603、SOT-23……）
  packageKey?: unknown
  // 加工费用代码（工作簿第二页那列，SMT-0603 这类）。先认它拆出来的工序与封装，
  // 拆不出的部分才看上面两个字段——代码是工作簿里最贴近加工费本意的写法
  feeCodeKey?: unknown
}

export type BaseFeeResolution =
  | { feeCNY: number; ruleId: string; processCategory: ProcessCategoryOrUnknown; packageFamily: string }
  | null

// 按输入取基线加工费；对不上任何一条规则回 null（调用方据此把加工费留空）。
export const resolveBaseFee = (
  list: ProcessingFeeList,
  input: ResolveBaseFeeInput = {},
): BaseFeeResolution => {
  // 加工费代码里的工序与封装优先于散传的字段（散传的当作代码缺失时的补充）
  const fromCode = splitFeeCode(normalizeFeeCode(input.feeCodeKey))
  const rawProcess = fromCode.processCategory ?? input.processCategory
  const rawPackage = fromCode.packageKey ?? input.packageKey

  const processCategory = normalizeProcessCategory(rawProcess)
  const family = packageFamilyOf(rawPackage)

  // 推断：工序认不出而封装是尺寸码时按贴片算（口径见文件头注释）。字母族不这样推：
  // SOT-23 可能是机插的二极管也可能是贴片的，没有尺寸码那种「只有一条现实工序」的把握。
  const effective: ProcessCategoryOrUnknown =
    processCategory === 'unknown' && family.kind === 'size' ? 'smt' : processCategory
  if (effective === 'unknown') return null

  // 从具体到宽：同工序 + 同族（尺寸码规则与字母族规则的 packageFamily 存的是同一个口径的族名）
  if (family.kind !== 'none') {
    const exact = list.baseFees.find((rule) => rule.processCategory === effective && rule.packageFamily === family.family)
    if (exact) {
      return { feeCNY: exact.feeCNY, ruleId: exact.id, processCategory: effective, packageFamily: exact.packageFamily ?? '' }
    }
  }
  const fallback = list.baseFees.find((rule) => rule.processCategory === effective && !rule.packageFamily)
  if (fallback) {
    return { feeCNY: fallback.feeCNY, ruleId: fallback.id, processCategory: effective, packageFamily: '' }
  }
  return null
}

// 取到的基线加工费叠上统一上调：基线 + uplift（没有上调就是基线本身）。
// resolved 为 null（没取到基线）回 null——上调没法叠在没有基线的料上。
export const processingFeePerPiece = (
  list: ProcessingFeeList,
  resolved: BaseFeeResolution,
): number | null => {
  if (!resolved) return null
  return roundMoney(resolved.feeCNY + (list.uplift?.perPieceCNY ?? 0))
}

// 总成本拆分的四种状态：
//   split      正常拆开（采购成本 = 总成本 − 基线加工费；加工费 = 基线）
//   no-rule    对不上加工费规则（加工费留空，采购成本先按总成本记，等补了规则再拆）
//   placeholder 总成本明显是占位（0、负数、不小于 1,000,000 或不是数字）：两项都空，标出来给人看
//   none       没有总成本（格子是空）：两项都空
export type SplitTotalCostStatus = 'split' | 'no-rule' | 'placeholder' | 'none'
export type SplitTotalCost = {
  purchaseCost: number | null
  processingFeeBase: number | null
  status: SplitTotalCostStatus
}

export const splitTotalCost = (totalCNY: number | null | undefined, baseFeeCNY: number | null): SplitTotalCost => {
  if (totalCNY == null) return { purchaseCost: null, processingFeeBase: null, status: 'none' }
  // 不是数字按占位算：格子里的坏值不该被当成真成本拆出去
  if (!Number.isFinite(totalCNY) || totalCNY <= 0 || totalCNY >= PLACEHOLDER_TOTAL_MIN_CNY) {
    return { purchaseCost: null, processingFeeBase: null, status: 'placeholder' }
  }
  if (baseFeeCNY == null) return { purchaseCost: roundMoney(totalCNY), processingFeeBase: null, status: 'no-rule' }
  return {
    purchaseCost: roundMoney(totalCNY - baseFeeCNY),
    processingFeeBase: roundMoney(baseFeeCNY),
    status: 'split',
  }
}
