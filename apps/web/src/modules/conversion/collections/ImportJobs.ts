import type { CollectionConfig, Where } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { allow, can, scopeConstraint } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'
import { libraryScopeOf } from '@/modules/materials'

export const ImportJobs: CollectionConfig = {
  slug: 'import-jobs',
  labels: N('导入任务', 'Import job', 'Import Jobs'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['sourceHash'],
    useAsTitle: 'jobType',
    group: L('转化', 'Conversion'),
    defaultColumns: ['jobType', 'status', 'retryCount', 'errorDetails', 'triggeredBy', 'updatedAt'],
    components: {
      // 列表上方：后台数据导入（规则、真值表、物料）。入口只对可写角色显示，权限校验在接口层
      beforeList: ['/components/admin/ImportUploadBar#ImportUploadBar'],
      views: {
        // 详情页连同 Payload 默认的文档头一起换掉：任务不是在这里编辑的，这一页用来看状态、失败原因并重试
        edit: {
          root: {
            Component: '/components/admin/ImportJobDetail#ImportJobDetail',
          },
        },
      },
    },
  },
  access: {
    // 任务只由上传与重试接口在系统层面创建（带操作人、走文件存储与幂等）。这里一律拒绝：后台不出现「新建」入口，
    // 也不能经 Payload REST 直接造出没有来源文件的任务
    create: () => false,
    // 数据范围是「全部」的角色可读全部；受限的角色只能读自己触发的 BOM 转化任务，
    // 以及往自己的私有物料库里导入的任务（清单第 205 节：导入自己的物料数据之后要能跟进任务状态与失败原因）。
    // 否则上传后无法跟进任务状态：「最近任务」恒为空、「查看任务详情」显示无权限。
    // 规则 / 真值 / 价格与系统库的物料导入任务不对他们开放
    read: async ({ req }): Promise<Where | boolean> => {
      if (!can(req.user, 'jobs.read')) return false
      const constraint = scopeConstraint(req.user, { owner: 'triggeredBy' })
      if (constraint === true) return true
      if (!constraint) return false
      const ownBom = { and: [constraint, { jobType: { equals: 'bom_import' } }] }
      const ownCustomer = { and: [constraint, { jobType: { equals: 'customer_import' } }] }
      const { ownIds } = await libraryScopeOf(req.payload, req.user, req.context)
      if (ownIds.length === 0) return { or: [ownBom, ownCustomer] }
      return { or: [ownBom, ownCustomer, { and: [{ jobType: { equals: 'material_import' } }, { library: { in: ownIds } }] }] }
    },
    update: () => false,
    // 状态、统计、重试与回滚这些字段只由上传、重试、回滚在系统层面写入（带操作人、overrideAccess）；
    // 后台没有编辑表单，经 Payload REST 也不能把它们改掉
    delete: allow('data.maintain'),
  },
  fields: [
    {
      name: 'jobType',
      label: L('任务类型', 'Job type'),
      type: 'select',
      required: true,
      options: [
        { label: L('规则导入', 'Rule import'), value: 'rule_import' },
        { label: L('物料导入', 'Material import'), value: 'material_import' },
        { label: L('真值表导入', 'Truth table import'), value: 'truth_import' },
        { label: L('价格数据导入', 'Price data import'), value: 'price_import' },
        { label: L('客户列表导入', 'Customer list import'), value: 'customer_import' },
        { label: L('BOM 转化', 'BOM conversion'), value: 'bom_import' },
      ],
      index: true,
      // 标题列：显示词典里的任务类型名称，并带进入详情的链接
      admin: { components: { Cell: '/components/admin/DictionaryCell#JobTypeCell' } },
    },
    { name: 'sourceFile', label: L('来源文件', 'Source file'), type: 'relationship', relationTo: 'stored-files' },
    // 物料导入的目标物料库（清单第 205 节）：系统库的导入任务也记；别的类型的任务为空
    { name: 'library', label: L('目标物料库', 'Target material library'), type: 'relationship', relationTo: 'material-libraries', index: true },
    { name: 'sourceHash', label: L('来源 Hash', 'Source hash'), type: 'text', index: true },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/ImportJobStatusCell#ImportJobStatusCell' } },
      required: true,
      defaultValue: 'queued',
      options: [
        { label: L('排队中', 'Queued'), value: 'queued' },
        { label: L('运行中', 'Running'), value: 'running' },
        { label: L('已完成', 'Completed'), value: 'completed' },
        { label: L('失败', 'Failed'), value: 'failed' },
        { label: L('已取消', 'Cancelled'), value: 'cancelled' },
        { label: L('已跳过', 'Skipped'), value: 'skipped' },
      ],
      index: true,
    },
    { name: 'stagingStats', label: L('暂存统计', 'Staging statistics'), type: 'json' },
    { name: 'finalStats', label: L('正式写入统计', 'Committed statistics'), type: 'json' },
    // 列表里只显示第一条错误的开头，完整内容在详情页
    { name: 'errorDetails', label: L('错误摘要', 'Error summary'), type: 'json', admin: { components: { Cell: '/components/admin/ErrorSummaryCell#ErrorSummaryCell' } } },
    { name: 'retryCount', label: L('重试次数', 'Retries'), type: 'number', defaultValue: 0, index: true },
    // 回滚（撤销一次导入产生的数据）：rollbackable 表示这类任务的数据可以撤销，由上传与导入的实现按实际情况写入；
    // 回滚在队列里执行，rollbackStatus 记录进行中 / 已完成 / 失败，失败原因在 rollbackError，完成时间在 rolledBackAt
    { name: 'rollbackable', label: L('可回滚', 'Rollbackable'), type: 'checkbox', defaultValue: false },
    {
      name: 'rollbackStatus',
      label: L('回滚状态', 'Rollback status'),
      type: 'select',
      index: true,
      options: [
        { label: L('回滚中', 'Rolling back'), value: 'rolling_back' },
        { label: L('已回滚', 'Rolled back'), value: 'rolled_back' },
        { label: L('回滚失败', 'Rollback failed'), value: 'failed' },
      ],
    },
    { name: 'rollbackError', label: L('回滚失败原因', 'Rollback error'), type: 'text' },
    { name: 'rolledBackAt', label: L('回滚时间', 'Rolled back at'), type: 'date' },
    { name: 'triggeredBy', label: L('触发人', 'Triggered by'), type: 'relationship', relationTo: 'users' },
  ],
  hooks: {
    beforeDelete: [requireNoDependents([
      { collection: 'staging-bom-rows', field: 'importJob', label: DEPENDENT_LABELS.stagedBomRows },
      { collection: 'staging-material-records', field: 'importJob', label: DEPENDENT_LABELS.stagedMaterialRecords },
      { collection: 'staging-rule-records', field: 'importJob', label: DEPENDENT_LABELS.stagedRuleRecords },
      { collection: 'staging-truth-records', field: 'importJob', label: DEPENDENT_LABELS.stagedTruthRecords },
      { collection: 'staging-price-records', field: 'importJob', label: DEPENDENT_LABELS.stagedPriceRecords },
      { collection: 'staging-customer-records', field: 'importJob', label: DEPENDENT_LABELS.stagedCustomerRecords },
    ])],
    afterChange: [auditAfterChange('import', 'import-jobs')],
    afterDelete: [auditAfterDelete('import', 'import-jobs')],
  },
}
