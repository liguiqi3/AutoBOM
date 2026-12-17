// 人工复核：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对导入
// 本模块只引用 platform 与 notify 两个叶子模块：队列的字段虽然挂在 bom-files 上，这里按集合名与表名直接读写（见 services/queue.ts 的说明）

export { BomRowReviews } from './collections/BomRowReviews'
export { BomRowComments } from './collections/BomRowComments'

export * from './services/decisions'
export * from './services/carryOver'
export * from './services/comments'
export * from './services/approval'
export * from './services/reviews'
export * from './services/queue'
export * from './services/queueQuery'
export * from './services/reminders'
export * from './services/workbenchQuery'
