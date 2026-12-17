import type { CollectionConfig } from 'payload'

import { LOCALES, LOCALE_META } from '@/i18n/config'
import { localeOf } from '@/i18n/language'
import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '../services/audit/hooks'

// 定时报表任务配置（平台蓝图 4.8 / N7-04）：
// 支持按运营 / 质量 / 人员 / 综合维度配置定时推送对象与时间窗口，由 Worker 定时投递或管理人员手动触发。
// 报表上记着语言：邮件与 IM 摘要用它写。工作台的报表页新建时带当时界面的语言；在后台直接新建时取后台界面的语言；
// 没有记的旧报表按中文
export const ScheduledReports: CollectionConfig = {
  slug: 'scheduled-reports',
  labels: N('定时报表', 'Scheduled report', 'Scheduled Reports'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['name', 'cronExpression'],
    useAsTitle: 'name',
    group: L('系统', 'System'),
    defaultColumns: ['name', 'reportType', 'cronExpression', 'windowDays', 'isActive', 'lastRunAt'],
  },
  access: {
    read: allow('admin.access'),
    create: allow('admin.access'),
    update: allow('admin.access'),
    delete: allow('admin.access'),
  },
  fields: [
    { name: 'name', label: L('报表名称', 'Report name'), type: 'text', required: true, index: true },
    {
      name: 'reportType',
      label: L('报表类型', 'Report type'),
      type: 'select',
      required: true,
      defaultValue: 'comprehensive',
      index: true,
      options: [
        { label: L('运营指标报表', 'Operations'), value: 'operations' },
        { label: L('质量与补库报表', 'Quality & replenishment'), value: 'quality' },
        { label: L('人员复核绩效报表', 'Reviewer throughput'), value: 'reviewers' },
        { label: L('综合周报/月报', 'Comprehensive'), value: 'comprehensive' },
      ],
    },
    { name: 'cronExpression', label: L('调度表达式', 'Cron expression'), type: 'text', required: true, defaultValue: '0 9 * * 1' },
    { name: 'windowDays', label: L('统计窗口（天）', 'Window (days)'), type: 'number', required: true, defaultValue: 30, min: 1, max: 365 },
    { name: 'customer', label: L('限定客户（可选）', 'Customer scope (optional)'), type: 'relationship', relationTo: 'customers' },
    { name: 'recipients', label: L('邮件收件人', 'Email recipients'), type: 'json' },
    {
      // 选项写每种语言自己的名字（中文、English、日本語……），在哪种后台语言下都认得出来
      name: 'locale',
      label: L('报表语言', 'Report language'),
      type: 'select',
      defaultValue: 'zh',
      options: LOCALES.map((code) => ({ label: LOCALE_META[code].label, value: code })),
      admin: {
        description: L('邮件与即时通讯摘要用这种语言写。新建时取界面的语言，之后可以改', 'The email and the instant-message summary are written in this language. It is taken from the interface language when the report is created and can be changed later'),
      },
    },
    { name: 'notifyIm', label: L('同时推送 IM 群机器人', 'Also push to IM bot'), type: 'checkbox', defaultValue: false },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
    { name: 'lastRunAt', label: L('上次发送时间', 'Last run at'), type: 'date' },
    { name: 'lastRunSummary', label: L('上次发送摘要', 'Last run summary'), type: 'json' },
    { name: 'createdBy', label: L('创建人', 'Created by'), type: 'relationship', relationTo: 'users' },
  ],
  hooks: {
    beforeChange: [
      // 在后台直接新建、没有选语言时取后台界面的语言（工作台的报表页新建时已经带了当时界面的语言）
      ({ data, operation, req }) => {
        if (operation === 'create' && !data.locale) data.locale = localeOf(req.i18n?.language)
        return data
      },
    ],
    afterChange: [auditAfterChange('system', 'scheduled-reports')],
    afterDelete: [auditAfterDelete('system', 'scheduled-reports')],
  },
}
