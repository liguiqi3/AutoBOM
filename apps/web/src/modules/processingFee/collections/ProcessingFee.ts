// 加工费规则库的两个集合（清单第 197 节）：版本化的规则（draft / active / archived，发布之后不改）与
// 工作簿「加工费用代码」的人工映射。两份集合都只由本模块的服务写入（带权限点与审计），后台与 REST 不能直接新建或修改；
// 读按权限点：看规则库与映射要 fees.read，建草稿 / 发布 / 映射要 fees.manage（服务的写入路径再核对一次）
import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 后台分组：与「成本与报价」同区（加工费是报价成本的组成部分）
export const PROCESSING_FEE_GROUP = L('加工费', 'Processing fees')

const STATUS_LABELS: Record<string, { zh: string; en: string }> = {
  draft: { zh: '草稿', en: 'Draft' },
  active: { zh: '现行', en: 'Active' },
  archived: { zh: '已归档', en: 'Archived' },
}

const SOURCE_LABELS: Record<string, { zh: string; en: string }> = {
  generated: { zh: '生成', en: 'Generated' },
  referenced: { zh: '引用', en: 'Referenced' },
  manual: { zh: '人工', en: 'Manual' },
  import: { zh: '导入', en: 'Import' },
}

const statusOptions = (labels: Record<string, { zh: string; en: string }>, values: readonly string[]) =>
  values.map((value) => ({ label: L(labels[value]?.zh ?? value, labels[value]?.en ?? value), value }))

// 加工费规则库（规则库的版本）：整份存（基线 + DFM 检查项 + 出处 + 上调），json 字段的结构与核心包的
// ProcessingFeeList 一致（packages/core/src/processingFee/types.ts）；发布之后不可改，改动走「复制成草稿 → 整份替换 → 再发布」。
// createdFrom 记着从哪一份复制的，版本之间能回溯
export const ProcessingFeeLists: CollectionConfig = {
  slug: 'processing-fee-lists',
  labels: N('加工费规则库', 'Processing fee list'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'version',
    group: PROCESSING_FEE_GROUP,
    listSearchableFields: ['version', 'note'],
    defaultColumns: ['version', 'status', 'source', 'note', 'publishedAt', 'createdAt'],
  },
  access: {
    create: () => false,
    read: allow('fees.read'),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'version', label: L('版本号', 'Version'), type: 'text', required: true, unique: true, index: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'draft',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' }, description: L('同一时间只有一个现行版本，由服务在发布时切换', 'Only one version is active at a time; publishing switches it in the service') },
      options: statusOptions(STATUS_LABELS, ['draft', 'active', 'archived']),
    },
    {
      name: 'note',
      label: L('版本说明', 'Note'),
      type: 'textarea',
      admin: { description: L('这版是什么、金额与检查项的口径从哪来', 'What this version is and where its numbers and checks come from') },
    },
    {
      name: 'source',
      label: L('来源', 'Source'),
      type: 'select',
      required: true,
      defaultValue: 'manual',
      index: true,
      options: statusOptions(SOURCE_LABELS, ['generated', 'referenced', 'manual', 'import']),
    },
    { name: 'sources', label: L('出处', 'Sources'), type: 'json', admin: { description: L('检查项口径的公开出处（url、标题、日期、用在哪）', 'Public references for the checks (url, title, date, what they support)') } },
    {
      name: 'baseFees',
      label: L('基线', 'Base fees'),
      type: 'json',
      admin: {
        description: L(
          '单件加工费的基线：每条是 { id, processCategory, packageFamily?, feeCNY }，工序 × 封装族，packageFamily 不填是这一工序的默认档；不含上调',
          'Per-piece base fees: each entry is { id, processCategory, packageFamily?, feeCNY } (process × package family; empty family is the default); uplift not included',
        ),
      },
    },
    {
      name: 'dfmChecks',
      label: L('可制造性检查项', 'DFM checks'),
      type: 'json',
      admin: {
        description: L(
          '可制造性评审的检查项：每条是 { id, risk, title, message, adjustmentPerPieceCNY? }，id 对应评审条件；不调金额的检查项不带调整额',
          'DFM checks: each entry is { id, risk, title, message, adjustmentPerPieceCNY? }; the id maps to the check condition; checks without an amount adjust nothing',
        ),
      },
    },
    {
      name: 'uplift',
      label: L('统一上调', 'Uniform uplift'),
      type: 'json',
      admin: { description: L('单件加工费在基线之上的统一上调：{ perPieceCNY, reason }；取费时基线 + 上调', 'Uniform uplift on top of the base fees: { perPieceCNY, reason }; fees are quoted as base + uplift') },
    },
    { name: 'publishedAt', label: L('发布时间', 'Published at'), type: 'date' },
    { name: 'publishedBy', label: L('发布人', 'Published by'), type: 'relationship', relationTo: 'users' },
    {
      name: 'createdFrom',
      label: L('复制自', 'Created from'),
      type: 'relationship',
      relationTo: 'processing-fee-lists',
      index: true,
      admin: { description: L('这份草稿是从哪个版本复制出来的（版本可回溯）', 'Which version this draft was copied from (versions are traceable)') },
    },
  ],
  // 这里不挂通用的变更审计：草稿、上调与发布由服务各记一条带语义的审计（services/library.ts）
}

// 加工费代码的映射：物料库工作簿第二页「加工费用代码」的写法归一成键之后，人把它指到基线规则上。
// ruleId 空串是「人工确认对不上任何规则」（不再自动解析）；只登记过、还没有人映射的行 ruleId 也是空、mappedBy 为空——
// 取费时这两种不一样（见 services/feeModel.ts 的 mapsOf）。写入只走服务（registerKnownFeeCodes / setFeeCodeMap）
export const ProcessingFeeCodeMaps: CollectionConfig = {
  slug: 'processing-fee-code-maps',
  labels: N('加工费代码映射', 'Processing fee code map'),
  defaultSort: 'feeCodeKey',
  admin: {
    useAsTitle: 'feeCodeKey',
    group: PROCESSING_FEE_GROUP,
    listSearchableFields: ['feeCodeKey', 'note'],
    defaultColumns: ['feeCodeKey', 'ruleId', 'note', 'mappedBy', 'mappedAt'],
  },
  access: {
    create: () => false,
    read: allow('fees.read'),
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'feeCodeKey',
      label: L('加工费代码（归一键）', 'Fee code (normalized)'),
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: { description: L('工作簿原文去空白、统一大写、分隔符统一成「-」之后的键', 'The workbook value normalized: trimmed, upper-cased, separators unified to "-"') },
    },
    {
      name: 'ruleId',
      label: L('映射到的规则 id', 'Mapped rule id'),
      type: 'text',
      defaultValue: '',
      index: true,
      admin: { description: L('现行版本基线里的规则 id；空串是人工确认对不上任何规则', 'A rule id in the active version’s base fees; empty means confirmed unmatched') },
    },
    { name: 'note', label: L('备注', 'Note'), type: 'text' },
    { name: 'mappedBy', label: L('映射人', 'Mapped by'), type: 'relationship', relationTo: 'users', index: true },
    { name: 'mappedAt', label: L('映射时间', 'Mapped at'), type: 'date' },
  ],
}
