import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { L, N } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '@/modules/platform'

// 制造商主数据（平台蓝图 4.3 / N7-01）：统一品牌名称、常见别名与优选等级
export const Manufacturers: CollectionConfig = {
  slug: 'manufacturers',
  labels: N('制造商', 'Manufacturer', 'Manufacturers'),
  defaultSort: 'name',
  admin: {
    listSearchableFields: ['code', 'name', 'country'],
    useAsTitle: 'name',
    group: L('主数据', 'Master data'),
    defaultColumns: ['code', 'name', 'tier', 'country', 'isActive'],
  },
  access: {
    create: allow('materials.write'),
    read: allow('materials.read'),
    update: allow('materials.write'),
    delete: allow('materials.write'),
  },
  fields: [
    { name: 'code', label: L('制造商编码', 'Manufacturer code'), type: 'text', required: true, unique: true, index: true },
    { name: 'name', label: L('制造商名称', 'Manufacturer name'), type: 'text', required: true, index: true },
    {
      name: 'aliases',
      label: L('常见别名', 'Aliases'),
      type: 'json',
      admin: { description: L('字符串数组，如 ["TI", "Texas Instruments", "德州仪器"]', 'String array of alternate spellings') },
    },
    { name: 'country', label: L('国家/地区', 'Country / Region'), type: 'text' },
    { name: 'website', label: L('官网', 'Website'), type: 'text' },
    {
      name: 'tier',
      label: L('等级', 'Tier'),
      type: 'select',
      defaultValue: 'standard',
      required: true,
      index: true,
      options: [
        { label: L('优选品牌', 'Preferred'), value: 'preferred' },
        { label: L('标准品牌', 'Standard'), value: 'standard' },
        { label: L('受限品牌', 'Restricted'), value: 'restricted' },
      ],
    },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    beforeDelete: [
      requireNoDependents([{ collection: 'materials', field: 'manufacturerRef', label: DEPENDENT_LABELS.materials }]),
    ],
    afterChange: [auditAfterChange('materials', 'manufacturers')],
    afterDelete: [auditAfterDelete('materials', 'manufacturers')],
  },
}
