import type { CollectionConfig } from 'payload'

import { L, N } from '@/lib/payload/labels'

import { compareRecordAccess } from './CompareSessions'

// 对比取舍（清单第 191 节）：对比记录里逐行的取舍——保留原始（keep）或确认更改（accept），撤销是一条 revert，
// 指向被撤销的那一条。只追加不改写：改主意是再记一条，不修改旧记录。取舍写出的复核结论按批次号与动作记在 reviewBatchId /
// reviewAction 上，回得到复核记录。写入经 modules/bom/services/compareSessions.ts，REST 与后台表单只读
export const COMPARE_CHOICE_VALUES = ['keep', 'accept', 'revert'] as const
export type CompareChoiceValue = (typeof COMPARE_CHOICE_VALUES)[number]

export const CompareDecisions: CollectionConfig = {
  slug: 'compare-decisions',
  labels: N('对比取舍', 'Compare decision', 'Compare decisions'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'rowKey',
    group: L('转化', 'Conversion'),
    defaultColumns: ['session', 'rowKey', 'choice', 'createdBy', 'createdAt'],
  },
  access: {
    read: compareRecordAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'session', label: L('对比记录', 'Compare record'), type: 'relationship', relationTo: 'compare-sessions', required: true, index: true },
    // 这一处取舍对应的那一行：换版对比是差异的键，转换对比是 BOM 行，两个文件是带左右前缀的行号
    { name: 'rowKey', label: L('行标识', 'Row key'), type: 'text', required: true },
    { name: 'rowKind', label: L('差异类型', 'Difference kind'), type: 'text' },
    {
      name: 'choice',
      label: L('取舍', 'Choice'),
      type: 'select',
      required: true,
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('保留原始', 'Keep original'), value: 'keep' },
        { label: L('确认更改', 'Accept change'), value: 'accept' },
        { label: L('撤销', 'Revert'), value: 'revert' },
      ],
    },
    {
      name: 'origin',
      label: L('来源', 'Origin'),
      type: 'select',
      defaultValue: 'manual',
      options: [
        { label: L('逐行取舍', 'One row'), value: 'manual' },
        { label: L('整批沿用', 'Carry-over'), value: 'carry' },
        { label: L('批量处理', 'Batch'), value: 'batch' },
      ],
    },
    { name: 'baseRowId', label: L('旧行', 'Base row'), type: 'text' },
    { name: 'targetRowId', label: L('新行', 'Target row'), type: 'text', index: true },
    { name: 'reviewBatchId', label: L('复核批次', 'Review batch'), type: 'text', index: true },
    { name: 'reviewAction', label: L('复核动作', 'Review action'), type: 'text' },
    { name: 'reverts', label: L('撤销的是', 'Reverts'), type: 'relationship', relationTo: 'compare-decisions' },
    { name: 'comment', label: L('备注', 'Notes'), type: 'textarea' },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    { name: 'createdBy', label: L('操作人', 'Done by'), type: 'relationship', relationTo: 'users', required: true, index: true },
  ],
}
