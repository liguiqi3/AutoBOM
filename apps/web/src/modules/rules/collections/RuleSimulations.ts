import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { clearSimulationRows } from '../services/simulations/rows'

import { L, N } from '@/lib/payload/labels'

// 发布前仿真的记录（清单第 139 节）：每一次仿真追加一条——谁、何时、对哪个草稿、拿哪个版本当基线、用了哪些 BOM、
// 比较了多少行、匹配率怎么变、丢了多少命中、多少行的首选变了、有没有过门槛。逐行的差异在 rule-simulation-rows。
// 记录只由仿真服务写入（入队时新建、Worker 跑完回填），不开放修改：结果不能事后改，要重来就再仿真一次。
// 看记录、删记录与发起仿真用的是同一个权限点：差异里有样本 BOM 的行与物料，属于能发布规则的人才看的内容
export const RuleSimulations: CollectionConfig = {
  slug: 'rule-simulations',
  labels: N('仿真记录', 'Simulation run', 'Simulation runs'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'draftVersion',
    group: L('规则', 'Rules'),
    defaultColumns: ['draftVersion', 'status', 'sampleSource', 'rowCount', 'rateDelta', 'lostCount', 'changedCount', 'gatePassed', 'requestedBy', 'createdAt'],
  },
  access: {
    create: () => false,
    read: allow('rules.publish'),
    update: () => false,
    delete: allow('rules.publish'),
  },
  fields: [
    { name: 'draftVersion', label: L('草稿版本', 'Draft version'), type: 'relationship', relationTo: 'rule-versions', required: true, index: true },
    { name: 'baselineVersion', label: L('对比基线', 'Baseline version'), type: 'relationship', relationTo: 'rule-versions', index: true },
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
      ],
      index: true,
    },
    {
      name: 'sampleSource',
      label: L('样本来源', 'Sample source'),
      type: 'select',
      required: true,
      options: [
        { label: L('固定样本清单', 'Fixed sample list'), value: 'preset' },
        { label: L('最近三份', 'Latest BOMs'), value: 'latest' },
        { label: L('自选 BOM', 'Chosen BOMs'), value: 'custom' },
      ],
      index: true,
    },
    // 参加比较的 BOM：ID 与当时的叫法、行数、实际比较的行数。BOM 之后被删了，记录里仍看得出用的是哪一份
    { name: 'samples', label: L('样本 BOM', 'Sample BOMs'), type: 'json' },
    { name: 'rowCount', label: L('比较行数', 'Rows compared'), type: 'number' },
    { name: 'truncated', label: L('超过行数上限', 'Row cap reached'), type: 'checkbox', defaultValue: false },
    // 仿真那一刻草稿规则的指纹：发布门槛拿它与草稿现在的指纹比，不一样就是仿真之后规则改过
    { name: 'rulesFingerprint', label: L('规则指纹', 'Rules fingerprint'), type: 'text', index: true },
    { name: 'baselineRate', label: L('基线匹配率（%）', 'Baseline match rate %'), type: 'number' },
    { name: 'candidateRate', label: L('草稿匹配率（%）', 'Draft match rate %'), type: 'number' },
    { name: 'rateDelta', label: L('匹配率变化（百分点）', 'Rate change (percentage points)'), type: 'number' },
    { name: 'lostCount', label: L('丢失命中（行）', 'Lost hits'), type: 'number' },
    { name: 'changedCount', label: L('首选变化（行）', 'Top pick changes'), type: 'number' },
    // 判定时允许的下降（百分点），与门槛过没过一起记下：之后设置改了，当时是按什么判的仍然看得出
    { name: 'maxRateDrop', label: L('允许的下降（百分点）', 'Allowed drop (percentage points)'), type: 'number' },
    { name: 'gatePassed', label: L('门槛通过', 'Gate passed'), type: 'checkbox', defaultValue: false },
    { name: 'summary', label: L('统计', 'Summary'), type: 'json' },
    { name: 'requestedBy', label: L('发起人', 'Requested by'), type: 'relationship', relationTo: 'users' },
    { name: 'startedAt', label: L('开始时间', 'Started at'), type: 'date' },
    { name: 'finishedAt', label: L('结束时间', 'Ended at'), type: 'date' },
    { name: 'durationMs', label: L('耗时 ms', 'Elapsed (ms)'), type: 'number' },
    // 已知的失败原因记成代码（界面按语言取词）；别的原因看错误信息
    {
      name: 'failureCode',
      label: L('失败原因', 'Failure reason'),
      type: 'select',
      options: [
        { label: L('草稿版本已删除或已不是草稿', 'Draft version no longer a draft'), value: 'draft_gone' },
        { label: L('样本 BOM 已不存在', 'Sample BOMs no longer exist'), value: 'samples_gone' },
      ],
      index: true,
    },
    { name: 'errorMessage', label: L('错误信息', 'Error message'), type: 'textarea' },
  ],
  hooks: {
    beforeDelete: [async ({ id, req }) => clearSimulationRows(req.payload, [String(id)], req)],
    afterChange: [auditAfterChange('rules', 'rule-simulations')],
    afterDelete: [auditAfterDelete('rules', 'rule-simulations')],
  },
}
