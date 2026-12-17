import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 物料主数据变更申请与审批（平台蓝图 4.3 / N7-02）：
// 支持新建、修改、停用与重复物料合并四类申请；REST 与后台表单只读，所有创建与审批经 changeRequests.ts 执行（带防自审与事务落库）。
export const MaterialChangeRequests: CollectionConfig = {
  slug: 'material-change-requests',
  labels: N('物料变更申请', 'Material change request', 'Material Change Requests'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['reason', 'decisionNote'],
    useAsTitle: 'requestType',
    group: L('主数据', 'Master data'),
    defaultColumns: ['requestType', 'targetMaterial', 'status', 'requestedBy', 'decidedBy', 'createdAt'],
  },
  access: {
    read: allow('materials.read'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'requestType',
      label: L('变更类型', 'Request type'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('新建物料', 'Create material'), value: 'create' },
        { label: L('修改物料', 'Update material'), value: 'update' },
        { label: L('停用物料', 'Deprecate material'), value: 'deprecate' },
        { label: L('合并重复物料', 'Merge duplicate'), value: 'merge' },
      ],
    },
    {
      name: 'targetMaterial',
      label: L('目标物料', 'Target material'),
      type: 'relationship',
      relationTo: 'materials',
      index: true,
    },
    {
      name: 'duplicateMaterial',
      label: L('待合并重复物料', 'Duplicate material'),
      type: 'relationship',
      relationTo: 'materials',
      index: true,
    },
    {
      name: 'proposedChanges',
      label: L('拟变更内容', 'Proposed changes'),
      type: 'json',
      required: true,
    },
    {
      // 审批通过的那一刻、在同一个事务里记下：目标物料各拟变更字段改之前的值（与拟变更内容同一口径）。
      // 新建与合并申请没有逐字段的旧值，驳回的申请没有改动，都是空的；这一版之前通过的申请也是空的（清单第 143 节）
      name: 'previousChanges',
      label: L('改之前的值', 'Values before the change'),
      type: 'json',
    },
    { name: 'reason', label: L('申请原因', 'Reason'), type: 'textarea', required: true },
    {
      name: 'status',
      label: L('审批状态', 'Approval status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'pending',
      required: true,
      index: true,
      options: [
        { label: L('待审批', 'Pending'), value: 'pending' },
        { label: L('已通过', 'Approved'), value: 'approved' },
        { label: L('已驳回', 'Rejected'), value: 'rejected' },
      ],
    },
    { name: 'requestedBy', label: L('申请人', 'Requested by'), type: 'relationship', relationTo: 'users', required: true, index: true },
    { name: 'decidedBy', label: L('审批人', 'Decided by'), type: 'relationship', relationTo: 'users', index: true },
    { name: 'decidedAt', label: L('审批时间', 'Decided at'), type: 'date' },
    { name: 'decisionNote', label: L('审批意见', 'Decision note'), type: 'textarea' },
  ],
}
