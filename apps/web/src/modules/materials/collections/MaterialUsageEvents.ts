import type { CollectionConfig } from 'payload'

import { scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 物料使用日志（清单第 196 节，需求 R3）：每一次「这份 BOM 用了这只料」或「不再算用了」的追加记录。
// 只追加不改写（照 compare-decisions 的先例）：同步推导出的加（add）与删（remove）、演示数据（mock）都记在这里，
// 复用率的「在这份 BOM 首次导入之前、已经在别的项目里用过」按它的历史判断。occurredAt 记的是复核结论写出（或撤销）的时刻，
// 不是同步跑到的时刻——日志按业务时间排列。写入经物料模块的服务（overrideAccess），REST 与后台表单只读
export const MaterialUsageEvents: CollectionConfig = {
  slug: 'material-usage-events',
  labels: N('物料使用日志', 'Material usage event', 'Material usage events'),
  defaultSort: '-occurredAt',
  admin: {
    useAsTitle: 'material',
    group: L('主数据', 'Master data'),
    defaultColumns: ['material', 'bomFile', 'kind', 'source', 'projectName', 'occurredAt'],
  },
  access: {
    read: scoped('materials.read', { customer: 'customer' }),
    // 只追加的集合：后台与 REST 一律不建不改不删（照 compare-decisions 的写法），写入只经服务
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    // 写入走 services/usage.ts 里的 SQL（后台与 REST 不建记录），配置上的 required 不参与校验，只决定「按配置推送」时列是否可空。
    // 列要可空：物料硬删时按外键置空、日志保留（迁移 20261220_010000 的口径），所以这里不写 required——写了会把列推成不可空，与迁移不一致
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', index: true },
    // BOM 与行在硬删（理论上被复核守卫挡住，见 services/usage.ts 的清理钩子）之后按外键置空：日志仍在，只剩文本可查
    { name: 'bomFile', label: L('BOM', 'BOM'), type: 'relationship', relationTo: 'bom-files', index: true },
    { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    { name: 'project', label: L('项目', 'Project'), type: 'relationship', relationTo: 'projects', index: true },
    // 项目名称照 bom-files.projectName 的文本取：演示数据（mock）在这里写虚构的项目名
    { name: 'projectName', label: L('项目名称', 'Project name'), type: 'text', index: true },
    { name: 'quantity', label: L('数量', 'Quantity'), type: 'number' },
    { name: 'refdesCount', label: L('位号数', 'Refdes count'), type: 'number' },
    {
      name: 'kind',
      label: L('变动', 'Kind'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('记一次使用', 'Add'), value: 'add' },
        { label: L('撤销使用', 'Remove'), value: 'remove' },
      ],
    },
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
    { name: 'occurredAt', label: L('发生时间', 'Occurred at'), type: 'date', required: true, index: true },
    // 同一轮同步写出的记录共用一个批次号；行删除的清理写 cleanup:row-delete
    { name: 'syncBatch', label: L('同步批次', 'Sync batch'), type: 'text', index: true },
  ],
  // 「在这份 BOM 首次导入之前、别的项目里是否用过」按 (物料, 变动, 发生时间) 探测：建组合索引
  indexes: [{ fields: ['material', 'kind', 'occurredAt'] }],
}
