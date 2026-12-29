// 平台管理：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { ApiKeys, API_KEY_SCOPE_OPTIONS, type ApiKeyScope } from './collections/ApiKeys'
export { ApiUsageDaily } from './collections/ApiUsageDaily'
export { AuditLogs } from './collections/AuditLogs'
export { JobOutbox } from './collections/JobOutbox'
export { MaintenanceRuns } from './collections/MaintenanceRuns'
export { Media } from './collections/Media'
// 接口错误记录（清单第 141 节）：路由回 500 之前落库的一条，后台只读，运维台凭追踪号查
export { RequestErrors } from './collections/RequestErrors'
export { SystemMetricsDaily } from './collections/SystemMetricsDaily'
export { ScheduledReports } from './collections/ScheduledReports'
export { WebhookDeliveries } from './collections/WebhookDeliveries'
export { Webhooks, WEBHOOK_EVENT_OPTIONS, type WebhookEventType } from './collections/Webhooks'
export { SystemSettings } from './globals/SystemSettings'

export * from './services/apiKeys'
export * from './services/apiUsage'
export * from './services/apiUsageAlerts'
export * from './services/apiUsageExport'
export * from './services/audit/hooks'
export * from './services/audit/record'
export * from './services/audit/sanitize'
// 数据维护（v0.43.0）：运行记录的保留期清理、人工发起与后台页面数据、维护记录的读写、存储对账与回收
export * from './services/dataRetention'
export * from './services/maintenance'
export * from './services/maintenanceRuns'
// 接口错误记录的读取（清单第 141 节）：写入在 lib/errors/record.ts
export * from './services/requestErrors'
export * from './services/storageMaintenance'
export * from './services/webhooks'
