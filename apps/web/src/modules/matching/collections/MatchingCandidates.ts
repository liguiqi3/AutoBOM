import type { CollectionConfig } from 'payload'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const MatchingCandidates: CollectionConfig = {
  slug: 'matching-candidates',
  labels: N('匹配候选', 'Matching candidate', 'Matching Candidates'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'reasonSummary',
    group: L('转化', 'Conversion'),
    defaultColumns: ['bomRow', 'material', 'rank', 'score', 'reviewStatus', 'isSelected'],
  },
  access: {
    create: allow('data.maintain'),
    read: scoped('bom.read', { customer: 'customer' }),
    update: allow('data.maintain'),
    delete: allow('data.maintain'),
  },
  fields: [
    { name: 'matchingRun', label: L('匹配运行', 'Matching run'), type: 'relationship', relationTo: 'matching-runs', required: true, index: true },
    { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'material', label: L('候选物料', 'Candidate'), type: 'relationship', relationTo: 'materials' },
    { name: 'rank', label: L('排序', 'Order'), type: 'number', required: true, index: true },
    { name: 'score', label: L('得分', 'Score'), type: 'number', required: true },
    {
      name: 'matchSource',
      label: L('匹配来源', 'Match source'),
      type: 'select',
      defaultValue: 'rule',
      options: [
        { label: L('PN', 'PN'), value: 'pn' },
        { label: L('精准参数', 'Exact parameters'), value: 'precise' },
        { label: L('档位', 'Gear'), value: 'gear' },
        { label: L('规则', 'Rule'), value: 'rule' },
        { label: L('真值增强', 'Truth boosted'), value: 'truth' },
      ],
    },
    { name: 'reasonSummary', label: L('匹配依据摘要', 'Match reason'), type: 'textarea' },
    { name: 'scoreBreakdown', label: L('得分明细', 'Score breakdown'), type: 'json' },
    {
      name: 'reviewStatus',
      label: L('确认状态', 'Review status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'pending',
      options: [
        { label: L('待确认', 'Pending'), value: 'pending' },
        { label: L('已确认', 'Confirmed'), value: 'confirmed' },
        { label: L('已驳回', 'Rejected'), value: 'rejected' },
      ],
      index: true,
    },
    { name: 'isSelected', label: L('已选中', 'Selected'), type: 'checkbox', defaultValue: false, index: true },
  ],
}
