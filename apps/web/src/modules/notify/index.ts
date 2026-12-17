// 通知与集成：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径。
// 本模块是叶子：只依赖平台基础能力，不引用任何业务模块（通知的内容由调用方给）。
// 阶段 5 的通知中心、渠道与 Webhook 在这个模块上扩展（平台蓝图 4.9）

export { Notifications } from './collections/Notifications'

export * from './services/describe'
export * from './services/notifications'
export * from './services/recipientLocale'
