import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 数据维护记录（平台蓝图 4.10，v0.43.0）：每一次存储对账、孤儿对象回收、保留期清理都追加一条——
// 谁触发的（人在后台点的，还是每日维护）、什么时候开始结束、结果如何、异常是什么。
// 只追加、只读（后台的数据维护页读最近几条）；真的删了东西的动作另记审计（回收孤儿对象、清理运行记录）。
// 由 modules/platform/services/maintenanceRuns.ts 用 SQL 写入：认领是「比较并设置」，同一个记录只会被执行一次
export const MaintenanceRuns: CollectionConfig = {
  slug: 'maintenance-runs',
  labels: N('数据维护记录', 'Maintenance run', 'Maintenance Runs'),
  defaultSort: '-createdAt',
  admin: {
    group: L('系统', 'System'),
    useAsTitle: 'kind',
    listSearchableFields: ['kind', 'status', 'error'],
    defaultColumns: ['kind', 'origin', 'status', 'requestedBy', 'startedAt', 'finishedAt'],
  },
  access: {
    read: allow('data.maintain'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'kind',
      label: L('维护类型', 'Kind'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('存储对账', 'Storage scan'), value: 'storage_scan' },
        { label: L('回收孤儿对象', 'Orphan sweep'), value: 'storage_sweep' },
        { label: L('保留期清理', 'Retention prune'), value: 'retention' },
        { label: L('每日维护', 'Daily maintenance'), value: 'scheduled' },
      ],
    },
    {
      name: 'origin',
      label: L('触发方式', 'Origin'),
      type: 'select',
      required: true,
      defaultValue: 'manual',
      options: [
        { label: L('人工', 'Manual'), value: 'manual' },
        { label: L('定时', 'Scheduled'), value: 'scheduled' },
      ],
    },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'queued',
      index: true,
      options: [
        { label: L('排队中', 'Queued'), value: 'queued' },
        { label: L('执行中', 'Running'), value: 'running' },
        { label: L('已完成', 'Completed'), value: 'completed' },
        { label: L('失败', 'Failed'), value: 'failed' },
      ],
    },
    { name: 'requestedBy', label: L('发起人', 'Requested by'), type: 'relationship', relationTo: 'users', index: true },
    { name: 'startedAt', label: L('开始时间', 'Started at'), type: 'date' },
    { name: 'finishedAt', label: L('结束时间', 'Finished at'), type: 'date' },
    { name: 'summary', label: L('结果汇总', 'Summary'), type: 'json' },
    // 涉及到的对象的样例（最多 20 个键）：排查时看，不存全量清单
    { name: 'samples', label: L('样例', 'Samples'), type: 'json' },
    { name: 'error', label: L('错误信息', 'Error'), type: 'textarea' },
  ],
}
