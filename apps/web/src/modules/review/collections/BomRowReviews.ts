import type { CollectionConfig } from 'payload'

import { auditAfterChange } from '@/modules/platform'
import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const BomRowReviews: CollectionConfig = {
  slug: 'bom-row-reviews',
  labels: N('人工确认', 'Review', 'Reviews'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['bomRow', 'action', 'selectedMaterial', 'reviewedBy', 'reviewedAt'],
    useAsTitle: 'action',
    group: L('转化', 'Conversion'),
  },
  access: {
    create: allow('bom.review'),
    read: scoped('bom.read', { customer: 'customer' }),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', required: true, index: true },
    { name: 'matchingRun', label: L('匹配运行', 'Matching run'), type: 'relationship', relationTo: 'matching-runs', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'selectedCandidate', label: L('选中候选', 'Selected candidate'), type: 'relationship', relationTo: 'matching-candidates' },
    { name: 'selectedMaterial', label: L('选中物料', 'Selected material'), type: 'relationship', relationTo: 'materials' },
    {
      name: 'action',
      label: L('动作', 'Action'),
      type: 'select',
      required: true,
      options: [
        { label: L('确认候选', 'Confirm candidate'), value: 'confirm_candidate' },
        { label: L('手工绑定', 'Manual bind'), value: 'manual_bind' },
        { label: L('全部驳回', 'Reject all'), value: 'reject_all' },
        { label: L('标记待处理', 'Hold'), value: 'mark_pending' },
        { label: L('忽略行', 'Ignore row'), value: 'ignore_row' },
        // 第六种结论（阶段 3-3）：行回到待处理，候选的确认标记一并清掉。记录只追加，所以「撤销一批」就是给同一批行追加这一条
        { label: L('重新打开', 'Reopen'), value: 'reopen' },
      ],
      index: true,
    },
    { name: 'comment', label: L('备注', 'Notes'), type: 'textarea' },
    { name: 'reviewedBy', label: L('确认人', 'Reviewer'), type: 'relationship', relationTo: 'users', required: true },
    { name: 'reviewedAt', label: L('确认时间', 'Reviewed at'), type: 'date', required: true },
    // 同一次批量操作写出的几条记录共用一个批次号：撤销这一批时按它找出行，再看每行之后有没有被别人改过
    { name: 'batchId', label: L('批次', 'Batch'), type: 'text', index: true },
  ],
  hooks: {
    afterChange: [auditAfterChange('matching', 'bom-row-reviews')],
  },
}
