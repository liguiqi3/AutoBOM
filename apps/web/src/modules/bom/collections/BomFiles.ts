import { APIError } from 'payload'
import type { CollectionBeforeChangeHook, CollectionConfig } from 'payload'

import { translatorOf } from '@/i18n/language'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'

import { allow, scoped } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 复核队列的字段（平台蓝图第 9 节）。它们只由 review 模块的服务写入——领取、分派、分诊、进度同步与定时提醒都带着权限点、
// 数据范围与审计；在后台的表单里或经 REST 直接改会绕过这些判断，所以更新时在变更钩子里拦下（见下面的 guardReviewQueueFields）
const REVIEW_QUEUE_FIELDS = [
  'project',
  'projectName',
  'reviewPriority',
  'reviewDueAt',
  'reviewAssignee',
  'reviewAssignedBy',
  'reviewAssignedAt',
  'reviewCompletedAt',
  'reviewDueSoonNotifiedAt',
  'reviewOverdueNotifiedAt',
  // 四眼审批的经过（阶段 3-5）：同样是 review 模块的服务在锁住 BOM 的事务里写
  'reviewApprovalStatus',
  'reviewApprovalRequestedBy',
  'reviewApprovalRequestedAt',
  'reviewApprovalDecidedBy',
  'reviewApprovalDecidedAt',
  'reviewApprovalNote',
  // 生命周期与冻结（阶段 5 / N5-03）：只由 bom 模块的生命周期服务在锁住 BOM 的事务里写，防止绕过状态机与流转记录
  'lifecycleStatus',
  'frozen',
  'frozenAt',
  'frozenBy',
  'deliveredAt',
  'deliveredBy',
  'archivedAt',
  'archivedBy',
] as const
type ReviewQueueField = (typeof REVIEW_QUEUE_FIELDS)[number]
const DATE_FIELDS = new Set<ReviewQueueField>([
  'reviewDueAt',
  'reviewAssignedAt',
  'reviewCompletedAt',
  'reviewDueSoonNotifiedAt',
  'reviewOverdueNotifiedAt',
  'reviewApprovalRequestedAt',
  'reviewApprovalDecidedAt',
  'frozenAt',
  'deliveredAt',
  'archivedAt',
])
const RELATION_FIELDS = new Set<ReviewQueueField>([
  'project',
  'reviewAssignee',
  'reviewAssignedBy',
  'reviewApprovalRequestedBy',
  'reviewApprovalDecidedBy',
  'frozenBy',
  'deliveredBy',
  'archivedBy',
])

const relationId = (value: unknown) => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const isEmptyValue = (field: ReviewQueueField, value: unknown) =>
  value === null || value === '' || (RELATION_FIELDS.has(field) ? relationId(value) === '' : value === undefined)

// 提交的值与库里现有的值是不是同一个：表单把没改过的字段也一起提交是常态，这些直接丢掉、不报错
const sameAsStored = (field: ReviewQueueField, next: unknown, previous: unknown) => {
  if (RELATION_FIELDS.has(field)) return relationId(next) === relationId(previous)
  if (DATE_FIELDS.has(field)) {
    const nextTime = Date.parse(String(next))
    const previousTime = previous ? Date.parse(String(previous)) : Number.NaN
    return nextTime === previousTime
  }
  return next === previous
}

// 新建不受限制：导入任务带着上传时填的复核信息生成 BOM。更新时，这些字段有实质变化就拒绝，并说明去哪里改；
// 空值或没变的值从提交里去掉，不让它覆盖现有的设置（例如后台表单读不到负责人时提交上来的空值）
const guardReviewQueueFields: CollectionBeforeChangeHook = ({ data, operation, originalDoc, req }) => {
  if (operation !== 'update' || !data) return data
  const incoming = data as Record<string, unknown>
  const previous = (originalDoc || {}) as Record<string, unknown>
  for (const field of REVIEW_QUEUE_FIELDS) {
    if (!(field in incoming)) continue
    if (isEmptyValue(field, incoming[field]) || sameAsStored(field, incoming[field], previous[field])) {
      delete incoming[field]
      continue
    }
    throw new APIError(translatorOf(req)('adm.bom.reason.reviewQueueFields'), 400)
  }
  return data
}

// 新建 BOM 时如果关联了项目：校验项目属于该客户，并自动把项目名称同步到 projectName 冗余标签
const syncBomProjectOnCreate: CollectionBeforeChangeHook = async ({ data, operation, req }) => {
  if (operation !== 'create' || !data) return data
  const incoming = data as Record<string, unknown>
  const projectId = relationId(incoming.project)
  if (!projectId) return data
  const project = (await req.payload.findByID({
    collection: 'projects',
    id: projectId,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })) as { id?: string; name?: string; customer?: unknown } | null
  if (!project) throw new APIError('所选项目不存在。', 422)
  const customerId = relationId(incoming.customer)
  const projectCustomerId = relationId(project.customer)
  if (customerId && projectCustomerId && projectCustomerId !== customerId) {
    throw new APIError('所选项目不属于当前客户。', 422)
  }
  if (project.name) incoming.projectName = String(project.name)
  return data
}

