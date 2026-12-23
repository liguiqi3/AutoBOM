import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'

import { L, N } from '@/lib/payload/labels'

import { assertLibraryWritable, defaultLibrary, keepLibrary, libraryRead, libraryWrite } from '../services/libraryAccess'

// 删物料时连带删掉收藏（资料这一轮）：收藏是个人偏好、不是要保留的历史记录；
// 与删账号清个人规则同一做法（users 的删除钩子删 user-regex-rules），发生在行删除之前，外键（set null）不会真的触发
const deleteFavoritesOfMaterial: CollectionBeforeDeleteHook = async ({ id, req }) => {
  await req.payload.delete({
    collection: 'material-favorites',
    where: { material: { equals: id } },
    overrideAccess: true,
  })
}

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
  // (物料库, 物料编码) 唯一：编码只在库里唯一，不同账号的私有库各编各的号（清单第 205 节）
  indexes: [{ fields: ['library', 'materialCode'], unique: true }],
  // 访问控制按物料库收窄（services/libraryAccess.ts）：系统库所有人可读，私有库只有建立人与数据范围是「全部」的角色
  access: {
    create: libraryWrite,
    read: libraryRead,
    update: libraryWrite,
    delete: libraryWrite,
  },
  fields: [
    // 物料库：这只料属于哪一份物料主数据。新建时没给就是系统库（defaultLibrary 在校验之前补上），定了之后不换库（keepLibrary）。
    // 配置里不设必填：必填的话每处新建物料的代码都得自己带库，而它们要的都是系统库。库里的这一列是非空的
    { name: 'library', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', index: true },
    // 对外的物料编码是 AB 编号（AB + 至少 11 位数字，规则见 @autobom/core 的 abMaterialCodeOf）：
    // 导入时由工作簿原编号换出（原编号留在 legacyCode），存量数据由迁移修正。
    // 这里保存时不强制：后台手工新建或修改填什么存什么（测试夹具也靠自编的编码建料与清理），记在已知限制里。
    // 唯一性是按库的（上面的组合索引），不是全库：自建库里的物料保留账号自己的编号，不换成 AB 编号
    { name: 'materialCode', label: L('物料编码', 'Material code'), type: 'text', required: true, index: true },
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
    // 加工费与成本（第 197 节 A 路）：内部数据，由物料导入（splitMaterialCosts）与成本回填写入，后台表单放在「成本与加工」一页。
    // 读取权限照物料集合的读取（不另设权限点）；工作台接口默认不带出 purchaseCost 与 libraryTotalCost（B 路做「内部列默认隐藏」时统一接）。
    // processCategory 是导入时按安装方式归一的类别（口径在 @autobom/core 的 normalizeProcessCategory）；costBasis 是总成本拆分的
    // 四种口径（核心包 splitTotalCost）：已拆开 / 对不上规则（采购成本先按总成本记）/ 总成本是占位 / 没有总成本
    {
      type: 'tabs',
      tabs: [
        {
          label: L('成本与加工', 'Cost & processing'),
          fields: [
            {
              name: 'processCategory',
              label: L('工序类别', 'Process category'),
              type: 'select',
              options: [
                { label: L('贴片', 'SMT (surface mount)'), value: 'smt' },
                { label: L('机插', 'Machine insertion'), value: 'mi' },
                { label: L('径向插件', 'Radial insertion'), value: 'ri' },
                { label: L('轴向插件', 'Axial insertion'), value: 'ai' },
                { label: L('铆钉', 'Rivet'), value: 'rivet' },
                { label: L('其它', 'Other'), value: 'other' },
                { label: L('认不出', 'Unknown'), value: 'unknown' },
              ],
            },
            {
              // packageFamilyOf(封装) 的族名：尺寸码（0402 这类）或字母族（SOT、QFN 这类），认不出是空串
              name: 'packageFamily',
              label: L('封装族', 'Package family'),
              type: 'text',
            },
            {
              // 工作簿「加工费用代码(第二页)」一列：原文照录，键是 normalizeFeeCode 的归一键（B 路按键对规则库的代码映射）
              name: 'processingFeeCode',
              label: L('加工费用代码', 'Processing fee code'),
              type: 'group',
              fields: [
                { name: 'raw', label: L('原文', 'Raw'), type: 'text' },
                { name: 'key', label: L('归一键', 'Normalized key'), type: 'text' },
              ],
            },
            { name: 'libraryTotalCost', label: L('总成本原值', 'Library total cost'), type: 'number' },
            { name: 'purchaseCost', label: L('采购成本', 'Purchase cost'), type: 'number' },
            {
              name: 'costBasis',
              label: L('成本口径', 'Cost basis'),
              type: 'select',
              options: [
                { label: L('已拆分', 'Cost split'), value: 'split' },
                { label: L('无规则', 'No rule'), value: 'no-rule' },
                { label: L('占位总成本', 'Placeholder total'), value: 'placeholder' },
                { label: L('无总成本', 'No total cost'), value: 'none' },
              ],
            },
            // 拆分依据的留痕（评审 P2-3）：用的是哪一版规则清单（成本口径为已拆分 / 无规则的行有值）；
            // 拆分成功的行另记按哪条基线（规则 ID）与基线加工费（元/件）拆的，事后能复算采购成本
            { name: 'costRuleVersion', label: L('规则清单版本', 'Rule list version'), type: 'text' },
            { name: 'costSplitRuleId', label: L('拆分基线规则', 'Split baseline rule'), type: 'text' },
            { name: 'costSplitFee', label: L('基线加工费', 'Baseline fee'), type: 'number' },
          ],
        },
      ],
    },
  ],
  hooks: {
    beforeValidate: [defaultLibrary],
    beforeChange: [assertLibraryWritable, keepLibrary],
    beforeDelete: [
      deleteFavoritesOfMaterial,
      requireNoDependents([
        { collection: 'material-aliases', field: 'material', label: DEPENDENT_LABELS.materialAliases },
        { collection: 'material-parameters', field: 'material', label: DEPENDENT_LABELS.materialParameters },
        // 物料使用现状（清单第 196 节）：有 BOM 在用这只料时不允许删——先复核清楚它的引用关系。
        // 使用日志不挡删除：物料删了日志保留、material 按外键置空（迁移 20261220_010000 的口径，日志是历史）
        { collection: 'material-usages', field: 'material', label: DEPENDENT_LABELS.materialUsages },
      ]),
    ],
    afterChange: [auditAfterChange('materials', 'materials')],
    afterDelete: [auditAfterDelete('materials', 'materials')],
  },
}
