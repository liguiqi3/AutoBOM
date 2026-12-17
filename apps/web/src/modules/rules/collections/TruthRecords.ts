import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'

import { parseTruthSignature } from '../services/truth/signature'
import { syncTruthSignature } from '../services/truth/signatureHook'

import { L, N } from '@/lib/payload/labels'

export const TruthRecords: CollectionConfig = {
  slug: 'truth-records',
  labels: N('真值表', 'Truth record', 'Truth Tables'),
  // 按签名排序：同一个客户的条目挨在一起（存量数据都是同一批导入的，按创建时间排没有意义）
  defaultSort: 'inputSignature',
  admin: {
    // 位号 RE 放第一列：Payload 把进入整页编辑的链接放在第一列上，这一列同时可以原地修改。
    // 客户放后面——按客户分组或用上方的切换条筛选时它多半是重复信息
    defaultColumns: ['inputSignature', 'category', 'package', 'expectedMaterial', 'notes', 'customer', 'updatedAt'],
    listSearchableFields: ['inputSignature', 'category', 'package'],
    useAsTitle: 'inputSignature',
    group: L('规则', 'Rules'),
    // 列表可以按客户分组：每个客户一张表（Payload 的实验特性，选过一次会按用户记住）
    groupBy: true,
    components: {
      // 列表上方：客户切换条（带各客户的真值条数）与页内直建客户
      beforeList: ['/components/admin/TruthCustomerBar#TruthCustomerBar'],
    },
  },
  access: {
    create: allow('rules.write'),
    read: allow('rules.read'),
    update: allow('rules.write'),
    delete: allow('rules.write'),
  },
  fields: [
    {
      name: 'customer',
      label: L('客户', 'Customer'),
      type: 'relationship',
      relationTo: 'customers',
      index: true,
      admin: {
        description: L('真值归属的客户；签名的第一段取自客户名称', 'The customer this truth entry belongs to; the first segment of the signature comes from the customer name'),
      },
    },
    {
      // 位号 RE 存在签名里（客户名|位号RE|类别|封装），表单里单独录：这是个不落库的字段，
      // 读的时候从签名里拆出来，保存时由集合钩子拼回签名（见 services/truth/signatureHook.ts）
      name: 'refdesPattern',
      label: L('位号 RE', 'RefDes pattern'),
      type: 'text',
      virtual: true,
      // 请求里没带这个字段时不校验（导入器只写签名）；带了就必须有内容，空值会作为这一字段的错误显示在表单里
      validate: (value: unknown) => {
        if (value === undefined) return true
        const text = typeof value === 'string' ? value.trim() : ''
        if (!text) return '位号 RE 不能为空'
        return text.length <= 200 || '位号 RE 过长（最多 200 个字符）'
      },
      hooks: {
        afterRead: [
          ({ siblingData }) => parseTruthSignature((siblingData as { inputSignature?: string } | undefined)?.inputSignature).refdesPattern,
        ],
      },
      admin: {
        // 虚拟字段默认在后台是只读的；这个字段就是给人填的
        readOnly: false,
        disableListColumn: true,
        disableListFilter: true,
        description: L('位号的正则表达式，例如 ^R\\d+；与客户、类别、封装一起生成输入签名', 'A regular expression for the reference designator, e.g. ^R\\d+. Together with the customer, category and package it forms the input signature'),
      },
    },
    {
      // 标签写「位号 RE」：列表的标题列用的是这个字段，而列头只能取字段的标签；表单里它显示成只读的
      // 「输入签名」（见 SignatureField 组件）。虚拟字段不能当标题列，所以标题挂在这里
      name: 'inputSignature',
      label: L('位号 RE', 'RefDes pattern'),
      type: 'text',
      required: true,
      index: true,
      admin: {
        readOnly: true,
        // 列表里显示位号 RE（可原地修改），点文字进入整页编辑
        components: {
          Cell: '/components/admin/TruthCells#RefdesCell',
          Field: '/components/admin/SignatureField#SignatureField',
        },
      },
    },
    {
      name: 'category',
      label: L('类别', 'Category'),
      type: 'text',
      index: true,
      admin: { components: { Cell: '/components/admin/TruthCells#CategoryCell' } },
    },
    {
      name: 'package',
      label: L('封装', 'Package'),
      type: 'text',
      index: true,
      admin: { components: { Cell: '/components/admin/TruthCells#PackageCell' } },
    },
    {
      name: 'expectedMaterial',
      label: L('期望物料', 'Expected material'),
      type: 'relationship',
      relationTo: 'materials',
      admin: {
        description: L('位号与类别命中这条真值时期望匹配到的物料', 'The material expected to match when a refdes and category hit this entry'),
        components: { Cell: '/components/admin/TruthCells#ExpectedMaterialCell' },
      },
    },
    {
      name: 'expectedParams',
      label: L('期望参数', 'Expected parameters'),
      type: 'json',
      admin: {
        readOnly: true,
        description: L('导入时的原始行，仅供核对', 'The raw row from the import, for reference only'),
        // 只有导入来的条目才有原始行可看
        condition: (_data, siblingData) => Boolean(siblingData?.sourceImportJob),
      },
    },
    {
      name: 'sourceImportJob',
      label: L('来源导入任务', 'Source import job'),
      type: 'relationship',
      relationTo: 'import-jobs',
      admin: {
        readOnly: true,
        condition: (_data, siblingData) => Boolean(siblingData?.sourceImportJob),
      },
    },
    { name: 'ruleVersion', label: L('规则版本', 'Rule version'), type: 'relationship', relationTo: 'rule-versions', admin: { hidden: true } },
    {
      name: 'notes',
      label: L('备注', 'Notes'),
      type: 'textarea',
      admin: { components: { Cell: '/components/admin/TruthCells#NotesCell' } },
    },
  ],
  hooks: {
    beforeValidate: [syncTruthSignature],
    afterChange: [auditAfterChange('rules', 'truth-records')],
    afterDelete: [auditAfterDelete('rules', 'truth-records')],
  },
}
