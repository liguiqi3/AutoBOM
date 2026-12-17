import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// Webhook 投递日志（平台蓝图 4.9 / N8-02）：
// 记录每一次出站推送的事件、负载快照、HTTP 状态、重试次数与耗时；REST/后台只读，统一经 webhooks 服务追加与重放。
export const WebhookDeliveries: CollectionConfig = {
  slug: 'webhook-deliveries',
  labels: N('Webhook 投递日志', 'Webhook delivery', 'Webhook Deliveries'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'event',
    group: L('系统', 'System'),
    listSearchableFields: ['event', 'targetUrl', 'errorMessage'],
    defaultColumns: ['event', 'webhook', 'status', 'httpStatus', 'attempts', 'durationMs', 'createdAt'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'webhook', label: L('订阅配置', 'Webhook'), type: 'relationship', relationTo: 'webhooks', required: true, index: true },
    { name: 'event', label: L('事件类型', 'Event'), type: 'text', required: true, index: true },
    { name: 'deliveryKey', label: L('投递编号', 'Delivery ID'), type: 'text', required: true, unique: true, index: true },
    { name: 'targetUrl', label: L('目标地址', 'Target URL'), type: 'text', required: true },
    {
      name: 'status',
      label: L('投递状态', 'Status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'pending',
      required: true,
      index: true,
      options: [
        { label: L('待发送', 'Pending'), value: 'pending' },
        { label: L('已送达', 'Delivered'), value: 'delivered' },
        { label: L('失败', 'Failed'), value: 'failed' },
      ],
    },
    { name: 'httpStatus', label: L('HTTP 状态码', 'HTTP status'), type: 'number' },
    { name: 'attempts', label: L('尝试次数', 'Attempts'), type: 'number', defaultValue: 0, required: true },
    { name: 'durationMs', label: L('耗时 (ms)', 'Duration (ms)'), type: 'number' },
    { name: 'requestBody', label: L('请求负载', 'Request payload'), type: 'json' },
    { name: 'responseSnippet', label: L('响应片段', 'Response snippet'), type: 'textarea' },
    { name: 'errorMessage', label: L('错误信息', 'Error message'), type: 'textarea' },
    { name: 'deliveredAt', label: L('完成时间', 'Delivered at'), type: 'date' },
  ],
}
