// 企业级外部集成域（v0.29.0）：Headless API BOM 转化、Odoo PLM、Jira 与 Confluence 连接器。
// 其它模块不得反向引用本模块（避免循环依赖）；仅 API 路由与后台集成视图引用此处公开入口。

export { ExternalLinks } from './collections/ExternalLinks'
export { IntegrationConnections } from './collections/IntegrationConnections'

export * from './services/asyncConvert'
export * from './services/autoSync'
export * from './services/connectors'
export * from './services/headlessConvert'
export * from './services/odooPayloadSchema'
export * from './services/telemetry'
