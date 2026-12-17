// 人工复核域给浏览器代码用的公开入口：只有不依赖 Node、数据库与 Payload 的部分。
// 客户端组件（'use client'）只能从这里导入——index.ts 带着集合配置，引用它会把 Payload 拉进浏览器包，编译直接报错。
// 目前只有类型（复核队列的一行、工作量、可选的负责人；结论与批次动作的名字；复核台的一行、候选与结论）：类型在编译后不产生任何运行时引入。
// 浏览器端要用的常量（有了结论的行状态、批量动作清单）写在组件里，不从服务文件里带出来

export type { ReviewAssignee, ReviewPriority, ReviewState } from './services/queue'
export type { ReviewQueueItem, ReviewQueueKpi, ReviewWorkload } from './services/queueQuery'
export type { BatchAction, ReviewAction, RowStatus } from './services/decisions'
export type { CarryOverResult } from './services/carryOver'
export type { CommentKind, MentionCandidate, RowCommentView } from './services/comments'
export type { ApprovalStatus, ApprovalView } from './services/approval'
export type { ReviewWorkbenchData, SubstitutePolicy, WorkbenchCandidate, WorkbenchReview, WorkbenchRow } from './services/workbenchQuery'
