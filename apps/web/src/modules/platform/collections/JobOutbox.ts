import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 事务任务外箱（平台蓝图 3.6 / N6-01）：
// 业务写库（建 import-jobs / matching-runs / quotation-runs、改回滚/重试状态）与写入本表在同一个 PostgreSQL 事务里提交；
// 事务回滚时本表记录一并撤销，事务提交后由立即派发与 Worker 定时中继（FOR UPDATE SKIP LOCKED）投递到 BullMQ 队列。
// REST 与后台表单只读（且在后台导航中隐藏），运维状态汇总在 /admin/ops。
export const JobOutbox: CollectionConfig = {
  slug: 'job-outbox',
  labels: N('任务外箱', 'Job Outbox', 'Job Outbox'),
  admin: {
    group: L('系统', 'System'),
    hidden: true,
    useAsTitle: 'jobId',
    defaultColumns: ['queueName', 'jobName', 'jobId', 'status', 'attempts', 'createdAt'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'queueName',
      type: 'select',
      label: L('目标队列', 'Queue'),
      required: true,
      index: true,
      options: [
        { label: 'import-queue', value: 'import-queue' },
        { label: 'matching-queue', value: 'matching-queue' },
        { label: 'export-queue', value: 'export-queue' },
        { label: 'notification-queue', value: 'notification-queue' },
        { label: 'quotation-queue', value: 'quotation-queue' },
        // 数据维护（v0.43.0）：每日维护与人工发起的维护记录
        { label: 'maintenance-queue', value: 'maintenance-queue' },
      ],
    },
    {
      name: 'jobName',
      type: 'text',
      label: L('任务名称', 'Job name'),
      required: true,
    },
    {
      name: 'jobId',
      type: 'text',
      label: L('任务 ID', 'Job ID'),
      required: true,
      index: true,
    },
    {
      name: 'payloadData',
      type: 'json',
      label: L('任务载荷', 'Payload'),
      required: true,
    },
    {
      name: 'jobOptions',
      type: 'json',
      label: L('队列选项', 'Job options'),
    },
    {
      name: 'status',
      type: 'select',
      label: L('派发状态', 'Dispatch status'),
      required: true,
      defaultValue: 'pending',
      index: true,
      options: [
        { label: L('待派发', 'Pending'), value: 'pending' },
        { label: L('已派发', 'Dispatched'), value: 'dispatched' },
        { label: L('派发失败', 'Failed'), value: 'failed' },
      ],
    },
    {
      name: 'attempts',
      type: 'number',
      label: L('派发尝试次数', 'Attempts'),
      required: true,
      defaultValue: 0,
    },
    {
      name: 'lastError',
      type: 'textarea',
      label: L('最近错误', 'Last error'),
    },
    {
      name: 'dispatchedAt',
      type: 'date',
      label: L('派发时间', 'Dispatched at'),
    },
  ],
}
