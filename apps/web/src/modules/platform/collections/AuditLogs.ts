import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const AuditLogs: CollectionConfig = {
  slug: 'audit-logs',
  labels: N('审计日志', 'Audit log', 'Audit Logs'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['action', 'targetType', 'targetId'],
    useAsTitle: 'action',
    group: L('系统', 'System'),
    defaultColumns: ['module', 'action', 'targetType', 'targetId', 'actor', 'createdAt'],
    components: {
      views: {
        // 详情不是编辑表单（审计记录不可改），而是「事实 + 变更前后对比 + 原始记录」。
        // root：连同 Payload 默认的文档头与保存控件一起换掉（只读对象用不上它们），页面地址不变
        edit: {
          root: {
            Component: '/components/admin/AuditLogDetail#AuditLogDetail',
          },
        },
      },
    },
  },
  access: {
    create: () => false,
    read: allow('audit.read'),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'actor', label: L('操作人', 'Actor'), type: 'relationship', relationTo: 'users' },
    {
      name: 'module',
      label: L('模块', 'Module'),
      type: 'text',
      required: true,
      index: true,
      // 列表里显示词典里的叫法，而不是库里存的英文代码
      admin: { components: { Cell: '/components/admin/AuditNameCell#ModuleCell' } },
    },
    {
      name: 'action',
      label: L('动作', 'Action'),
      type: 'text',
      required: true,
      index: true,
      admin: { components: { Cell: '/components/admin/AuditNameCell#ActionCell' } },
    },
    { name: 'targetType', label: L('目标类型', 'Target type'), type: 'text', required: true, index: true },
    { name: 'targetId', label: L('目标 ID', 'Target ID'), type: 'text', required: true, index: true },
    { name: 'beforeData', label: L('变更前', 'Before'), type: 'json' },
    { name: 'afterData', label: L('变更后', 'After'), type: 'json' },
    { name: 'meta', label: L('上下文', 'Context'), type: 'json' },
  ],
}
