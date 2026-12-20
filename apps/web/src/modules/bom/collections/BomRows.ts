import type { CollectionConfig } from 'payload'

import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'

import { allow, scoped } from '@/lib/access/policy'

import { cleanupUsagesOfBomRow } from '@/modules/materials'

import { L, N } from '@/lib/payload/labels'

import { guardRowSubBom } from '../services/subBom'

export const BomRows: CollectionConfig = {
  slug: 'bom-rows',
  labels: N('BOM 行', 'BOM row', 'BOM Rows'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['refdes', 'customerPartNumber', 'manufacturerPN'],
    useAsTitle: 'rowNo',
    group: L('转化', 'Conversion'),
    defaultColumns: ['bomFile', 'rowNo', 'customerPartNumber', 'manufacturerPN', 'currentStatus'],
  },
  access: {
    create: allow('data.maintain'),
    read: scoped('bom.read', { customer: 'customer' }),
    update: allow('data.maintain'),
    delete: allow('data.maintain'),
  },
  fields: [
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'rowNo', label: L('行号', 'Row'), type: 'number', required: true },
    { name: 'rawData', label: L('原始行数据', 'Raw row data'), type: 'json', required: true },
    { name: 'customerPartNumber', label: L('客户编码', 'Customer PN'), type: 'text', index: true },
    { name: 'manufacturerPN', label: L('制造商 PN', 'Manufacturer PN'), type: 'text', index: true },
    { name: 'description', label: L('描述', 'Description'), type: 'textarea' },
    { name: 'refdes', label: L('位号', 'Refdes'), type: 'text', index: true },
    { name: 'qty', label: L('数量', 'Qty'), type: 'number' },
    { name: 'packageRaw', label: L('原始封装', 'Raw package'), type: 'text' },
    { name: 'layer', label: L('PCB 层', 'PCB layer'), type: 'text' },
    { name: 'normalizedData', label: L('标准化数据', 'Normalized data'), type: 'json' },
    { name: 'parseErrors', label: L('解析错误', 'Parse errors'), type: 'json' },
    {
      name: 'currentStatus',
      label: L('行状态', 'Row status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'unprocessed',
      options: [
        { label: L('未处理', 'Unprocessed'), value: 'unprocessed' },
        { label: L('已解析', 'Parsed'), value: 'parsed' },
        { label: L('已匹配', 'Matched'), value: 'matched' },
        { label: L('待确认', 'Needs review'), value: 'needs_review' },
        { label: L('已确认', 'Confirmed'), value: 'confirmed' },
        { label: L('已驳回', 'Rejected'), value: 'rejected' },
        { label: L('已忽略', 'Ignored'), value: 'ignored' },
      ],
      index: true,
    },
    // 这一行是一份子 BOM（多级 BOM，清单第 164 节）：报价时按这份 BOM 的行把成本滚上来。
    // 保存时核对（services/subBom.ts 的 guardRowSubBom）：子 BOM 存在、与这一行是同一个客户、不成环、层数有上限，冻结 / 已交付 / 已归档的 BOM 不改
    {
      name: 'subBom',
      label: L('子 BOM', 'Sub-BOM'),
      type: 'relationship',
      relationTo: 'bom-files',
      index: true,
      admin: {
        description: L(
          '这一行代表一份子装配：报价时按这份 BOM 的行把成本滚上来。只能是同一个客户的 BOM，不能成环',
          'This row stands for a sub-assembly: quotations roll its cost up from the rows of this BOM. It must belong to the same customer and must not form a cycle',
        ),
      },
    },
  ],
  hooks: {
    beforeChange: [guardRowSubBom],
    beforeDelete: [
      requireNoDependents([
        { collection: 'matching-candidates', field: 'bomRow', label: DEPENDENT_LABELS.matchingCandidates },
        { collection: 'bom-row-reviews', field: 'bomRow', label: DEPENDENT_LABELS.manualReviews },
        // 行下有评论（阶段 3-4）：评论是对这一行的讨论，行删了就没了出处
        { collection: 'bom-row-comments', field: 'bomRow', label: DEPENDENT_LABELS.rowComments },
      ]),
      // 物料使用现状跟着这一行清掉（清单第 196 节）：正常路径下复核守卫已经挡住了带着确认记录删行，
      // 这是兜底——真删到了这一行，别让复用统计还数着一个不存在的行（物料模块 services/usage.ts 的清理钩子）
      cleanupUsagesOfBomRow(),
    ],
  },
}
