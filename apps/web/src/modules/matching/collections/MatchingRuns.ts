import type { CollectionConfig } from 'payload'

import { auditAfterChange } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const MatchingRuns: CollectionConfig = {
  slug: 'matching-runs',
  labels: N('匹配记录', 'Matching run', 'Matching Runs'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'status',
    group: L('转化', 'Conversion'),
    defaultColumns: ['bomFile', 'ruleVersion', 'status', 'durationMs', 'createdAt'],
  },
  access: {
    create: allow('data.maintain'),
    read: scoped('bom.read', { customer: 'customer' }),
    update: allow('data.maintain'),
    delete: allow('data.maintain'),
  },
  fields: [
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'ruleVersion', label: L('规则版本', 'Rule version'), type: 'relationship', relationTo: 'rule-versions', required: true, index: true },
    // 这次匹配对着哪个物料库跑的（清单第 205 节）：与规则版本同一类留痕。早于物料库的运行、以及库被删掉之后为空，
    // 库的名字与当时的修订号另记在 stats.materialLibrary 里
    { name: 'materialLibrary', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', index: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      required: true,
      defaultValue: 'queued',
      options: [
        { label: L('排队中', 'Queued'), value: 'queued' },
        { label: L('运行中', 'Running'), value: 'running' },
        { label: L('已完成', 'Completed'), value: 'completed' },
        { label: L('失败', 'Failed'), value: 'failed' },
        { label: L('已取消', 'Cancelled'), value: 'cancelled' },
      ],
      index: true,
    },
    { name: 'startedAt', label: L('开始时间', 'Started at'), type: 'date' },
    { name: 'finishedAt', label: L('结束时间', 'Ended at'), type: 'date' },
    { name: 'durationMs', label: L('耗时 ms', 'Elapsed (ms)'), type: 'number' },
    { name: 'stats', label: L('统计', 'Stats'), type: 'json' },
    { name: 'triggeredBy', label: L('触发人', 'Triggered by'), type: 'relationship', relationTo: 'users' },
    { name: 'errorMessage', label: L('错误信息', 'Error message'), type: 'textarea' },
  ],
  hooks: {
    beforeDelete: [requireNoDependents([
      { collection: 'matching-candidates', field: 'matchingRun', label: DEPENDENT_LABELS.matchingCandidates },
      { collection: 'bom-row-reviews', field: 'matchingRun', label: DEPENDENT_LABELS.manualReviews },
    ])],
    afterChange: [auditAfterChange('matching', 'matching-runs')],
  },
}
