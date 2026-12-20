// 浏览器端（客户端组件）可以引用的部分：只有常量、纯函数与类型，不碰数据库
export { CURRENCIES, PRICING_STATUSES, QUOTE_STATUSES, type Currency, type PricingStatus, type QuoteStatus } from './services/pricing'
export { formatMoney } from './services/money'
// 加工费与可制造性评审（清单第 197 节）：报价单详情页的评审块只按类型读报价单上存的评审结果
export type { DfmFindingRecord, DfmReviewRecord } from './services/fees'
export type { QuotationListItem, QuotationFilters, QuotableBom } from './services/query'
// 计价记录与两次计价之间的差异（详情页的「计价记录」页签只用类型）
export type { QuotationCompare, QuotationRevisionView } from './services/compare'
export type { QuotationDiff, QuotationDiffRow, QuotationDiffSummary, RevisionChange, RevisionItem, RevisionRowKind } from './services/versionDiff'
// 多级 BOM（清单第 164 节）：明细的层级序号（第一层就是序号本身）、一行在第几层（没记层次的按第一层）
export { hierarchicalNumbers } from '@autobom/core'
export { levelOf } from './services/versionDiff'
