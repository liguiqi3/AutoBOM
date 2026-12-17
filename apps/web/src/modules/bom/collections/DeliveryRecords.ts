import type { CollectionConfig } from 'payload'

import { scoped } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 交付台账（平台蓝图 4.7 / N7-03）：
// 记录每次生成的「交付包」（转化结果 + 匹配质量报告 + 未匹配清单），只追加留痕，REST 与后台表单只读，
// 写入经 modules/bom/services/deliveryPackages.ts 统一校验权限、客户范围与四眼审批门禁。
export const DeliveryRecords: CollectionConfig = {
  slug: 'delivery-records',
  labels: N('交付台账', 'Delivery record', 'Delivery Ledger'),
  defaultSort: '-deliveredAt',
  admin: {
    listSearchableFields: ['deliveryNo', 'recipient', 'notes'],
    useAsTitle: 'deliveryNo',
    group: L('转化', 'Conversion'),
    defaultColumns: ['deliveryNo', 'bomFile', 'customer', 'status', 'deliveredBy', 'deliveredAt'],
  },
  access: {
    read: scoped('bom.read', { customer: 'customer', owner: 'deliveredBy' }),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'deliveryNo', label: L('交付编号', 'Delivery no.'), type: 'text', required: true, unique: true, index: true },
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'project', label: L('归属项目', 'Project'), type: 'relationship', relationTo: 'projects', index: true },
    { name: 'exportTemplate', label: L('导出模板', 'Export template'), type: 'relationship', relationTo: 'bom-export-templates' },
    { name: 'packageFile', label: L('交付包文件', 'Delivery package'), type: 'relationship', relationTo: 'stored-files', required: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'generated',
      required: true,
      index: true,
      options: [
        { label: L('已生成', 'Generated'), value: 'generated' },
        { label: L('已交付', 'Delivered'), value: 'delivered' },
        { label: L('已撤回', 'Revoked'), value: 'revoked' },
      ],
    },
    { name: 'summary', label: L('交付摘要', 'Summary'), type: 'json' },
    { name: 'deliveredBy', label: L('经办人', 'Delivered by'), type: 'relationship', relationTo: 'users', required: true, index: true },
    { name: 'recipient', label: L('接收方', 'Recipient'), type: 'text' },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
    { name: 'deliveredAt', label: L('生成/交付时间', 'Delivered at'), type: 'date', required: true, index: true },
  ],
}
