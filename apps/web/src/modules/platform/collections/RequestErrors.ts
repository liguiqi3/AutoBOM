import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 接口错误记录（清单第 141 节）：路由回 500 之前，由平台基础设施层直接写 SQL 记下的一条——
// 追踪号、方法、路径、状态码、错误的名称 / 原因 / 代码 / 调用栈、账号、应用版本（lib/errors/record.ts；
// 原因与调用栈落库之前抹掉了口令，不记请求体、查询串与请求头）。
// 这里只读：后台按追踪号搜，运维台（/admin/ops）有查询框与最近 20 条。
// 保留期固定 90 天，由每日维护清理（services/dataRetention.ts）
export const RequestErrors: CollectionConfig = {
  slug: 'request-errors',
  labels: N('接口错误记录', 'Request error'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'requestId',
    group: L('系统', 'System'),
    listSearchableFields: ['requestId', 'path', 'errorMessage'],
    defaultColumns: ['createdAt', 'method', 'path', 'requestId', 'errorName', 'user'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'requestId', label: L('追踪号', 'Tracking ID'), type: 'text', required: true, index: true },
    { name: 'method', label: L('请求方法', 'Method'), type: 'text' },
    { name: 'path', label: L('路径', 'Path'), type: 'text' },
    { name: 'status', label: L('HTTP 状态码', 'HTTP status'), type: 'number', required: true, defaultValue: 500 },
    { name: 'errorName', label: L('错误名称', 'Error name'), type: 'text' },
    { name: 'errorMessage', label: L('错误原因', 'Error message'), type: 'textarea' },
    { name: 'errorCode', label: L('错误代码', 'Error code'), type: 'text' },
    { name: 'stack', label: L('调用栈', 'Stack trace'), type: 'textarea' },
    { name: 'user', label: L('账号', 'Account'), type: 'relationship', relationTo: 'users' },
    { name: 'appVersion', label: L('应用版本', 'App version'), type: 'text' },
  ],
}
