// 成本与报价（平台蓝图 4.11、阶段 9）：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对导入。
// 本模块只读取 bom / matching / review / materials / customers 的数据（按集合名直接查，不依赖它们的内部实现），
// 审计走 platform。价格数据的写库在这里，导入任务的编排（文件、暂存、任务状态）在 conversion：conversion 依赖本模块，本模块不依赖它

export { ExchangeRates, PriceItems, PriceLists, QuotationProfiles } from './collections/PriceData'
export { Quotations, QuotationRevisions, QuotationRuns, STATUS_LABELS } from './collections/Quotations'

export * from './services/pricing'
export * from './services/quotations'
export * from './services/batch'
export * from './services/query'
export * from './services/compare'
export { DEFAULT_PROFILE, type QuoteProfile } from './services/build'
export { loadQuotationFeeContext, dfmReviewOf, emptyFeeContext, type DfmFindingRecord, type DfmReviewRecord, type LineFee, type QuotationFeeContext } from './services/fees'
export { QUOTE_STATUS_TEXT } from './services/exportExcel'
export { loadQuotationSource, loadQuotationSources } from './services/source'
export { commitPriceWorkbook, type PriceCommitIssue, type PriceCommitResult, type PriceRowOutcome } from './services/priceImport'
export type { QuotationCompare, QuotationRevisionView } from './services/compare'
export type {
  QuotationDiff,
  QuotationDiffRow,
  QuotationDiffSummary,
  RevisionChange,
  RevisionItem,
  RevisionRowKind,
  StatusMove,
} from './services/versionDiff'
export type { QuotationDiffExportInput } from './services/exportDiff'
