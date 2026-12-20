// 加工费与可制造性评审（DFM）的对外入口：类型、归一、生成的基线、取费、拆分、评审与上调。
// 口径见各文件的文件头注释。
export type {
  ProcessCategory,
  ProcessCategoryOrUnknown,
  ProcessingFeeSourceKind,
  ProcessingFeeSourceRef,
  ProcessingFeeBaseRule,
  DfmRisk,
  DfmCheck,
  ProcessingFeeUplift,
  ProcessingFeeList,
} from './types'
export { PROCESS_CATEGORY_LABELS } from './types'
export { normalizeProcessCategory } from './processCategory'
export { normalizeFeeCode, splitFeeCode } from './feeCode'
export { packageFamilyOf } from './packageFamily'
export type { PackageFamily } from './packageFamily'
export { roundMoney } from './money'
export { generateBaselineFeeList, STANDARD_UPLIFT_PER_PIECE_CNY } from './baseline'
export {
  resolveBaseFee,
  processingFeePerPiece,
  splitTotalCost,
  PLACEHOLDER_TOTAL_MIN_CNY,
} from './resolve'
export type { ResolveBaseFeeInput, BaseFeeResolution, SplitTotalCostStatus, SplitTotalCost } from './resolve'
export { assessDfm } from './dfm'
export type { DfmCheckId, DfmAssessmentLine, DfmFinding, DfmAssessment } from './dfm'
export { applyUplift } from './uplift'
