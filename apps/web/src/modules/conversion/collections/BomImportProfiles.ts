import type { CollectionConfig } from 'payload'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 导入配置：一个客户可以有多套（不同来源的 BOM 格式不同），上传时选用或按默认套用。
// 旧的五个 JSON 列（sheetRules / headerMappings / rowStartRules / requiredFields / preprocessRules）保留并原样生效；
// v0.18.0 起新增 spec（结构化导入规格：sheet 选择、列映射与拼接回退、行过滤、推导字段）——在工作台的
// /import-profiles 可视化设计器里维护（带上传前的实时解析预览），不必手写 JSON。
// 建议经工作台设计器或服务写入；后台表单保留给需要直接改 JSON 的场合
export const BomImportProfiles: CollectionConfig = {
  slug: 'bom-import-profiles',
  labels: N('导入配置', 'Import profile', 'Import Profiles'),
  defaultSort: '-updatedAt',
  admin: {
    defaultColumns: ['customer', 'profileName', 'isDefault', 'updatedAt'],
    listSearchableFields: ['profileName'],
    useAsTitle: 'profileName',
    group: L('规则', 'Rules'),
  },
  access: {
    // 新建与修改要有「规则：编辑」权限点（与导出模板一致）；数据维护权限也能改
    create: allow('rules.write', 'data.maintain'),
    // 普通用户能看到自己客户的导入配置：一个客户有多套格式时，上传前需要自己选用哪一套
    read: scoped('customers.read', { customer: 'customer' }),
    update: allow('rules.write', 'data.maintain'),
    delete: allow('rules.write', 'data.maintain'),
  },
  fields: [
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'profileName', label: L('配置名称', 'Profile name'), type: 'text', required: true },
    { name: 'description', label: L('用途说明', 'Description'), type: 'textarea' },
    // v0.18.0：结构化导入规格（可视化设计器写入）。旧的五列保留，兼容已有配置与直接改 JSON 的用法
    {
      name: 'spec',
      label: L('导入规格（结构化）', 'Import spec (structured)'),
      type: 'json',
      defaultValue: {},
      admin: {
        description: L('由工作台「导入配置」设计器维护：工作表、列映射、行过滤与推导字段；留空时按下面几列的旧写法生效', 'Maintained by the Import profiles designer in the workbench: sheet, column mappings, row filters and derived fields. When empty, the legacy fields below apply'),
      },
    },
    { name: 'sheetRules', label: L('Sheet 规则', 'Sheet rule'), type: 'json', defaultValue: {} },
    { name: 'headerMappings', label: L('列头映射', 'Header mapping'), type: 'json', defaultValue: {} },
    { name: 'rowStartRules', label: L('起始行规则', 'Start row rule'), type: 'json', defaultValue: {} },
    { name: 'requiredFields', label: L('必填字段', 'Required fields'), type: 'json', defaultValue: [] },
    { name: 'preprocessRules', label: L('预处理规则', 'Preprocess rules'), type: 'json', defaultValue: {} },
    { name: 'isDefault', label: L('默认配置', 'Default profile'), type: 'checkbox', defaultValue: false, index: true },
  ],
}
