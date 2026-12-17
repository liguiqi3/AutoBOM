import type { Access, CollectionConfig, Where } from 'payload'

import { can, scopeConstraint } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 读取导出模板：需要 bom.read；全局模板（没有绑定客户）所有有 bom.read 的账号都看得到，
// 客户专属模板按角色数据范围收窄（普通用户只能看到全局模板 + 自己授权客户名下的模板）
const readExportTemplate: Access = ({ req: { user } }) => {
  if (!can(user, 'bom.read')) return false
  const scope = scopeConstraint(user, { customer: 'customer' })
  if (scope === true) return true
  const globalOnly: Where = { customer: { exists: false } }
  if (scope === false) return globalOnly
  return { or: [globalOnly, scope] }
}

// BOM 导出模板集合（v0.17.0，对接蓝图 N7-03）：按客户或全局定义多工作表、列映射、字段回退、行过滤与文件名规则。
// 写入对 Payload REST 与后台表单关闭，一律走 modules/bom/services/exportTemplates.ts（带 Zod 校验、同范围唯一默认维护与审计）；
// 在后台可以只读查看，可视化设计与预览在工作台 /export-templates 完成。
export const BomExportTemplates: CollectionConfig = {
  slug: 'bom-export-templates',
  labels: N('导出模板', 'Export template', 'Export Templates'),
  defaultSort: '-updatedAt',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'code', 'customer', 'isDefault', 'status', 'updatedAt'],
    listSearchableFields: ['name', 'code', 'description'],
    group: L('规则', 'Rules'),
  },
  access: {
    read: readExportTemplate,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'name', label: L('模板名称', 'Template name'), type: 'text', required: true, index: true },
    { name: 'code', label: L('模板编码', 'Template code'), type: 'text', unique: true, index: true },
    {
      name: 'customer',
      label: L('适用客户（留空为全局模板）', 'Customer (empty for global)'),
      type: 'relationship',
      relationTo: 'customers',
      index: true,
    },
    { name: 'description', label: L('用途说明', 'Description'), type: 'textarea' },
    { name: 'isDefault', label: L('默认模板', 'Default template'), type: 'checkbox', defaultValue: false, index: true },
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
    {
      name: 'fileNamePattern',
      label: L('文件名模板', 'Filename pattern'),
      type: 'text',
      defaultValue: '{bomName}_{template}_{date}',
    },
    {
      name: 'includeLegacySheet',
      label: L('附带标准 30 列工作表', 'Include legacy 30-column sheet'),
      type: 'checkbox',
      defaultValue: false,
    },
    {
      name: 'includeReviewSheet',
      label: L('附带人工确认结果页', 'Include manual review sheet'),
      type: 'checkbox',
      defaultValue: true,
    },
    { name: 'sheets', label: L('工作表配置', 'Sheet configuration'), type: 'json', required: true, defaultValue: [] },
    { name: 'createdBy', label: L('创建人', 'Created by'), type: 'relationship', relationTo: 'users', index: true },
    { name: 'updatedBy', label: L('更新人', 'Updated by'), type: 'relationship', relationTo: 'users', index: true },
  ],
}
