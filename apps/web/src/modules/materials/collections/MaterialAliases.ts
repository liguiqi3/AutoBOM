import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const MaterialAliases: CollectionConfig = {
  slug: 'material-aliases',
  labels: N('物料别名', 'Material alias', 'Material Aliases'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['material', 'aliasType', 'aliasValue', 'vendorName', 'isPrimary', 'updatedAt'],
    listSearchableFields: ['aliasValue', 'vendorName'],
    useAsTitle: 'aliasValue',
    group: L('主数据', 'Master data'),
  },
  access: {
    create: allow('materials.write'),
    read: allow('materials.read'),
    update: allow('materials.write'),
    delete: allow('materials.write'),
  },
  fields: [
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', required: true, index: true },
    {
      name: 'aliasType',
      label: L('别名类型', 'Alias type'),
      type: 'select',
      required: true,
      options: [
        { label: L('制造商 PN', 'Manufacturer PN'), value: 'manufacturerPN' },
        { label: L('供应商 PN', 'Supplier PN'), value: 'supplierPN' },
        { label: L('客户 PN', 'Customer PN'), value: 'customerPN' },
        { label: L('历史名称', 'Previous name'), value: 'legacyName' },
      ],
    },
    { name: 'aliasValue', label: L('别名值', 'Alias value'), type: 'text', required: true, index: true },
    { name: 'vendorName', label: L('供应商/厂商', 'Supplier / manufacturer'), type: 'text' },
    { name: 'isPrimary', label: L('主别名', 'Primary'), type: 'checkbox', defaultValue: false },
  ],
}
