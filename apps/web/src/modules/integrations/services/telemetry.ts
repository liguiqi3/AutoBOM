import { getDbPool } from '@/lib/db/pool'
import type { MetricMeta, MetricSample } from '@/lib/metrics/registry'

// 企业集成与开放 API 运维可观测性指标（v0.37.0）：
// 纯只读聚合查询（import_jobs / external_links / webhook_deliveries / integration_connections / api_keys），
// 供 /admin/integrations 健康看板与 GET /api/admin/integrations/metrics 使用；
// 文件末尾的样本换算供 GET /api/metrics 使用（v0.40.0）。

export type IntegrationHealthMetrics = {
  windowHours: number
  generatedAt: string
  conversions: {
    total: number
    completed: number
    failed: number
    apiJson: number
    excel: number
  }
  autoSync: {
    totalJobs: number
    completedJobs: number
    partialJobs: number
    failedJobs: number
    queuedJobs: number
  }
  externalLinks: {
    totalInWindow: number
    autoCount: number
    manualCount: number
    byProvider: {
      odoo: number
      jira: number
      confluence: number
    }
  }
  webhooks: {
    total: number
    delivered: number
    failed: number
    pending: number
    stalePending: number
    successRate: number | null
  }
  apiKeys: {
    total: number
    active: number
    usedInWindow: number
  }
  connections: {
    total: number
    active: number
    autoSyncEnabled: number
  }
}

