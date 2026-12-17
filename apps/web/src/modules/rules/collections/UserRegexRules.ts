import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { accessibleCustomerIds, allow, can, seesEverything, type Actor } from '@/lib/access/policy'
import { PERSONAL_RULE_LIMIT } from '@/modules/rules/services/regex/limits'
import { assertUsablePattern } from '@/modules/rules/services/regex/validate'

const denied = (message: string, status: number) => Object.assign(new Error(message), { status })

const asId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  return String(typeof value === 'object' ? (value as { id: unknown }).id : value)
}

// 个人规则的读写范围：有「维护规则」（或读取时的「查看规则」）权限的可以读写任何人的；
// 只有「个人规则」权限的只限自己的
const ownRulesOnly = ({ req }: { req: { user?: Actor } }, writing: boolean) => {
  if (!req.user) return false
  if (can(req.user, writing ? 'rules.write' : 'rules.read')) return true
  return can(req.user, 'rules.personal') ? { owner: { equals: req.user.id } } : false
}

// 个人正则规则：某个用户自己维护的参数算子，可指定适用客户。
// 该用户为适用客户上传 BOM 时，规则在解析阶段生效（补充共享算子库未覆盖的参数提取）。
// 与共享算子库（regex-patterns，按规则版本管理、发布后锁定）分开存放：个人规则随时可改，不进入版本与发布流程
import { L, N } from '@/lib/payload/labels'

export const UserRegexRules: CollectionConfig = {
  slug: 'user-regex-rules',
  labels: N('个人正则规则', 'Personal regex rule', 'Personal Regex Rules'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['owner', 'name', 'enabled', 'priority', 'updatedAt'],
    listSearchableFields: ['name', 'pattern'],
    useAsTitle: 'name',
    group: L('规则', 'Rules'),
  },
  access: {
    admin: ({ req }) => Boolean(req.user),
    // 新建要有「个人规则」权限（只读的角色没有）
    create: allow('rules.personal'),
    // 读：有「查看规则」权限的可读全部；只有「个人规则」权限的只读自己的规则
    read: (args) => ownRulesOnly(args, false),
    // 写：有「维护规则」权限的可以替任何用户维护；只有「个人规则」权限的只能改删自己的规则
    update: (args) => ownRulesOnly(args, true),
    delete: (args) => ownRulesOnly(args, true),
  },
  fields: [
    { name: 'owner', type: 'relationship', relationTo: 'users', required: true, index: true, label: L('归属用户', 'Owner') },
    { name: 'name', type: 'text', required: true, index: true, label: L('规则名称', 'Rule name') },
    { name: 'pattern', type: 'text', required: true, label: L('正则表达式', 'Regex pattern') },
    { name: 'flags', type: 'text', defaultValue: 'i', label: L('Flags', 'Flags') },
    { name: 'priority', type: 'number', defaultValue: 100, index: true, label: L('优先级', 'Priority') },
    { name: 'enabled', type: 'checkbox', defaultValue: true, index: true, label: L('启用', 'Enabled') },
    {
      name: 'applicableCustomers',
      type: 'relationship',
      relationTo: 'customers',
      hasMany: true,
      label: L('适用客户', 'Applicable customers'),
      admin: { description: L('不选表示适用于该用户的全部客户', 'Leave empty to apply to every customer of this user') },
    },
  ],
  hooks: {
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        if (!req.user) throw denied('请先登录。', 401)

        const previousOwner = operation === 'update' ? asId(originalDoc?.owner) : ''
        const ownerId = data.owner !== undefined && data.owner !== null ? asId(data.owner) : previousOwner || String(req.user.id)
        if (ownerId !== String(req.user.id) && !can(req.user, 'rules.write')) throw denied('只能维护自己的规则。', 403)
        data.owner = ownerId

        // 只在新建或改动了正则本体时做编译与回溯实测；仅切换启用状态、调优先级不受影响
        const patternChanged = operation === 'create' || data.pattern !== undefined || data.flags !== undefined
        if (patternChanged) {
          await assertUsablePattern({
            name: data.name ?? originalDoc?.name,
            pattern: data.pattern ?? originalDoc?.pattern,
            flags: data.flags ?? originalDoc?.flags,
          })
        }

        // 数据范围受限的账号只能把规则限定在自己客户范围内的客户
        if (Array.isArray(data.applicableCustomers) && !seesEverything(req.user)) {
          const allowed = new Set(accessibleCustomerIds(req.user).map(String))
          const outside = data.applicableCustomers.filter((item) => !allowed.has(asId(item)))
          if (outside.length > 0) throw denied('只能选择自己客户范围内的客户。', 403)
        }

        if (operation === 'create') {
          const count = await req.payload.count({
            collection: 'user-regex-rules',
            where: { owner: { equals: ownerId } },
            overrideAccess: true,
          })
          if (count.totalDocs >= PERSONAL_RULE_LIMIT) throw denied(`每个用户最多维护 ${PERSONAL_RULE_LIMIT} 条规则。`, 422)
        }

        return data
      },
    ],
    afterChange: [auditAfterChange('rules', 'user-regex-rules')],
    afterDelete: [auditAfterDelete('rules', 'user-regex-rules')],
  },
}
