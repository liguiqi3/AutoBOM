// 报价单与批量报价任务（平台蓝图 4.11、阶段 9）。两份集合都只由本模块的服务写入：
// 生成、重新计价、发布、状态流转带着权限点、数据范围与审计；后台与 REST 不能直接新建或修改
import type { CollectionConfig } from 'payload'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

import { QUOTATION_GROUP } from './PriceData'
import { dayField } from './dayField'
import { CURRENCIES, PRICING_STATUSES, QUOTE_STATUSES, RUN_STATUSES } from '../services/pricing'

// 状态的中英标签集中放一处：后台的选项与工作台的徽标叫法一致
export const STATUS_LABELS: Record<string, { zh: string; en: string }> = {
  draft: { zh: '草稿', en: 'Draft' },
  issued: { zh: '已发布', en: 'Issued' },
  accepted: { zh: '已接受', en: 'Accepted' },
  rejected: { zh: '已拒绝', en: 'Rejected' },
  voided: { zh: '已作废', en: 'Voided' },
  queued: { zh: '排队中', en: 'Queued' },
  running: { zh: '运行中', en: 'Running' },
  completed: { zh: '已完成', en: 'Completed' },
  failed: { zh: '失败', en: 'Failed' },
  priced: { zh: '已定价', en: 'Priced' },
  customer_priced: { zh: '客户价', en: 'Customer price' },
  no_price: { zh: '缺价', en: 'No price' },
  unmatched: { zh: '未匹配', en: 'Unmatched' },
}

const statusOptions = (values: readonly string[]) =>
  values.map((value) => ({ label: L(STATUS_LABELS[value]?.zh ?? value, STATUS_LABELS[value]?.en ?? value), value }))