export const getIntegrationHealthMetrics = async (rawWindowHours = 24): Promise<IntegrationHealthMetrics> => {
  const windowHours = Math.min(720, Math.max(1, Math.round(Number(rawWindowHours) || 24)))
  const pool = getDbPool()

  const [jobsRes, linksRes, deliveriesRes, keysRes, connectionsRes] = await Promise.all([
    pool.query<{
      total: string
      completed: string
      failed: string
      api_json: string
      excel: string
      as_total: string
      as_completed: string
      as_partial: string
      as_failed: string
      as_queued: string
    }>(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE status = 'completed')::text AS completed,
         count(*) FILTER (WHERE status = 'failed')::text AS failed,
         count(*) FILTER (WHERE staging_stats->>'inputFormat' = 'json')::text AS api_json,
         count(*) FILTER (WHERE coalesce(staging_stats->>'inputFormat', 'excel') <> 'json')::text AS excel,
         count(*) FILTER (WHERE final_stats ? 'autoSync')::text AS as_total,
         count(*) FILTER (WHERE final_stats->'autoSync'->>'status' = 'completed')::text AS as_completed,
         count(*) FILTER (WHERE final_stats->'autoSync'->>'status' = 'partial')::text AS as_partial,
         count(*) FILTER (WHERE final_stats->'autoSync'->>'status' = 'failed')::text AS as_failed,
         count(*) FILTER (WHERE final_stats->'autoSync'->>'status' = 'queued')::text AS as_queued
       FROM import_jobs
      WHERE job_type = 'bom_import'
        AND created_at >= now() - ($1::int * interval '1 hour')`,
      [windowHours],
    ),
    pool.query<{
      total: string
      auto_count: string
      manual_count: string
      odoo: string
      jira: string
      confluence: string
    }>(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE metadata->>'trigger' = 'auto')::text AS auto_count,
         count(*) FILTER (WHERE coalesce(metadata->>'trigger', 'manual') <> 'auto')::text AS manual_count,
         count(*) FILTER (WHERE provider = 'odoo')::text AS odoo,
         count(*) FILTER (WHERE provider = 'jira')::text AS jira,
         count(*) FILTER (WHERE provider = 'confluence')::text AS confluence
       FROM external_links
      WHERE last_synced_at >= now() - ($1::int * interval '1 hour')`,
      [windowHours],
    ),
    pool.query<{
      total: string
      delivered: string
      failed: string
      pending: string
      stale_pending: string
    }>(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE status = 'delivered')::text AS delivered,
         count(*) FILTER (WHERE status = 'failed')::text AS failed,
         count(*) FILTER (WHERE status = 'pending')::text AS pending,
         count(*) FILTER (WHERE status = 'pending' AND updated_at <= now() - interval '2 minutes')::text AS stale_pending
       FROM webhook_deliveries
      WHERE created_at >= now() - ($1::int * interval '1 hour')`,
      [windowHours],
    ),
    pool.query<{ total: string; active: string; used_in_window: string }>(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE is_active = true)::text AS active,
         count(*) FILTER (WHERE last_used_at >= now() - ($1::int * interval '1 hour'))::text AS used_in_window
       FROM api_keys`,
      [windowHours],
    ),
    pool.query<{ total: string; active: string; auto_sync_enabled: string }>(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE is_active = true)::text AS active,
         count(*) FILTER (WHERE is_active = true AND auto_sync_on_complete = true)::text AS auto_sync_enabled
       FROM integration_connections`,
    ),
  ])

  const j = jobsRes.rows[0]
  const l = linksRes.rows[0]
  const d = deliveriesRes.rows[0]
  const k = keysRes.rows[0]
  const c = connectionsRes.rows[0]

  const whTotal = Number(d?.total || 0)
  const whDelivered = Number(d?.delivered || 0)
  const whFailed = Number(d?.failed || 0)
  const whSettled = whDelivered + whFailed

  return {
    windowHours,
    generatedAt: new Date().toISOString(),
    conversions: {
      total: Number(j?.total || 0),
      completed: Number(j?.completed || 0),
      failed: Number(j?.failed || 0),
      apiJson: Number(j?.api_json || 0),
      excel: Number(j?.excel || 0),
    },
    autoSync: {
      totalJobs: Number(j?.as_total || 0),
      completedJobs: Number(j?.as_completed || 0),
      partialJobs: Number(j?.as_partial || 0),
      failedJobs: Number(j?.as_failed || 0),
      queuedJobs: Number(j?.as_queued || 0),
    },
    externalLinks: {
      totalInWindow: Number(l?.total || 0),
      autoCount: Number(l?.auto_count || 0),
      manualCount: Number(l?.manual_count || 0),
      byProvider: {
        odoo: Number(l?.odoo || 0),
        jira: Number(l?.jira || 0),
        confluence: Number(l?.confluence || 0),
      },
    },
    webhooks: {
      total: whTotal,
      delivered: whDelivered,
      failed: whFailed,
      pending: Number(d?.pending || 0),
      stalePending: Number(d?.stale_pending || 0),
      successRate: whSettled > 0 ? Math.round((whDelivered / whSettled) * 1000) / 10 : null,
    },
    apiKeys: {
      total: Number(k?.total || 0),
      active: Number(k?.active || 0),
      usedInWindow: Number(k?.used_in_window || 0),
    },
    connections: {
      total: Number(c?.total || 0),
      active: Number(c?.active || 0),
      autoSyncEnabled: Number(c?.auto_sync_enabled || 0),
    },
  }
}

// 指标端点（GET /api/metrics，v0.40.0）用的业务口径样本：把上面 24 小时窗口的聚合摊成带标签的样本，
// 由路由经 runCollector 接入（同样带超时与不可用标记）。滚动窗口内的数量在指标名里带 _24h：它们不是单调累计的计数器
export const INTEGRATION_METRICS_META: Record<string, MetricMeta> = {
  autobom_bom_conversions_24h: { help: 'BOM conversions created in the last 24 hours by outcome (completed, failed, pending)', type: 'gauge' },
  autobom_auto_sync_jobs_24h: { help: 'Auto sync outcomes of BOM conversions created in the last 24 hours by status', type: 'gauge' },
  autobom_external_links_24h: { help: 'External links synced in the last 24 hours by provider', type: 'gauge' },
  autobom_webhook_deliveries_24h: { help: 'Webhook deliveries created in the last 24 hours by status', type: 'gauge' },
  autobom_webhook_deliveries_stale: { help: 'Webhook deliveries created in the last 24 hours that are pending for more than 2 minutes', type: 'gauge' },
  autobom_api_keys: { help: 'API keys by state (total, active)', type: 'gauge' },
  autobom_api_keys_used_24h: { help: 'API keys used in the last 24 hours', type: 'gauge' },
  autobom_integration_connections: { help: 'Integration connections by state (total, active, auto_sync_enabled)', type: 'gauge' },
}

export const integrationMetricSamples = (metrics: IntegrationHealthMetrics): MetricSample[] => [
  { name: 'autobom_bom_conversions_24h', type: 'gauge', labels: { outcome: 'completed' }, value: metrics.conversions.completed },
  { name: 'autobom_bom_conversions_24h', type: 'gauge', labels: { outcome: 'failed' }, value: metrics.conversions.failed },
  { name: 'autobom_bom_conversions_24h', type: 'gauge', labels: { outcome: 'pending' }, value: Math.max(0, metrics.conversions.total - metrics.conversions.completed - metrics.conversions.failed) },
  { name: 'autobom_auto_sync_jobs_24h', type: 'gauge', labels: { status: 'completed' }, value: metrics.autoSync.completedJobs },
  { name: 'autobom_auto_sync_jobs_24h', type: 'gauge', labels: { status: 'partial' }, value: metrics.autoSync.partialJobs },
  { name: 'autobom_auto_sync_jobs_24h', type: 'gauge', labels: { status: 'failed' }, value: metrics.autoSync.failedJobs },
  { name: 'autobom_auto_sync_jobs_24h', type: 'gauge', labels: { status: 'queued' }, value: metrics.autoSync.queuedJobs },
  { name: 'autobom_external_links_24h', type: 'gauge', labels: { provider: 'odoo' }, value: metrics.externalLinks.byProvider.odoo },
  { name: 'autobom_external_links_24h', type: 'gauge', labels: { provider: 'jira' }, value: metrics.externalLinks.byProvider.jira },
  { name: 'autobom_external_links_24h', type: 'gauge', labels: { provider: 'confluence' }, value: metrics.externalLinks.byProvider.confluence },
  { name: 'autobom_webhook_deliveries_24h', type: 'gauge', labels: { status: 'delivered' }, value: metrics.webhooks.delivered },
  { name: 'autobom_webhook_deliveries_24h', type: 'gauge', labels: { status: 'failed' }, value: metrics.webhooks.failed },
  { name: 'autobom_webhook_deliveries_24h', type: 'gauge', labels: { status: 'pending' }, value: metrics.webhooks.pending },
  { name: 'autobom_webhook_deliveries_stale', type: 'gauge', value: metrics.webhooks.stalePending },
  { name: 'autobom_api_keys', type: 'gauge', labels: { state: 'total' }, value: metrics.apiKeys.total },
  { name: 'autobom_api_keys', type: 'gauge', labels: { state: 'active' }, value: metrics.apiKeys.active },
  { name: 'autobom_api_keys_used_24h', type: 'gauge', value: metrics.apiKeys.usedInWindow },
  { name: 'autobom_integration_connections', type: 'gauge', labels: { state: 'total' }, value: metrics.connections.total },
  { name: 'autobom_integration_connections', type: 'gauge', labels: { state: 'active' }, value: metrics.connections.active },
  { name: 'autobom_integration_connections', type: 'gauge', labels: { state: 'auto_sync_enabled' }, value: metrics.connections.autoSyncEnabled },
]
