// 物料主数据：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Manufacturers } from './collections/Manufacturers'
export { MaterialAliases } from './collections/MaterialAliases'
export { MaterialCategories } from './collections/MaterialCategories'
export { MaterialChangeRequests } from './collections/MaterialChangeRequests'
export { MaterialParameters } from './collections/MaterialParameters'
export { Materials } from './collections/Materials'

export * from './services/changeRequests'
export * from './services/detail'
export * from './services/governance'
