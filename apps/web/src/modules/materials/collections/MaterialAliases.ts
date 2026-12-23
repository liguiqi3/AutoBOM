import type { CollectionConfig } from 'payload'

import { L, N } from '@/lib/payload/labels'

import { assertLibraryWritable, libraryOfParent, libraryRead, libraryWrite } from '../services/libraryAccess'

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
    create: libraryWrite,
    read: libraryRead,
    update: libraryWrite,
    delete: libraryWrite,
  },
  hooks: {
    // 库跟着物料走（校验之前补上，访问控制与匹配的查询按它过滤）
    beforeValidate: [libraryOfParent],
    beforeChange: [assertLibraryWritable],
  },
  fields: [
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', required: true, index: true },
    // 所属物料库：按物料带过来的冗余列。物料库整份导入是直接写表，自己填；别名匹配按它限定在一个库里找
    { name: 'library', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', index: true, admin: { hidden: true } },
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
