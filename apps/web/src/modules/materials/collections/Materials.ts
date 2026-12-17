import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const Materials: CollectionConfig = {
  slug: 'materials',
  labels: N('物料库', 'Material', 'Materials'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['materialCode', 'normalizedName', 'manufacturerPN', 'manufacturer'],
    useAsTitle: 'materialCode',
    group: L('主数据', 'Master data'),
    defaultColumns: ['materialCode', 'normalizedName', 'category', 'manufacturerPN', 'lifecycleStatus'],
  },
  access: {
    create: allow('materials.write'),
    read: allow('materials.read'),
    update: allow('materials.write'),
    delete: allow('materials.write'),
  },
  fields: [
    { name: 'materialCode', label: L('物料编码', 'Material code'), type: 'text', required: true, unique: true, index: true },
    { name: 'normalizedName', label: L('标准名称', 'Standard name'), type: 'text', required: true, index: true },
    { name: 'category', label: L('分类', 'Category'), type: 'text', index: true },
    { name: 'categoryNode', label: L('所属类目', 'Category node'), type: 'relationship', relationTo: 'material-categories', index: true },
    { name: 'manufacturer', label: L('制造厂商', 'Manufacturer'), type: 'text', index: true },
    { name: 'manufacturerRef', label: L('制造商主数据', 'Manufacturer record'), type: 'relationship', relationTo: 'manufacturers', index: true },
    { name: 'manufacturerPN', label: L('制造商 PN', 'Manufacturer PN'), type: 'text', index: true },
    { name: 'defaultPackage', label: L('默认封装', 'Default package'), type: 'text', index: true },
    {
      name: 'lifecycleStatus',
      label: L('生命周期', 'Lifecycle'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'unknown',
      options: [
        { label: L('量产', 'Active'), value: 'active' },
        { label: L('试产', 'Trial'), value: 'trial' },
        { label: L('停产', 'EOL'), value: 'eol' },
        { label: L('未知', 'Unknown'), value: 'unknown' },
      ],
      index: true,
    },
    { name: 'sourceImportJob', label: L('来源导入任务', 'Source import job'), type: 'relationship', relationTo: 'import-jobs' },
    // 物料库行序（导入顺序）：旧系统同规格选料≈库序首选，作为候选决胜键（见 docs/fixture-comparison-report.md §7）
    { name: 'libraryOrder', label: L('库序', 'Library order'), type: 'number', index: true },
    { name: 'isActive', label: L('有效物料', 'Active material'), type: 'checkbox', defaultValue: true, index: true },
  ],
  hooks: {
    beforeDelete: [requireNoDependents([
      { collection: 'material-aliases', field: 'material', label: DEPENDENT_LABELS.materialAliases },
      { collection: 'material-parameters', field: 'material', label: DEPENDENT_LABELS.materialParameters },
    ])],
    afterChange: [auditAfterChange('materials', 'materials')],
    afterDelete: [auditAfterDelete('materials', 'materials')],
  },
}
