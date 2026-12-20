// 浏览器端（客户端组件）可以引用的部分：只有常量、纯函数与类型，不碰数据库。
// feeModel 与核心包的 processingFee 都是纯函数，客户端的规则库页面直接用它们做表单里的即时校验
export { PROCESS_CATEGORY_LABELS, normalizeFeeCode } from '@autobom/core'
export type { ProcessCategoryOrUnknown, ProcessingFeeList, DfmRisk } from '@autobom/core'
export {
  feeListOf,
  resolveMaterialFee,
  publishBlocker,
  keysToRegister,
  validateDraftContent,
} from './services/feeModel'
export type {
  MaterialFeeInput,
  MaterialFeeResolution,
  FeeListSummaryView,
  FeeCodeMapRowLike,
  DraftContent,
} from './services/feeModel'

// 状态与来源的代码 → 界面词典键（fee.status.* / fee.source.*），与工作台页面同一个说法
export const FEE_STATUS_KEYS: Record<string, string> = {
  draft: 'fee.status.draft',
  active: 'fee.status.active',
  archived: 'fee.status.archived',
}
export const FEE_SOURCE_KEYS: Record<string, string> = {
  generated: 'fee.source.generated',
  referenced: 'fee.source.referenced',
  manual: 'fee.source.manual',
  import: 'fee.source.import',
}
// 取费结果的代码 → 界面词典键（报价单详情与导出里标「解析不出」的行）
export const FEE_RESOLUTION_KEYS: Record<string, string> = {
  resolved: 'fee.resolution.resolved',
  unmapped: 'fee.resolution.unmapped',
  'no-rule': 'fee.resolution.noRule',
  'no-library': 'fee.resolution.noLibrary',
}
