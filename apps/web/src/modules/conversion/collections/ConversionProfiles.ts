import type { CollectionConfig } from 'payload'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 转化方案（v0.20.0，BOM 转化自定义第四段）：把「导入配置 + 匹配方案 + 导出模板」组合成一套命名方案，上传转化时一键套用。
// 三者都是可选关联（留空 = 用该环节的客户默认 / 全局默认 / 系统默认）。按客户或全局定义；同一客户可设一套默认。
// 建议经工作台 /conversion-profiles 或服务写入（带归属校验与审计）；后台表单保留给直接维护的场合
export const ConversionProfiles: CollectionConfig = {
  slug: 'conversion-profiles',
  labels: N('转化方案', 'Conversion profile', 'Conversion Profiles'),
  defaultSort: '-updatedAt',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'customer', 'isDefault', 'updatedAt'],
    listSearchableFields: ['name', 'description'],
    group: L('规则', 'Rules'),
  },
  access: {
    // 新建与修改要有「规则：编辑」权限点（与导出模板 / 匹配方案一致）
    create: allow('rules.write', 'data.maintain'),
    // 普通用户能看到自己客户的转化方案：上传时要一键套用
    read: scoped('customers.read', { customer: 'customer' }),
    update: allow('rules.write', 'data.maintain'),
    delete: allow('rules.write', 'data.maintain'),
  },
  fields: [
    { name: 'name', label: L('方案名称', 'Profile name'), type: 'text', required: true, index: true },
    {
      name: 'customer',
      label: L('适用客户（留空为全局方案）', 'Customer (empty for global)'),
      type: 'relationship',
      relationTo: 'customers',
      required: true,
      index: true,
    },
    { name: 'description', label: L('用途说明', 'Description'), type: 'textarea' },
    // 三个环节：留空 = 该环节按默认解析（客户偏好 → 客户默认 → 全局默认 → 系统默认，顺序见各环节的解析函数）
    { name: 'importProfile', label: L('导入配置', 'Import profile'), type: 'relationship', relationTo: 'bom-import-profiles', index: true },
    { name: 'matchingProfile', label: L('匹配方案', 'Matching profile'), type: 'relationship', relationTo: 'matching-profiles', index: true },
    { name: 'exportTemplate', label: L('导出模板', 'Export template'), type: 'relationship', relationTo: 'bom-export-templates', index: true },
    { name: 'isDefault', label: L('默认方案', 'Default profile'), type: 'checkbox', defaultValue: false, index: true },
  ],
}
