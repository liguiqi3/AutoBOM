import type { CollectionConfig } from 'payload'

import { scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 物料使用现状（清单第 196 节，需求 R3：物料复用率）：一行人工结论确认了一只料，这份 BOM 就算「用了这只料」，
// 这里记 (物料, BOM 行) 一条现状。数据由物料模块的同步服务（services/usage.ts）按 bom-row-reviews 的当前结论定时推导：
// 撤销（重新打开）之后这一行不再算用过；行上换绑了料就删旧建新。写入经服务（overrideAccess），REST 与后台表单只读，
// 所以 create / update / delete 一律关闭——现状是推导出来的，不允许手工改
export const MaterialUsages: CollectionConfig = {
  slug: 'material-usages',
  labels: N('物料使用', 'Material usage', 'Material usages'),
  defaultSort: '-lastUsedAt',
  admin: {
    useAsTitle: 'material',
    group: L('主数据', 'Master data'),
    defaultColumns: ['material', 'bomFile', 'bomRow', 'customer', 'projectName', 'lastUsedAt'],
  },
  access: {
    read: scoped('materials.read', { customer: 'customer' }),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  // (物料, BOM 行) 唯一：一行的当前结论只确认一只料，同一对不会有两行现状。
  // 同步服务写库时用 ON CONFLICT DO NOTHING 兜底，唯一索引是最后一道防线。
  // 指向 BOM 与 BOM 行的外键在迁移里写成 ON DELETE CASCADE（按配置推送的默认是「删除即置空」，而这两列不可空，
  // 绕过钩子直接删行时会以非空约束报错）；经集合删除时钩子先清现状并记日志，见迁移 20261220_010000 的注释
  indexes: [{ fields: ['material', 'bomRow'], unique: true }],
  fields: [
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', required: true, index: true },
    { name: 'bomFile', label: L('BOM', 'BOM'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    // 项目：关系照 bom-files.project 取，projectName 照同名的文本冗余字段取（没有归属正式项目时也有名字可用）
    { name: 'project', label: L('项目', 'Project'), type: 'relationship', relationTo: 'projects', index: true },
    { name: 'projectName', label: L('项目名称', 'Project name'), type: 'text', index: true },
    { name: 'quantity', label: L('数量', 'Quantity'), type: 'number' },
    { name: 'refdesCount', label: L('位号数', 'Refdes count'), type: 'number' },
    { name: 'firstUsedAt', label: L('首次使用', 'First used at'), type: 'date', index: true },
    { name: 'lastUsedAt', label: L('最近使用', 'Last used at'), type: 'date', index: true },
    {
      name: 'source',
      label: L('来源', 'Source'),
      type: 'select',
      required: true,
      defaultValue: 'sync',
      index: true,
      options: [
        { label: L('同步推导', 'Sync'), value: 'sync' },
        { label: L('全量回填', 'Backfill'), value: 'backfill' },
        { label: L('演示数据', 'Mock'), value: 'mock' },
      ],
    },
  ],
  // 说明：现状数据每分钟由 Worker 推导、量随行数增长，不挂审计钩子（afterChange）——
  // 每一次变化的事件都在 material-usage-events 里有迹可查，审计日志留给人工操作
}
