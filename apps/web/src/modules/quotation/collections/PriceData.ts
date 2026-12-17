// 成本与报价的集合配置（平台蓝图 4.11、阶段 9）。价格表、价格条目、汇率与客户的商务条款在后台里维护；
// 报价单只由本模块的服务写入（生成、重新计价、发布、状态流转都带权限点、数据范围与审计），后台与 REST 不能直接改
import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

import { dayField } from './dayField'
import { CURRENCIES, type Currency } from '../services/pricing'

export const QUOTATION_GROUP = L('成本与报价', 'Cost & quotations')

const currencyField = (options: { defaultValue?: Currency; required?: boolean } = {}) => ({
  name: 'currency',
  label: L('币种', 'Currency'),
  type: 'select' as const,
  required: options.required ?? true,
  defaultValue: options.defaultValue ?? 'CNY',
  index: true,
  options: CURRENCIES.map((currency) => ({ label: currency, value: currency })),
})

// 价格表：供应商价（采购成本）或客户价（协议卖价）。一张表一种币种、一段生效期；条目在 price-items 里
export const PriceLists: CollectionConfig = {
  slug: 'price-lists',
  labels: N('价格表', 'Price list'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'name',
    group: QUOTATION_GROUP,
    listSearchableFields: ['code', 'name', 'supplier'],
    defaultColumns: ['code', 'name', 'kind', 'currency', 'status', 'effectiveFrom', 'effectiveTo'],
  },
  access: {
    create: allow('prices.manage'),
    read: allow('prices.read'),
    update: allow('prices.manage'),
    delete: allow('prices.manage'),
  },
  fields: [
    { name: 'code', label: L('编码', 'Code'), type: 'text', required: true, unique: true, index: true },
    { name: 'name', label: L('名称', 'Name'), type: 'text', required: true, index: true },
    {
      name: 'kind',
      label: L('类型', 'Kind'),
      type: 'select',
      required: true,
      defaultValue: 'supplier',
      index: true,
      admin: {
        description: L(
          '供应商价是采购成本，报价时在各供应商价里取最低的；客户价是协议卖价，有客户价的物料直接按它卖',
          'Supplier lists hold purchase costs; a quotation takes the lowest among them. Customer lists hold agreed selling prices and take precedence',
        ),
      },
      options: [
        { label: L('供应商价', 'Supplier'), value: 'supplier' },
        { label: L('客户价', 'Customer'), value: 'customer' },
      ],
    },
    { name: 'supplier', label: L('供应商', 'Supplier'), type: 'text', index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    currencyField(),
    dayField({ name: 'effectiveFrom', label: L('生效日期', 'Effective from') }),
    dayField({ name: 'effectiveTo', label: L('失效日期', 'Effective to') }),
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'active',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('草稿', 'Draft'), value: 'draft' },
        { label: L('启用', 'Active'), value: 'active' },
        { label: L('归档', 'Archived'), value: 'archived' },
      ],
    },
    {
      name: 'source',
      label: L('来源', 'Source'),
      type: 'select',
      defaultValue: 'manual',
      index: true,
      options: [
        { label: L('手工', 'Manual'), value: 'manual' },
        { label: L('导入', 'Import'), value: 'import' },
        { label: L('演示数据', 'Sample data'), value: 'mock' },
      ],
    },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    beforeDelete: [requireNoDependents([{ collection: 'price-items', field: 'priceList', label: DEPENDENT_LABELS.priceItems }])],
    afterChange: [auditAfterChange('quotation', 'price-lists')],
    afterDelete: [auditAfterDelete('quotation', 'price-lists')],
  },
}

// 价格条目：一个物料（或只按制造商 PN）在一张价格表里的阶梯价
export const PriceItems: CollectionConfig = {
  slug: 'price-items',
  labels: N('价格条目', 'Price item'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'manufacturerPN',
    group: QUOTATION_GROUP,
    listSearchableFields: ['manufacturerPN', 'materialCode', 'material'],
    defaultColumns: ['priceList', 'materialCode', 'manufacturerPN', 'unit', 'moq', 'leadTimeDays', 'effectiveFrom'],
  },
  access: {
    create: allow('prices.manage'),
    read: allow('prices.read'),
    update: allow('prices.manage'),
    delete: allow('prices.manage'),
  },
  fields: [
    { name: 'priceList', label: L('价格表', 'Price list'), type: 'relationship', relationTo: 'price-lists', required: true, index: true },
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', index: true },
    { name: 'materialCode', label: L('物料编码', 'Material code'), type: 'text', index: true },
    { name: 'manufacturerPN', label: L('制造商 PN', 'Manufacturer PN'), type: 'text', index: true },
    { name: 'unit', label: L('计价单位', 'Unit'), type: 'text', defaultValue: 'PCS' },
    { name: 'moq', label: L('最小起订量', 'MOQ'), type: 'number' },
    { name: 'leadTimeDays', label: L('交期（天）', 'Lead time (days)'), type: 'number' },
    dayField({ name: 'effectiveFrom', label: L('生效日期', 'Effective from') }),
    dayField({ name: 'effectiveTo', label: L('失效日期', 'Effective to') }),
    {
      name: 'tiers',
      label: L('阶梯价', 'Tiers'),
      type: 'array',
      required: true,
      labels: { singular: L('档位', 'Tier'), plural: L('阶梯价', 'Tiers') },
      admin: { description: L('按最低数量升序；取「最低数量不超过用量」的最高一档', 'Sorted by minimum quantity; the highest tier whose minimum does not exceed the quantity applies') },
      fields: [
        { name: 'minQty', label: L('最低数量', 'Min quantity'), type: 'number', required: true },
        { name: 'unitPrice', label: L('单价（本表币种）', 'Unit price (list currency)'), type: 'number', required: true },
      ],
    },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    afterChange: [auditAfterChange('quotation', 'price-items')],
    afterDelete: [auditAfterDelete('quotation', 'price-items')],
  },
}

