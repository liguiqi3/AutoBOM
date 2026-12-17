import type { CollectionConfig } from 'payload'

import { L, N } from '@/lib/payload/labels'

import { NOTIFICATION_KINDS } from '../services/describe'

// 站内通知：每个接收人一条，只由服务写入（业务模块调 notify 模块的 notifyRecipients）。
// 通知里只存结构化的数据——类型、渲染文案要用的参数、站内链接——标题与正文在读取时按界面语言渲染，
// 所以六种界面语言都能显示；要加新的通知类型只改代码，不用迁移
// 权限是「本人」：只能读到自己名下的通知；标已读走应用接口 POST /api/notifications/read（服务里核对归属）。
// 集合的 REST 写入全部关闭，后台导航里也不显示（它是一个个账号自己的收件箱）
export const Notifications: CollectionConfig = {
  slug: 'notifications',
  labels: N('站内通知', 'Notification', 'Notifications'),
  admin: {
    hidden: true,
    useAsTitle: 'kind',
    defaultColumns: ['kind', 'recipient', 'readAt', 'createdAt'],
  },
  access: {
    create: () => false,
    read: ({ req: { user } }) => (user ? { recipient: { equals: user.id } } : false),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'recipient', label: L('接收人', 'Recipient'), type: 'relationship', relationTo: 'users', required: true, index: true },
    {
      name: 'kind',
      label: L('类型', 'Kind'),
      type: 'text',
      required: true,
      index: true,
      validate: (value: unknown) => (typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value)) || '未知的通知类型',
    },
    {
      name: 'data',
      label: L('参数', 'Data'),
      type: 'json',
      admin: { description: L('渲染文案要用的参数：BOM 名称、客户、截止时间等', 'Parameters used to render the text: BOM label, customer, due time and so on') },
    },
    { name: 'link', label: L('站内链接', 'Link'), type: 'text' },
    { name: 'targetId', label: L('关联记录', 'Target record'), type: 'text', index: true },
    { name: 'readAt', label: L('已读时间', 'Read at'), type: 'date', index: true },
    { name: 'emailedAt', label: L('邮件发出时间', 'Emailed at'), type: 'date' },
  ],
}
