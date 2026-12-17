import type { CollectionConfig } from 'payload'

import { scoped } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// BOM 状态流转与冻结记录（蓝图 4.4 / N5-03）：只追加不修改不删除。
// 所有写入必须经 bom 模块的生命周期服务（加锁、校验状态机与权限点后落库），REST 与后台表单不开放写入。
export const BomStatusTransitions: CollectionConfig = {
  slug: 'bom-status-transitions',
  labels: N('BOM 状态流转', 'BOM status transition', 'BOM Status Transitions'),
  defaultSort: '-transitionedAt',
  admin: {
    group: L('转化', 'Conversion'),
    defaultColumns: ['bomFile', 'action', 'fromStage', 'toStage', 'actor', 'transitionedAt'],
  },
  access: {
    read: scoped('bom.read', { customer: 'customer' }),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    {
      name: 'action',
      label: L('流转动作', 'Action'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('标记已交付', 'Mark delivered'), value: 'deliver' },
        { label: L('撤回交付', 'Reopen delivery'), value: 'reopen_delivery' },
        { label: L('归档', 'Archive'), value: 'archive' },
        { label: L('取消归档', 'Unarchive'), value: 'unarchive' },
        { label: L('冻结', 'Freeze'), value: 'freeze' },
        { label: L('解冻', 'Unfreeze'), value: 'unfreeze' },
      ],
    },
    { name: 'fromStage', label: L('流转前阶段', 'From stage'), type: 'text', required: true },
    { name: 'toStage', label: L('流转后阶段', 'To stage'), type: 'text', required: true },
    {
      name: 'fromLifecycle',
      label: L('流转前状态', 'From lifecycle'),
      type: 'select',
      required: true,
      options: [
        { label: L('活跃', 'Active'), value: 'active' },
        { label: L('已交付', 'Delivered'), value: 'delivered' },
        { label: L('已归档', 'Archived'), value: 'archived' },
      ],
    },
    {
      name: 'toLifecycle',
      label: L('流转后状态', 'To lifecycle'),
      type: 'select',
      required: true,
      options: [
        { label: L('活跃', 'Active'), value: 'active' },
        { label: L('已交付', 'Delivered'), value: 'delivered' },
        { label: L('已归档', 'Archived'), value: 'archived' },
      ],
    },
    { name: 'fromFrozen', label: L('流转前冻结', 'Was frozen'), type: 'checkbox', defaultValue: false },
    { name: 'toFrozen', label: L('流转后冻结', 'Is frozen'), type: 'checkbox', defaultValue: false },
    { name: 'actor', label: L('操作人', 'Actor'), type: 'relationship', relationTo: 'users', required: true, index: true },
    { name: 'note', label: L('说明', 'Note'), type: 'text', maxLength: 2000 },
    { name: 'transitionedAt', label: L('流转时间', 'Transitioned at'), type: 'date', required: true, index: true },
  ],
}
