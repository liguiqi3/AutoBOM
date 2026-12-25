import type { CollectionConfig, Field, Where } from 'payload'

import { allow, can } from '@/lib/access/policy'
import { libraryScopeOf } from '@/modules/materials'

import { L, N } from '@/lib/payload/labels'

// 导入任务的暂存记录：未受信的解析结果先落在这里，校验通过后才进正式记录。五类记录结构相同，只差集合名。
// 内部集合：后台导航里不显示（要看得懂请到「导入任务」的详情），按地址仍可打开
const stagingBaseFields: Field[] = [
  { name: 'importJob', label: L('导入任务', 'Import job'), type: 'relationship' as const, relationTo: 'import-jobs', required: true, index: true },
  { name: 'sourceFile', label: L('来源文件', 'Source file'), type: 'relationship' as const, relationTo: 'stored-files', index: true },
  { name: 'rowNo', label: L('行号', 'Row'), type: 'number' as const },
  { name: 'rawPayload', label: L('原始数据', 'Raw data'), type: 'json' as const, required: true },
  { name: 'normalizedPayload', label: L('标准化数据', 'Normalized data'), type: 'json' as const },
  {
    name: 'validationStatus',
    label: L('校验状态', 'Validation status'),
    type: 'select' as const,
    defaultValue: 'pending',
    options: [
      { label: L('待校验', 'Pending validation'), value: 'pending' },
      { label: L('通过', 'Valid'), value: 'valid' },
      { label: L('失败', 'Invalid'), value: 'invalid' },
      { label: L('已提交', 'Submitted'), value: 'committed' },
      { label: L('已跳过', 'Skipped'), value: 'skipped' },
    ],
    index: true,
  },
  { name: 'validationErrors', label: L('校验错误', 'Validation errors'), type: 'json' as const },
  { name: 'dedupeKey', label: L('去重键', 'Dedupe key'), type: 'text' as const, index: true },
]

const makeStagingCollection = (slug: string, zh: string, en: string, extra: Partial<CollectionConfig> = {}): CollectionConfig => ({
  slug,
  labels: N(zh, en, `${en} records`),
  admin: {
    hidden: true,
    useAsTitle: 'dedupeKey',
    group: L('系统', 'System'),
  },
  access: {
    create: allow('jobs.import'),
    read: allow('jobs.read'),
    update: allow('jobs.import'),
    delete: allow('jobs.import'),
  },
  fields: stagingBaseFields,
  ...extra,
})

// 物料导入暂存记录的读取按物料库收窄（清单第 205 节）：原始数据里是账号自己的物料表（系统库的那一份是平台维护的数据），
// 数据范围是「全部」的角色看全部，其余只看往自己的私有库里导入的那一些——与导入任务的 read 同一个口径
const readMaterialStaging = async ({ req }: { req: { user?: Parameters<typeof can>[0]; payload: Parameters<typeof libraryScopeOf>[0]; context?: Record<string, unknown> } }): Promise<Where | boolean> => {
  if (!can(req.user, 'jobs.read')) return false
  if (req.user?.dataScope === 'all') return true
  const { ownIds } = await libraryScopeOf(req.payload, req.user, req.context)
  return ownIds.length > 0 ? { library: { in: ownIds } } : false
}

export const StagingRuleRecords = makeStagingCollection('staging-rule-records', '规则导入暂存', 'Rule import staging')
export const StagingMaterialRecords = makeStagingCollection('staging-material-records', '物料导入暂存', 'Material import staging', {
  access: { create: allow('jobs.import'), read: readMaterialStaging, update: allow('jobs.import'), delete: allow('jobs.import') },
  fields: [
    ...stagingBaseFields,
    // 导入目标的物料库：导入直连 PG 写暂存行时自己填
    { name: 'library', label: L('目标物料库', 'Target material library'), type: 'relationship', relationTo: 'material-libraries', index: true },
  ],
})
export const StagingTruthRecords = makeStagingCollection('staging-truth-records', '真值表导入暂存', 'Truth table import staging')
// 客户列表导入（v2.35.0）：客户名称、编码、状态、别名与联系方式的解析行先落这里，校验通过才进客户主档
export const StagingCustomerRecords = makeStagingCollection('staging-customer-records', '客户导入暂存', 'Customer import staging')
// 价格数据导入（v0.44.0）：三张表（价格表、价格条目、汇率）的行都在这里，去重键与标准化数据里带着表名
export const StagingPriceRecords = makeStagingCollection('staging-price-records', '价格数据导入暂存', 'Price data import staging')
export const StagingBomRows = makeStagingCollection('staging-bom-rows', 'BOM 行导入暂存', 'BOM row import staging')
