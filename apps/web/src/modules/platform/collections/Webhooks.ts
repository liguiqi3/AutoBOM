import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 出站 Webhook 订阅配置（平台蓝图 3.7 / 4.9 / N8-02）：
// 订阅关键业务事件，推送时附带 HMAC-SHA256 签名（X-AutoBOM-Signature）与指数退避重试，投递结果写入 webhook-deliveries。
export const WEBHOOK_EVENT_OPTIONS = [
  { label: L('BOM 导入完成', 'BOM import completed'), value: 'bom.import.completed' },
  { label: L('BOM 导入失败', 'BOM import failed'), value: 'bom.import.failed' },
  { label: L('BOM 四眼审批通过', 'BOM review approved'), value: 'bom.review.approved' },
  { label: L('BOM 四眼审批驳回', 'BOM review rejected'), value: 'bom.review.rejected' },
  { label: L('BOM 已交付', 'BOM delivered'), value: 'bom.delivered' },
  { label: L('BOM 导出完成', 'BOM export completed'), value: 'bom.export.completed' },
  { label: L('交付包已生成', 'Delivery package created'), value: 'delivery.created' },
  { label: L('外部系统同步完成（Odoo / Jira / Confluence）', 'External system sync completed (Odoo / Jira / Confluence)'), value: 'integration.sync.completed' },
  { label: L('外部系统同步失败（Odoo / Jira API 报错等）', 'External system sync failed (Odoo / Jira API error, etc.)'), value: 'integration.sync.failed' },
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENT_OPTIONS)[number]['value']

export const Webhooks: CollectionConfig = {
  slug: 'webhooks',
  labels: N('出站 Webhook', 'Webhook', 'Outbound Webhooks'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'name',
    group: L('系统', 'System'),
    listSearchableFields: ['name', 'url'],
    defaultColumns: ['name', 'url', 'isActive', 'maxRetries', 'lastDeliveredAt', 'lastStatus'],
  },
  access: {
    read: allow('admin.access'),
    create: allow('roles.manage'),
    update: allow('roles.manage'),
    delete: allow('roles.manage'),
  },
  fields: [
    { name: 'name', label: L('订阅名称', 'Name'), type: 'text', required: true },
    {
      name: 'url',
      label: L('目标回调地址', 'Target URL'),
      type: 'text',
      required: true,
      admin: { description: L('支持 https://（测试环境可使用 mock://local 仅落库不发外网）', 'HTTPS endpoint (or mock://local for offline dry-run)') },
    },
    {
      name: 'signingSecret',
      label: L('签名密钥', 'Signing secret'),
      type: 'text',
      required: true,
      access: { read: () => false },
      admin: { description: L('用于计算 X-AutoBOM-Signature (HMAC-SHA256)，保存后不可明文回读', 'HMAC-SHA256 secret; write-only') },
    },
    {
      name: 'events',
      label: L('订阅事件', 'Subscribed events'),
      type: 'select',
      hasMany: true,
      required: true,
      options: [...WEBHOOK_EVENT_OPTIONS],
    },
    {
      name: 'customer',
      label: L('限定客户（留空为全部）', 'Customer filter (optional)'),
      type: 'relationship',
      relationTo: 'customers',
      index: true,
    },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
    { name: 'maxRetries', label: L('最大重试次数', 'Max retries'), type: 'number', defaultValue: 3, min: 0, max: 5, required: true },
    { name: 'timeoutMs', label: L('超时毫秒', 'Timeout (ms)'), type: 'number', defaultValue: 8000, min: 1000, max: 30000, required: true },
    { name: 'lastDeliveredAt', label: L('最近投递时间', 'Last delivered at'), type: 'date' },
    { name: 'lastStatus', label: L('最近投递状态', 'Last status'), type: 'text' },
  ],
}