// 报价单：一份 BOM 对客户的一次报价。明细是计算结果（草稿可以重新计价、整份替换），发布之后不再改动
export const Quotations: CollectionConfig = {
  slug: 'quotations',
  labels: N('报价单', 'Quotation'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'quoteNo',
    group: QUOTATION_GROUP,
    listSearchableFields: ['quoteNo', 'project'],
    defaultColumns: ['quoteNo', 'customer', 'bomFile', 'status', 'currency', 'totalAmount', 'validUntil', 'createdAt'],
  },
  access: {
    create: () => false,
    // 报价单带着成本与毛利：按数据范围收窄，普通用户的角色默认没有这个权限点
    read: scoped('quotes.read', { customer: 'customer' }),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'quoteNo', label: L('报价单号', 'Quotation no.'), type: 'text', required: true, unique: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', required: true, index: true },
    { name: 'project', label: L('项目 / 机型', 'Project / model'), type: 'text', index: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'draft',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: statusOptions(QUOTE_STATUSES),
    },
    {
      name: 'currency',
      label: L('报价币种', 'Quotation currency'),
      type: 'select',
      required: true,
      defaultValue: 'CNY',
      options: CURRENCIES.map((currency) => ({ label: currency, value: currency })),
    },
    { name: 'markupPct', label: L('加价率（%）', 'Markup (%)'), type: 'number', required: true },
    { name: 'taxRatePct', label: L('税率（%）', 'Tax rate (%)'), type: 'number', required: true },
    dayField({ name: 'validUntil', label: L('有效期至', 'Valid until'), index: true }),
    dayField({ name: 'rateDate', label: L('汇率日期', 'Rate date') }),
    {
      name: 'exchangeRates',
      label: L('汇率快照', 'Exchange rate snapshot'),
      type: 'json',
      admin: { description: L('计价时用到的汇率：1 外币 = 多少人民币。之后的汇率变化不影响这份报价', 'Rates used when pricing: CNY per 1 unit. Later rate changes do not affect this quotation') },
    },
    { name: 'incoterm', label: L('贸易术语', 'Incoterm'), type: 'text' },
    { name: 'paymentTerms', label: L('付款条件', 'Payment terms'), type: 'text' },
    // 列表与汇总用的几个数（明细算出来之后写在这里，免得每次读整份明细）
    { name: 'itemCount', label: L('明细行数', 'Items'), type: 'number', defaultValue: 0 },
    { name: 'openRows', label: L('未处理行数', 'Open rows'), type: 'number', defaultValue: 0 },
    { name: 'noPriceCount', label: L('缺价行数', 'Items without price'), type: 'number', defaultValue: 0 },
    { name: 'unmatchedCount', label: L('未匹配行数', 'Unmatched items'), type: 'number', defaultValue: 0 },
    { name: 'materialCost', label: L('材料成本', 'Material cost'), type: 'number' },
    // 加工费与可制造性调整的合计（清单第 197 节）：明细算出来之后写在这里；评审结果整份在 dfmReview 里
    { name: 'processingFeeTotal', label: L('加工费合计', 'Processing fee total'), type: 'number' },
    { name: 'dfmAdjustmentTotal', label: L('可制造性调整合计', 'DFM adjustment total'), type: 'number' },
    {
      name: 'dfmReview',
      label: L('可制造性评审', 'DFM review'),
      type: 'json',
      admin: { description: L('这次计价的可制造性评审结果：规则版本、命中的检查项（风险、提示、涉及的行与调整额）', 'DFM review of this pricing run: rule version, findings (risk, message, lines and amounts)') },
    },
    { name: 'subtotal', label: L('小计（税前）', 'Subtotal (before tax)'), type: 'number' },
    { name: 'taxAmount', label: L('税额', 'Tax'), type: 'number' },
    { name: 'totalAmount', label: L('含税合计', 'Total'), type: 'number', index: true },
    { name: 'marginPct', label: L('毛利率（%）', 'Gross margin (%)'), type: 'number' },
    {
      name: 'summary',
      label: L('汇总', 'Summary'),
      type: 'json',
      admin: { description: L('按币种、按分类、按供应商的成本；降本建议的潜力', 'Cost by currency, category and supplier; potential savings from suggestions') },
    },
    {
      name: 'items',
      label: L('明细', 'Items'),
      type: 'array',
      admin: { hidden: true },
      labels: { singular: L('明细行', 'Item'), plural: L('明细', 'Items') },
      fields: [
        { name: 'lineNo', label: L('序号', 'Line'), type: 'number', required: true },
        // 多级 BOM（清单第 164 节）：第几层（1 是报价的那一份 BOM 自己的行）、父行的序号、每份顶层 BOM 的累计数量、这一行引用的子 BOM
        { name: 'level', label: L('层级', 'Level'), type: 'number', defaultValue: 1 },
        { name: 'parentLine', label: L('父行序号', 'Parent line'), type: 'number' },
        { name: 'totalQty', label: L('累计数量', 'Total qty'), type: 'number' },
        { name: 'subBom', label: L('子 BOM', 'Sub-BOM'), type: 'relationship', relationTo: 'bom-files' },
        { name: 'bomRow', label: L('BOM 行', 'BOM row'), type: 'relationship', relationTo: 'bom-rows', index: true },
        { name: 'refdes', label: L('位号', 'Refdes'), type: 'text' },
        { name: 'description', label: L('描述', 'Description'), type: 'textarea' },
        { name: 'customerPartNumber', label: L('客户编码', 'Customer PN'), type: 'text' },
        { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials' },
        { name: 'materialCode', label: L('物料编码', 'Material code'), type: 'text' },
        { name: 'manufacturerPN', label: L('制造商 PN', 'Manufacturer PN'), type: 'text' },
        { name: 'manufacturer', label: L('制造厂商', 'Manufacturer'), type: 'text' },
        { name: 'category', label: L('分类', 'Category'), type: 'text' },
        { name: 'qty', label: L('数量', 'Qty'), type: 'number', required: true },
        {
          name: 'pricingStatus',
          label: L('计价结果', 'Pricing status'),
          type: 'select',
          required: true,
          defaultValue: 'no_price',
          options: statusOptions(PRICING_STATUSES),
        },
        { name: 'priceList', label: L('价格表', 'Price list'), type: 'relationship', relationTo: 'price-lists' },
        { name: 'priceListCode', label: L('价格表编码', 'Price list code'), type: 'text' },
        { name: 'priceListName', label: L('价格表名称', 'Price list name'), type: 'text' },
        { name: 'priceItem', label: L('价格条目', 'Price item'), type: 'relationship', relationTo: 'price-items' },
        { name: 'sourceCurrency', label: L('原币种', 'Source currency'), type: 'text' },
        { name: 'sourceUnitPrice', label: L('原币单价', 'Unit price in source currency'), type: 'number' },
        { name: 'tierQty', label: L('适用的档位数量', 'Tier quantity'), type: 'number' },
        { name: 'unitCost', label: L('单位成本（报价币种）', 'Unit cost (quotation currency)'), type: 'number' },
        { name: 'unitPrice', label: L('单价（报价币种）', 'Unit price (quotation currency)'), type: 'number' },
        { name: 'costExtended', label: L('行成本', 'Extended cost'), type: 'number' },
        { name: 'extendedPrice', label: L('行金额', 'Extended price'), type: 'number' },
        // 加工费与可制造性调整（清单第 197 节）：单价、行金额与解析结果（行成本合计 = costExtended + processingFeeExtended + dfmExtended）
        { name: 'processingFeePerPiece', label: L('单件加工费', 'Processing fee per piece'), type: 'number' },
        { name: 'processingFeeExtended', label: L('加工费行金额', 'Processing fee extended'), type: 'number' },
        { name: 'dfmAdjustmentPerPiece', label: L('可制造性调整（每件）', 'DFM adjustment per piece'), type: 'number' },
        { name: 'dfmExtended', label: L('可制造性调整行金额', 'DFM adjustment extended'), type: 'number' },
        {
          name: 'feeStatus',
          label: L('加工费解析结果', 'Fee resolution'),
          type: 'text',
          admin: { description: L('resolved 取到 / unmapped 人工确认对不上 / no-rule 解析不出 / no-library 没有现行规则库 / sub 子装配行', 'resolved / unmapped / no-rule / no-library / sub (rolled up from children)') },
        },
        { name: 'flags', label: L('标记', 'Flags'), type: 'json', admin: { hidden: true } },
        // 其它来源的报价（降本建议用）：供应商、原币单价、折算后的单价
        { name: 'alternatives', label: L('其它来源', 'Alternatives'), type: 'json', admin: { hidden: true } },
        // 换用别的候选物料能省多少（见 services/pricing.ts 的 suggestions）
        { name: 'substitutes', label: L('替代料', 'Substitutes'), type: 'json', admin: { hidden: true } },
      ],
    },
    { name: 'pricedAt', label: L('计价时间', 'Priced at'), type: 'date' },
    { name: 'issuedAt', label: L('发布时间', 'Issued at'), type: 'date' },
    { name: 'decidedAt', label: L('结果时间', 'Decided at'), type: 'date' },
    { name: 'createdBy', label: L('创建人', 'Created by'), type: 'relationship', relationTo: 'users', index: true },
    // 最近一次导出的文件；历次导出都记在 exportHistory 里（哪一份文件、哪个版本、什么时候、谁导的）——
    // 报价单是发给客户的依据，之前导出的文件要一直能下载、能对得上，不能被后一次导出顶掉
    { name: 'exportFile', label: L('导出文件', 'Export file'), type: 'relationship', relationTo: 'stored-files' },
    { name: 'exportedAt', label: L('导出时间', 'Exported at'), type: 'date' },
    {
      name: 'exportHistory',
      label: L('历次导出', 'Export history'),
      type: 'array',
      fields: [
        { name: 'file', label: L('文件', 'File'), type: 'relationship', relationTo: 'stored-files', required: true },
        {
          name: 'audience',
          label: L('版本', 'Audience'),
          type: 'select',
          required: true,
          options: [
            { label: L('内部版', 'Internal'), value: 'internal' },
            { label: L('客户版', 'Customer'), value: 'customer' },
          ],
        },
        { name: 'exportedAt', label: L('导出时间', 'Exported at'), type: 'date', required: true },
        { name: 'exportedBy', label: L('导出人', 'Exported by'), type: 'relationship', relationTo: 'users' },
        // 导出语言：这一份是按哪种语言生成的；没有值的是中文（加这个字段之前导出的）
        { name: 'exportLocale', label: L('导出语言', 'Export language'), type: 'text' },
        // 文件格式：Excel，或客户版才有的 PDF。加上这一列之前导出的都是 Excel，迁移里已经补上默认值
        {
          name: 'format',
          label: L('文件格式', 'File format'),
          type: 'select',
          required: true,
          defaultValue: 'xlsx',
          options: [
            { label: L('Excel', 'Excel'), value: 'xlsx' },
            { label: L('PDF', 'PDF'), value: 'pdf' },
          ],
        },
        // 导出的是「第几次到第几次计价的差异」；没有值的是整份报价单（加上这两列之前导出的，以及不是差异的导出）
        { name: 'compareFrom', label: L('对比：从第几次', 'Compare: from run'), type: 'number' },
        { name: 'compareTo', label: L('对比：到第几次', 'Compare: to run'), type: 'number' },
      ],
    },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  // 这里不挂通用的变更审计：生成、重新计价、发布与状态流转由服务各记一条带语义的审计
}

// 计价记录（清单第 163 节）：报价单每算一次（生成、重新计价）留一份明细与汇总的快照，只追加、不修改。
// 重新计价之后「与上一版逐行对比」读的是这里的两份快照；页面上能看，也能导出。客户另存一份，数据范围按它收窄
export const QuotationRevisions: CollectionConfig = {
  slug: 'quotation-revisions',
  labels: N('计价记录', 'Pricing record'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'revisionNo',
    group: QUOTATION_GROUP,
    defaultColumns: ['quotation', 'revisionNo', 'origin', 'pricedAt', 'pricedBy', 'totalAmount'],
  },
  access: {
    create: () => false,
    read: scoped('quotes.read', { customer: 'customer' }),
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'quotation', label: L('报价单', 'Quotation'), type: 'relationship', relationTo: 'quotations', required: true, index: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'revisionNo', label: L('第几次计价', 'Pricing run no.'), type: 'number', required: true },
    {
      name: 'origin',
      label: L('怎么来的', 'Origin'),
      type: 'select',
      required: true,
      defaultValue: 'reprice',
      options: [
        { label: L('生成报价单', 'Quotation created'), value: 'create' },
        { label: L('重新计价', 'Repriced'), value: 'reprice' },
        // 加上计价记录之前生成的报价单：第一次重新计价时，把计价之前的那一份补记下来，才有「上一版」可比
        { label: L('补记', 'Backfilled'), value: 'baseline' },
      ],
    },
    { name: 'pricedAt', label: L('计价时间', 'Priced at'), type: 'date', required: true },
    { name: 'pricedBy', label: L('操作人', 'Operator'), type: 'relationship', relationTo: 'users' },
    dayField({ name: 'rateDate', label: L('汇率日期', 'Rate date') }),
    {
      name: 'currency',
      label: L('报价币种', 'Quotation currency'),
      type: 'select',
      required: true,
      defaultValue: 'CNY',
      options: CURRENCIES.map((currency) => ({ label: currency, value: currency })),
    },
    { name: 'markupPct', label: L('加价率（%）', 'Markup (%)'), type: 'number', required: true },
    { name: 'taxRatePct', label: L('税率（%）', 'Tax rate (%)'), type: 'number', required: true },
    { name: 'exchangeRates', label: L('汇率快照', 'Exchange rate snapshot'), type: 'json' },
    { name: 'totalAmount', label: L('含税合计', 'Total'), type: 'number' },
    { name: 'totals', label: L('合计', 'Totals'), type: 'json', admin: { description: L('这一次计价的材料成本、小计、税额、含税合计与行数', 'Material cost, subtotal, tax, total and item counts of this pricing run') } },
    { name: 'items', label: L('明细快照', 'Item snapshot'), type: 'json', admin: { hidden: true } },
  ],
}

// 批量报价任务：对一批 BOM 各生成一份草稿报价单，由 Worker 在 quotation-queue 上处理，进度写回这里
export const QuotationRuns: CollectionConfig = {
  slug: 'quotation-runs',
  labels: N('批量报价任务', 'Quotation run'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'status',
    group: QUOTATION_GROUP,
    defaultColumns: ['status', 'customer', 'total', 'done', 'failed', 'triggeredBy', 'createdAt'],
  },
  access: {
    create: () => false,
    read: allow('quotes.create'),
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'queued',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: statusOptions(RUN_STATUSES),
    },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    { name: 'scope', label: L('范围', 'Scope'), type: 'json' },
    { name: 'total', label: L('总数', 'Total'), type: 'number', defaultValue: 0 },
    { name: 'done', label: L('已完成', 'Done'), type: 'number', defaultValue: 0 },
    { name: 'failed', label: L('失败', 'Failed'), type: 'number', defaultValue: 0 },
    { name: 'results', label: L('结果', 'Results'), type: 'json' },
    { name: 'errorMessage', label: L('错误信息', 'Error message'), type: 'textarea' },
    { name: 'triggeredBy', label: L('触发人', 'Triggered by'), type: 'relationship', relationTo: 'users' },
    { name: 'startedAt', label: L('开始时间', 'Started at'), type: 'date' },
    { name: 'finishedAt', label: L('结束时间', 'Finished at'), type: 'date' },
  ],
}
