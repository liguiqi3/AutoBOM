import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const Materials: CollectionConfig = {
  slug: 'materials',
  labels: N('物料库', 'Material', 'Materials'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['materialCode', 'normalizedName', 'manufacturerPN', 'manufacturer'],
    useAsTitle: 'materialCode',
    group: L('主数据', 'Master data'),
    defaultColumns: ['materialCode', 'normalizedName', 'category', 'manufacturerPN', 'lifecycleStatus'],
  },
  access: {
    create: allow('materials.write'),
    read: allow('materials.read'),
    update: allow('materials.write'),
    delete: allow('materials.write'),
  },
  fields: [
    // 对外的物料编码是 AB 编号（AB + 至少 11 位数字，规则见 @autobom/core 的 abMaterialCodeOf）：
    // 导入时由工作簿原编号换出（原编号留在 legacyCode），存量数据由迁移修正。
    // 这里保存时不强制：后台手工新建或修改填什么存什么（测试夹具也靠自编的编码建料与清理），记在已知限制里
    { name: 'materialCode', label: L('物料编码', 'Material code'), type: 'text', required: true, unique: true, index: true },
    {
      // 工作簿里的原编号（换出 AB 编号之前的写法）：仍然认原编号的入口（真值表「期望物料」、人工绑定、
      // 价格数据导入）靠它找到物料。原编号属于特定企业的编号体系，只给数据维护看；不设唯一——
      // 它不是键，只用来按原编号查找与认领
      name: 'legacyCode',
      label: L('原物料编码', 'Legacy material code'),
      type: 'text',
      index: true,
      access: { read: allow('data.maintain') },
    },
    { name: 'normalizedName', label: L('标准名称', 'Standard name'), type: 'text', required: true, index: true },
    { name: 'category', label: L('分类', 'Category'), type: 'text', index: true },
    { name: 'categoryNode', label: L('所属类目', 'Category node'), type: 'relationship', relationTo: 'material-categories', index: true },
    { name: 'manufacturer', label: L('制造厂商', 'Manufacturer'), type: 'text', index: true },
    { name: 'manufacturerRef', label: L('制造商主数据', 'Manufacturer record'), type: 'relationship', relationTo: 'manufacturers', index: true },
    { name: 'manufacturerPN', label: L('制造商 PN', 'Manufacturer PN'), type: 'text', index: true },
    { name: 'defaultPackage', label: L('默认封装', 'Default package'), type: 'text', index: true },
    {
      name: 'lifecycleStatus',
      label: L('生命周期', 'Lifecycle'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'unknown',
      options: [
        { label: L('量产', 'Active'), value: 'active' },
        { label: L('试产', 'Trial'), value: 'trial' },
        { label: L('停产', 'EOL'), value: 'eol' },
        { label: L('未知', 'Unknown'), value: 'unknown' },
      ],
      index: true,
    },
    { name: 'sourceImportJob', label: L('来源导入任务', 'Source import job'), type: 'relationship', relationTo: 'import-jobs' },
    // 物料库行序（导入顺序）：旧系统同规格选料≈库序首选，作为候选决胜键（见 docs/fixture-comparison-report.md §7）
    { name: 'libraryOrder', label: L('库序', 'Library order'), type: 'number', index: true },
    { name: 'isActive', label: L('有效物料', 'Active material'), type: 'checkbox', defaultValue: true, index: true },
  ],
  hooks: {
    beforeDelete: [requireNoDependents([
      { collection: 'material-aliases', field: 'material', label: DEPENDENT_LABELS.materialAliases },
      { collection: 'material-parameters', field: 'material', label: DEPENDENT_LABELS.materialParameters },
      // 物料使用现状（清单第 196 节）：有 BOM 在用这只料时不允许删——先复核清楚它的引用关系。
      // 使用日志不挡删除：物料删了日志保留、material 按外键置空（迁移 20261220_010000 的口径，日志是历史）
      { collection: 'material-usages', field: 'material', label: DEPENDENT_LABELS.materialUsages },
    ])],
    afterChange: [auditAfterChange('materials', 'materials')],
    afterDelete: [auditAfterDelete('materials', 'materials')],
  },
}
