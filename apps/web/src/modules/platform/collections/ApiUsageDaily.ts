import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 开放 API 用量（v0.41.0）：每个 API 密钥每天一行，记请求数、转化的次数与行数、被限流与被拒绝的次数、各接口的请求数。
// 只由平台服务 modules/platform/services/apiUsage.ts 用 SQL 累加写入（每条请求一次原子累加；每日转化额度的预留
// 靠同一行上的原子累加，失败与幂等重放会把预留还回去），REST 与后台表单只读、后台导航里不显示：
// 密钥持有人在 GET /api/v1/usage 看自己的，管理人员在 /admin/integrations 看全体的。
// 「一天」按 API_USAGE_TIMEZONE（默认 Asia/Shanghai）的自然日计算，day 就是那个时区下的 YYYY-MM-DD
export const ApiUsageDaily: CollectionConfig = {
  slug: 'api-usage-daily',
  labels: N('API 用量', 'API usage', 'API Usage'),
  admin: {
    group: L('系统', 'System'),
    hidden: true,
    defaultColumns: ['keyPrefix', 'day', 'requests', 'conversions', 'convertedRows', 'rateLimited'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  // 一个密钥一天只有一行：额度预留的 INSERT … ON CONFLICT 靠这个唯一索引
  indexes: [{ fields: ['key', 'day'], unique: true }],
  fields: [
    {
      name: 'key',
      label: L('API 密钥', 'API key'),
      type: 'relationship',
      relationTo: 'api-keys',
      index: true,
      admin: {
        description: L('密钥被删除后置空，用量历史保留，靠密钥前缀仍能认出是哪把密钥', 'Becomes empty once the key is deleted; the history stays and the key prefix tells which key it was'),
      },
    },
    { name: 'keyPrefix', label: L('密钥前缀', 'Key prefix'), type: 'text', required: true },
    { name: 'day', label: L('日期', 'Day'), type: 'text', required: true, index: true },
    { name: 'requests', label: L('请求数', 'Requests'), type: 'number', defaultValue: 0, min: 0 },
    { name: 'conversions', label: L('转化次数', 'Conversions'), type: 'number', defaultValue: 0, min: 0 },
    { name: 'convertedRows', label: L('转化行数', 'Rows converted'), type: 'number', defaultValue: 0, min: 0 },
    { name: 'rateLimited', label: L('被限流次数', 'Rate limited'), type: 'number', defaultValue: 0, min: 0 },
    { name: 'denied', label: L('被拒绝次数', 'Denied'), type: 'number', defaultValue: 0, min: 0 },
    { name: 'endpoints', label: L('各接口请求数', 'Requests by endpoint'), type: 'json' },
    {
      name: 'quotaAlerts',
      label: L('已提醒的额度阈值', 'Quota alerts sent'),
      type: 'json',
      admin: {
        description: L(
          '今天已经提醒过哪些额度阈值，形如 {"80": 10}：额度为 10 时提醒过 80% 这一档。额度调整之后按新额度重新提醒',
          'Which quota thresholds were already alerted today, for example {"80": 10}: the 80% tier was sent while the quota was 10. After the quota changes the tiers alert again',
        ),
      },
    },
  ],
}
