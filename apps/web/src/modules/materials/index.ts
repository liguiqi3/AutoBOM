// 物料主数据：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Manufacturers } from './collections/Manufacturers'
export { MaterialAliases } from './collections/MaterialAliases'
export { MaterialCategories } from './collections/MaterialCategories'
export { MaterialLibraries } from './collections/MaterialLibraries'
export { MaterialLibraryMembers } from './collections/MaterialLibraryMembers'
export { MaterialLibraryRevisions } from './collections/MaterialLibraryRevisions'
export { MaterialChangeRequests } from './collections/MaterialChangeRequests'
export { MaterialFavorites } from './collections/MaterialFavorites'
export { MaterialParameters } from './collections/MaterialParameters'
export { Materials } from './collections/Materials'
// 物料使用现状与只追加的使用日志（清单第 196 节，需求 R3：物料复用率）
export { MaterialUsages } from './collections/MaterialUsages'
export { MaterialUsageEvents } from './collections/MaterialUsageEvents'

export * from './services/changeRequests'
export * from './services/catalog'
export * from './services/detail'
export * from './services/libraries'
export * from './services/libraryMembers'
export * from './services/libraryRevisions'
export * from './services/libraryExport'
export * from './services/libraryAccess'
export { FAVORITE_MATERIAL_MISSING, FAVORITE_SIGNIN_REQUIRED, findFavorite, listFavorites, setMaterialFavorite } from './services/favorites'
export * from './services/governance'
export * from './services/usage'
export * from './services/usageMock'
