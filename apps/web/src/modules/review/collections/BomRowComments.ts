import type { AccessArgs, CollectionConfig, Where } from 'payload'

import { auditAfterChange } from '@/modules/platform'
import { can, scopeConstraint } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 行级评论（平台蓝图 9.2、阶段 3-4）：复核时在某一行下留的话。两种：内部备注（只有带「复核：内部备注」权限点的人
// 看得到）与对客户的提问（该客户范围内的人都看得到）。只追加不改：添加与标「已解决」都经 review 模块的服务
// （services/comments.ts），对 Payload REST 与后台表单不开放写入
export const BomRowComments: CollectionConfig = {
  slug: 'bom-row-comments',
  labels: N('行评论', 'Row comment', 'Row comments'),
  defaultSort: 'createdAt',
  admin: {
    defaultColumns: ['bomRow', 'kind', 'author', 'body', 'createdAt'],
    useAsTitle: 'body',
    group: L('转化', 'Conversion'),
  },
  access: {
    // 只经模块服务写入（服务里以 overrideAccess 执行）；新建、修改、删除对外一律关闭，标已解决也走服务
    create: () => false,
    // 按客户范围读；内部备注只有带权限点的人看得到
    read: ({ req }: AccessArgs) => {
      if (!req.user || !can(req.user, 'bom.read')) return false
      const scope = scopeConstraint(req.user, { customer: 'customer' })
      if (!scope) return false
      if (can(req.user, 'review.note')) return scope
      const questionsOnly: Where = { kind: { not_equals: 'internal' } }
      return scope === true ? questionsOnly : { and: [scope, questionsOnly] }
    },
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', required: true, index: true },
    { name: 'bomFile', label: L('BOM', 'BOM'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'author', label: L('作者', 'Author'), type: 'relationship', relationTo: 'users', required: true },
    {
      name: 'kind',
      label: L('类型', 'Kind'),
      type: 'select',
      required: true,
      defaultValue: 'internal',
      index: true,
      options: [
        { label: L('内部备注', 'Internal note'), value: 'internal' },
        { label: L('对客户的提问', 'Question to the customer'), value: 'question' },
      ],
    },
    { name: 'body', label: L('内容', 'Body'), type: 'textarea', required: true, maxLength: 2000 },
    // 回复某一条评论；被提及的人（通知他们）；提问被标已解决的时间与人
    { name: 'replyTo', label: L('回复', 'Reply to'), type: 'relationship', relationTo: 'bom-row-comments', index: true },
    { name: 'mentions', label: L('提及', 'Mentions'), type: 'relationship', relationTo: 'users', hasMany: true },
    { name: 'resolvedBy', label: L('标已解决的人', 'Resolved by'), type: 'relationship', relationTo: 'users' },
    { name: 'resolvedAt', label: L('解决时间', 'Resolved at'), type: 'date' },
  ],
  hooks: {
    afterChange: [auditAfterChange('review', 'bom-row-comments')],
  },
}