// 汇率：1 单位外币 = rate 元人民币，按生效日期取报价日当天或之前最近的一条。人民币自身不存（恒为 1）
export const ExchangeRates: CollectionConfig = {
  slug: 'exchange-rates',
  labels: N('汇率', 'Exchange rate'),
  defaultSort: '-effectiveOn',
  admin: {
    useAsTitle: 'currency',
    group: QUOTATION_GROUP,
    defaultColumns: ['currency', 'rate', 'effectiveOn', 'source'],
  },
  access: {
    create: allow('prices.manage'),
    read: allow('prices.read'),
    update: allow('prices.manage'),
    delete: allow('prices.manage'),
  },
  fields: [
    {
      name: 'currency',
      label: L('币种', 'Currency'),
      type: 'select',
      required: true,
      index: true,
      options: CURRENCIES.filter((currency) => currency !== 'CNY').map((currency) => ({ label: currency, value: currency })),
    },
    {
      name: 'rate',
      label: L('汇率（人民币 / 1 外币）', 'Rate (CNY per 1 unit)'),
      type: 'number',
      required: true,
      admin: { description: L('例如美元 7.12 表示 1 美元 = 7.12 元人民币', 'For example 7.12 for USD means 1 USD = 7.12 CNY') },
    },
    dayField({ name: 'effectiveOn', label: L('生效日期', 'Effective on'), required: true, index: true }),
    {
      name: 'source',
      label: L('来源', 'Source'),
      type: 'select',
      defaultValue: 'manual',
      options: [
        { label: L('手工', 'Manual'), value: 'manual' },
        { label: L('导入', 'Import'), value: 'import' },
        { label: L('演示数据', 'Sample data'), value: 'mock' },
      ],
    },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    afterChange: [auditAfterChange('quotation', 'exchange-rates')],
    afterDelete: [auditAfterDelete('quotation', 'exchange-rates')],
  },
}

// 客户的商务条款：报价币种、加价率、税率、有效期、贸易与付款条件、协议价格表。没有条款的客户用默认值
export const QuotationProfiles: CollectionConfig = {
  slug: 'quotation-profiles',
  labels: N('报价条款', 'Quotation profile'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'customer',
    group: QUOTATION_GROUP,
    defaultColumns: ['customer', 'currency', 'markupPct', 'taxRatePct', 'validityDays', 'priceList'],
  },
  access: {
    // 加价率是敏感数据：能看报价单的人才能看条款
    create: allow('prices.manage'),
    read: allow('quotes.read'),
    update: allow('prices.manage'),
    delete: allow('prices.manage'),
  },
  fields: [
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, unique: true, index: true },
    currencyField(),
    {
      name: 'markupPct',
      label: L('加价率（%）', 'Markup (%)'),
      type: 'number',
      required: true,
      defaultValue: 15,
      admin: { description: L('在采购成本上加价得到卖价；有客户价的物料不加价', 'Added to the purchase cost to get the selling price; items with a customer price are not marked up') },
    },
    { name: 'taxRatePct', label: L('税率（%）', 'Tax rate (%)'), type: 'number', required: true, defaultValue: 13 },
    { name: 'validityDays', label: L('报价有效期（天）', 'Validity (days)'), type: 'number', required: true, defaultValue: 30 },
    { name: 'incoterm', label: L('贸易术语', 'Incoterm'), type: 'text' },
    { name: 'paymentTerms', label: L('付款条件', 'Payment terms'), type: 'text' },
    { name: 'priceList', label: L('协议价格表', 'Agreed price list'), type: 'relationship', relationTo: 'price-lists', index: true },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    afterChange: [auditAfterChange('quotation', 'quotation-profiles')],
    afterDelete: [auditAfterDelete('quotation', 'quotation-profiles')],
  },
}
