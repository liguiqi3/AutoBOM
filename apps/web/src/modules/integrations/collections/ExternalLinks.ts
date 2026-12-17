import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 外部系统双向追溯台账（external-links）：
// 记录 AutoBOM 内部实体（BOM / 交付记录 / 物料变更申请）与外部系统对象（Odoo mrp.bom / mrp.eco / Jira Issue / Confluence Page）的对应关系与同步状态。
// REST 与后台只读，统一经 modules/integrations 服务写入并留审计。
export const ExternalLinks: CollectionConfig = {
  slug: 'external-links',
  labels: N('外部系统追溯', 'External link', 'External Links'),
  defaultSort: '-lastSyncedAt',
  admin: {
    useAsTitle: 'externalKey',
    group: L('系统', 'System'),
    listSearchableFields: ['externalKey', 'externalUrl', 'localId'],
    defaultColumns: ['provider', 'externalType', 'externalKey', 'localCollection', 'syncStatus', 'lastSyncedAt'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'connection', label: L('连接配置', 'Connection'), type: 'relationship', relationTo: 'integration-connections', index: true },
    {
      name: 'provider',
      label: L('外部系统', 'Provider'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('Odoo PLM', 'Odoo PLM'), value: 'odoo' },
        { label: L('Jira', 'Jira'), value: 'jira' },
        { label: L('Confluence', 'Confluence'), value: 'confluence' },
        { label: L('通用 ERP', 'Generic ERP'), value: 'generic_erp' },
      ],
    },
    {
      name: 'externalType',
      label: L('外部对象类型', 'External type'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('Odoo BOM (mrp.bom)', 'Odoo BOM'), value: 'odoo_bom' },
        { label: L('Odoo ECO (mrp.eco)', 'Odoo ECO'), value: 'odoo_eco' },
        { label: L('Jira 问题单', 'Jira issue'), value: 'jira_issue' },
        { label: L('Confluence 知识页', 'Confluence page'), value: 'confluence_page' },
      ],
    },
    { name: 'externalKey', label: L('外部编号 / ID', 'External key / ID'), type: 'text', required: true, index: true },
    { name: 'externalUrl', label: L('外部链接', 'External URL'), type: 'text' },
    { name: 'localCollection', label: L('站内实体类型', 'Local collection'), type: 'text', required: true, index: true },
    { name: 'localId', label: L('站内实体 ID', 'Local ID'), type: 'text', required: true, index: true },
    {
      name: 'syncStatus',
      label: L('同步状态', 'Sync status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'synced',
      required: true,
      index: true,
      options: [
        { label: L('已同步', 'Synced'), value: 'synced' },
        { label: L('外部更新', 'Updated from remote'), value: 'remote_updated' },
        { label: L('失败', 'Failed'), value: 'failed' },
      ],
    },
    { name: 'metadata', label: L('同步摘要', 'Metadata'), type: 'json' },
    { name: 'lastSyncedAt', label: L('最近同步时间', 'Last synced at'), type: 'date', required: true, index: true },
  ],
}
