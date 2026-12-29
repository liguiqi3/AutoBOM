import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 每日容量快照（v2.39.0）：每天一行（day 唯一），快照存在 snapshot（JSONB）：数据库连接上限与各状态条数、
// 每进程连接池、可容纳进程数、登录会话的活跃 / 过期 / 全部。只由平台基础设施层的定时轮写入
// （lib/capacityTrendStore.ts 直接写 SQL），REST 与后台表单只读、后台导航里不显示；运维台与
// GET /api/admin/diagnostics 的 capacityTrend 读最近 N 天
export const SystemMetricsDaily: CollectionConfig = {
  slug: 'system-metrics-daily',
  labels: N('容量每日快照', 'Capacity daily snapshot', 'Capacity Daily Snapshots'),
  defaultSort: '-day',
  admin: {
    group: L('系统', 'System'),
    hidden: true,
    defaultColumns: ['day', 'updatedAt'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['day'], unique: true }],
  fields: [
    { name: 'day', label: L('日期', 'Day'), type: 'text', required: true, index: true },
    {
      name: 'snapshot',
      label: L('快照', 'Snapshot'),
      type: 'json',
      required: true,
      admin: {
        description: L(
          '当天的数据库连接、会话与每进程连接池数字（lib/capacityTrend.ts 的 CapacitySnapshot 结构）',
          'The database connections, sessions and per-process pool numbers captured that day (CapacitySnapshot in lib/capacityTrend.ts)',
        ),
      },
    },
  ],
}
