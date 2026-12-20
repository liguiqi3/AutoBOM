// BOM焊接：焊接辅助视图（清单第 194 节）。本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与脚本引用本域时一律从这里导入；模块内部文件之间才用相对路径。
// 客户端组件只用 client.ts（浏览器不能拉进 Payload 与 Node 的部分）

export { SolderBoards, canSeeBoard, boardRecordAccess } from './collections/SolderBoards'
export type { BoardRecordRef } from './collections/SolderBoards'
export { SolderProgress } from './collections/SolderProgress'

export * from './services/rows'
export * from './services/boards'
export * from './services/progress'
export * from './services/viewerTemplate'
export * from './services/demoBoard'
// 嵌入令牌：纯函数（embedToken）与签发服务（embed）；查看器、嵌入页与进度接口的令牌校验也从这里取
export * from './services/embedToken'
export * from './services/embed'
// 解析适配：导入器包「BOM焊接」解析函数的调用点；viewerTemplate.ts 也直接引了它的
// pcbdata 结构版本常量（PCBDATA_IBOM_VERSION），此外模块不再依赖导入器包
export * from './services/parse'
