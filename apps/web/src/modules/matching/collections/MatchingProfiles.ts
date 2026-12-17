import type { Access, CollectionConfig } from 'payload'

import { can, scopeConstraint } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 读取匹配方案：需要 bom.read；全局方案（没有绑定客户）所有有 bom.read 的账号都看得到，
// 客户专属方案按角色数据范围收窄
const readMatchingProfile: Access = ({ req: { user } }) => {
  if (!can(user, 'bom.read')) return false
  const scope = scopeConstraint(user, { customer: 'customer' })
  if (scope === true) return true
  const globalOnly = { customer: { exists: false } }
  if (scope === false) return globalOnly
  return { or: [globalOnly, scope] }
}

// 匹配方案集合（v0.19.0，BOM 转化自定义第三段）：候选数量、各项分值与阈值、策略开关与顺序、物料过滤与优选制造商。
// 按客户或全局定义；写入对 Payload REST 与后台表单关闭，一律走 modules/matching/services/matchingProfiles.ts
// （Zod 校验、同范围唯一默认、审计）。可视化设计与试跑在工作台 /matching-profiles
export const MatchingProfiles: CollectionConfig = {
  slug: 'matching-profiles',
  labels: N('匹配方案', 'Matching profile', 'Matching Profiles'),
  defaultSort: '-updatedAt',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'code', 'customer', 'isDefault', 'status', 'updatedAt'],
    listSearchableFields: ['name', 'code', 'description'],
    group: L('规则', 'Rules'),
  },
  access: {
    read: readMatchingProfile,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'name', label: L('方案名称', 'Profile name'), type: 'text', required: true, index: true },
    { name: 'code', label: L('方案编码', 'Profile code'), type: 'text', unique: true, index: true },
    {
      name: 'customer',
      label: L('适用客户（留空为全局方案）', 'Customer (empty for global)'),
      type: 'relationship',
      relationTo: 'customers',
      index: true,
    },
    { name: 'description', label: L('用途说明', 'Description'), type: 'textarea' },
    { name: 'isDefault', label: L('默认方案', 'Default profile'), type: 'checkbox', defaultValue: false, index: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: [
        { label: L('启用', 'Active'), value: 'active' },
        { label: L('归档', 'Archived'), value: 'archived' },
      ],
      index: true,
    },
    // 策略本体（MatchingPolicy 的 JSON）：候选数量、分值、阈值、开关、物料过滤
    { name: 'policy', label: L('策略', 'Policy'), type: 'json', required: true, defaultValue: {} },
    { name: 'createdBy', label: L('创建人', 'Created by'), type: 'relationship', relationTo: 'users', index: true },
    { name: 'updatedBy', label: L('更新人', 'Updated by'), type: 'relationship', relationTo: 'users', index: true },
  ],
}