export const BomFiles: CollectionConfig = {
  slug: 'bom-files',
  labels: N('BOM 文件', 'BOM file', 'BOM Files'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['versionLabel', 'hash'],
    useAsTitle: 'versionLabel',
    group: L('转化', 'Conversion'),
    defaultColumns: ['versionLabel', 'customer', 'parseStatus', 'rowCount', 'reviewPriority', 'createdAt'],
  },
  access: {
    create: allow('bom.import'),
    read: scoped('bom.read', { customer: 'customer' }),
    update: allow('data.maintain'),
    delete: allow('data.maintain'),
  },
  fields: [
    { name: 'file', label: L('原始文件', 'Original file'), type: 'relationship', relationTo: 'stored-files', required: true },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    { name: 'versionLabel', label: L('版本标识', 'Version label'), type: 'text', required: true },
    // 这份 BOM 匹配时对着哪个物料库（清单第 205 节）：上传时选的，重跑匹配时沿用。没有时（早于物料库的 BOM）用系统库
    { name: 'materialLibrary', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', index: true },
    { name: 'source', label: L('来源', 'Source'), type: 'text', defaultValue: 'web-upload' },
    { name: 'hash', label: L('文件 Hash', 'File hash'), type: 'text', required: true, index: true },
    {
      name: 'parseStatus',
      label: L('解析状态', 'Parse status'),
      type: 'select',
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      defaultValue: 'uploaded',
      required: true,
      options: [
        { label: L('已上传', 'Uploaded'), value: 'uploaded' },
        { label: L('解析中', 'Parsing'), value: 'parsing' },
        { label: L('已解析', 'Parsed'), value: 'parsed' },
        { label: L('匹配中', 'Matching'), value: 'matching' },
        { label: L('已完成', 'Completed'), value: 'completed' },
        { label: L('失败', 'Failed'), value: 'failed' },
      ],
      index: true,
    },
    { name: 'rowCount', label: L('行数', 'Rows'), type: 'number', defaultValue: 0 },
    { name: 'uploadedBy', label: L('上传人', 'Uploaded by'), type: 'relationship', relationTo: 'users' },
    { name: 'importJob', label: L('导入任务', 'Import job'), type: 'relationship', relationTo: 'import-jobs' },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
    // 复核队列（平台蓝图第 9 节）：一份 BOM 是复核的工作单位。这些字段只由 review 模块的服务写入（领取、分派、分诊、进度同步），
    // 导入任务带着上传时填的项目、优先级与截止时间新建 BOM；之后的修改在变更钩子里拦下
    {
      name: 'project',
      label: L('归属项目', 'Project'),
      type: 'relationship',
      relationTo: 'projects',
      index: true,
      admin: { description: L('指向正式项目实体；归属后自动同步项目名称', 'Link to a formal project record; syncs the project label automatically') },
    },
    {
      name: 'projectName',
      label: L('项目 / 机型', 'Project / model'),
      type: 'text',
      index: true,
      admin: { description: L('归属项目时自动同步；未归属正式项目时可作为分组标签使用', 'Synced from the linked project, or kept as a free-text grouping label') },
    },
    {
      name: 'reviewPriority',
      label: L('复核优先级', 'Review priority'),
      type: 'select',
      defaultValue: 'normal',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('普通', 'Normal'), value: 'normal' },
        { label: L('高', 'High'), value: 'high' },
        { label: L('紧急', 'Urgent'), value: 'urgent' },
      ],
    },
    {
      name: 'reviewDueAt',
      label: L('复核截止时间', 'Review due'),
      type: 'date',
      index: true,
      admin: { date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'reviewAssignee',
      label: L('复核负责人', 'Review assignee'),
      type: 'relationship',
      relationTo: 'users',
      index: true,
    },
    { name: 'reviewAssignedBy', label: L('分派人', 'Assigned by'), type: 'relationship', relationTo: 'users' },
    { name: 'reviewAssignedAt', label: L('分派时间', 'Assigned at'), type: 'date' },
    { name: 'reviewCompletedAt', label: L('复核完成时间', 'Review completed at'), type: 'date', index: true },
    // 定时提醒的记录（平台蓝图 9.6）：截止前提醒过、超期后上次提醒是什么时候。只由 review 模块的定时任务与分诊写入，表单里不显示
    { name: 'reviewDueSoonNotifiedAt', label: L('即将到期已提醒', 'Due-soon reminder sent at'), type: 'date', admin: { hidden: true } },
    { name: 'reviewOverdueNotifiedAt', label: L('超期已提醒', 'Overdue reminder sent at'), type: 'date', admin: { hidden: true } },
    // 四眼审批（平台蓝图 9.4、阶段 3-5）：客户要求「交付前需第二人审批」时，复核完成后申请审批，由另一位没参与复核的人通过。
    // 同样只由 review 模块的服务写入（申请、通过、驳回、结论改动后作废），表单里不显示；列表里能看到状态
    {
      name: 'reviewApprovalStatus',
      label: L('四眼审批', 'Four-eyes approval'),
      type: 'select',
      defaultValue: 'not_required',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('未申请', 'Not requested'), value: 'not_required' },
        { label: L('待审批', 'Pending'), value: 'pending' },
        { label: L('已通过', 'Approved'), value: 'approved' },
        { label: L('已驳回', 'Rejected'), value: 'rejected' },
      ],
    },
    { name: 'reviewApprovalRequestedBy', label: L('申请审批的人', 'Approval requested by'), type: 'relationship', relationTo: 'users', index: true, admin: { hidden: true } },
    { name: 'reviewApprovalRequestedAt', label: L('申请审批时间', 'Approval requested at'), type: 'date', admin: { hidden: true } },
    { name: 'reviewApprovalDecidedBy', label: L('审批人', 'Approval decided by'), type: 'relationship', relationTo: 'users', admin: { hidden: true } },
    { name: 'reviewApprovalDecidedAt', label: L('审批时间', 'Approval decided at'), type: 'date', admin: { hidden: true } },
    { name: 'reviewApprovalNote', label: L('审批说明', 'Approval note'), type: 'text', maxLength: 2000, admin: { hidden: true } },
    // 生命周期与冻结（平台蓝图 4.4 / N5-03）：由 bom 模块的生命周期服务写入并同步追加 bom-status-transitions 记录
    {
      name: 'lifecycleStatus',
      label: L('生命周期状态', 'Lifecycle status'),
      type: 'select',
      defaultValue: 'active',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('活跃', 'Active'), value: 'active' },
        { label: L('已交付', 'Delivered'), value: 'delivered' },
        { label: L('已归档', 'Archived'), value: 'archived' },
      ],
    },
    { name: 'frozen', label: L('已冻结', 'Frozen'), type: 'checkbox', defaultValue: false, index: true },
    { name: 'frozenAt', label: L('冻结时间', 'Frozen at'), type: 'date', admin: { hidden: true } },
    { name: 'frozenBy', label: L('冻结人', 'Frozen by'), type: 'relationship', relationTo: 'users', admin: { hidden: true } },
    { name: 'deliveredAt', label: L('交付时间', 'Delivered at'), type: 'date', admin: { hidden: true } },
    { name: 'deliveredBy', label: L('交付人', 'Delivered by'), type: 'relationship', relationTo: 'users', admin: { hidden: true } },
    { name: 'archivedAt', label: L('归档时间', 'Archived at'), type: 'date', admin: { hidden: true } },
    { name: 'archivedBy', label: L('归档人', 'Archived by'), type: 'relationship', relationTo: 'users', admin: { hidden: true } },
    // 来源派生（合并 / 拆分追溯，N5-03）：新建合并或拆分 BOM 时记录派生方式与来源 BOM 列表
    {
      name: 'derivationKind',
      label: L('生成方式', 'Derivation'),
      type: 'select',
      defaultValue: 'upload',
      index: true,
      options: [
        { label: L('文件上传', 'Upload'), value: 'upload' },
        { label: L('多文件合并', 'Merged'), value: 'merge' },
        { label: L('按行拆分', 'Split'), value: 'split' },
      ],
    },
    {
      name: 'sourceBoms',
      label: L('来源 BOM', 'Source BOMs'),
      type: 'relationship',
      relationTo: 'bom-files',
      hasMany: true,
      admin: { description: L('由多份 BOM 合并或从既有 BOM 拆分而来时记录来源', 'Populated when merged from multiple BOMs or split from an existing BOM') },
    },
  ],
  hooks: {
    beforeChange: [guardReviewQueueFields, syncBomProjectOnCreate],
    beforeDelete: [requireNoDependents([
      { collection: 'bom-rows', field: 'bomFile', label: DEPENDENT_LABELS.bomRows },
      // 别的 BOM 的行引用它作子 BOM（多级 BOM，清单第 164 节）：关系列在数据库层是删目标即置空，不拦的话引用会被悄悄清掉
      { collection: 'bom-rows', field: 'subBom', label: DEPENDENT_LABELS.subBomRows },
      { collection: 'bom-status-transitions', field: 'bomFile', label: DEPENDENT_LABELS.bomStatusTransitions },
      { collection: 'matching-runs', field: 'bomFile', label: DEPENDENT_LABELS.matchingRuns },
      // 报过价的 BOM 不能删（阶段 9）：报价单是发给客户的依据，要留着它的来源
      { collection: 'quotations', field: 'bomFile', label: DEPENDENT_LABELS.quotations },
      { collection: 'bom-row-comments', field: 'bomFile', label: DEPENDENT_LABELS.rowComments },
    ])],
  },
}
