import type { CollectionConfig, Where } from 'payload'

import { accessibleCustomerIds, can, seesEverything, type Actor } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 对比记录与取舍（清单第 191 节，蓝图阶段 10）谁能看：有「BOM：查看」权限点的人按数据范围看。
// 范围是「全部」的都看得到；按客户的看得到自己客户名下的；两个上传文件的对比记录没有客户，
// 只有建立记录的人自己看得到（范围是「全部」的人例外）。服务里按单条记录判断时用 canSeeCompareRecord，
// 集合的读取访问用 compareRecordAccess，两处是同一条规则
export type CompareRecordRef = { customer?: unknown; createdBy?: unknown }

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

export const canSeeCompareRecord = (user: Actor, record: CompareRecordRef): boolean => {
  if (!user || !can(user, 'bom.read')) return false
  if (seesEverything(user)) return true
  const customerId = relationId(record.customer)
  if (customerId && accessibleCustomerIds(user).includes(customerId)) return true
  return user.id !== undefined && relationId(record.createdBy) === String(user.id)
}

export const compareRecordAccess = ({ req }: { req: { user?: Actor } }): Where | boolean => {
  const user = req.user
  if (!user || !can(user, 'bom.read')) return false
  if (seesEverything(user)) return true
  const clauses: Where[] = []
  if (user.id !== undefined) clauses.push({ createdBy: { equals: user.id } })
  const customers = accessibleCustomerIds(user)
  if (customers.length > 0) clauses.push({ customer: { in: customers } })
  if (clauses.length === 0) return false
  return clauses.length === 1 ? clauses[0] : { or: clauses }
}

// 对比记录（清单第 191 节）：每次做过取舍的对比一条——两个版本的换版对比、一份 BOM 的转换前后、两个上传的文件。
// 记下两边的输入、当时的汇总与应定的行；逐行的取舍在 compare-decisions 里，只追加。写入经 modules/bom/services/compareSessions.ts
// 统一校验权限与客户范围，REST 与后台表单只读
export const CompareSessions: CollectionConfig = {
  slug: 'compare-sessions',
  labels: N('对比记录', 'Compare record', 'Compare records'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'title',
    group: L('转化', 'Conversion'),
    listSearchableFields: ['title'],
    defaultColumns: ['title', 'kind', 'status', 'customer', 'toDecide', 'decided', 'createdBy', 'createdAt'],
  },
  access: {
    read: compareRecordAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'title', label: L('标题', 'Title'), type: 'text', required: true },
    {
      name: 'kind',
      label: L('对比类型', 'Compare kind'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('换版对比', 'Version compare'), value: 'version' },
        { label: L('转换对比', 'Conversion compare'), value: 'conversion' },
        { label: L('两个文件', 'Two files'), value: 'files' },
      ],
    },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      required: true,
      defaultValue: 'open',
      index: true,
      admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
      options: [
        { label: L('进行中', 'Open'), value: 'open' },
        { label: L('已定稿', 'Finalized'), value: 'finalized' },
      ],
    },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    { name: 'baseBom', label: L('基准版本', 'Base version'), type: 'relationship', relationTo: 'bom-files', index: true },
    { name: 'targetBom', label: L('目标版本', 'Target version'), type: 'relationship', relationTo: 'bom-files', index: true },
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', index: true },
    { name: 'leftFile', label: L('左侧文件', 'Left file'), type: 'relationship', relationTo: 'stored-files' },
    { name: 'rightFile', label: L('右侧文件', 'Right file'), type: 'relationship', relationTo: 'stored-files' },
    { name: 'snapshot', label: L('对比结果', 'Compare result'), type: 'json' },
    { name: 'toDecide', label: L('应定的处数', 'To decide'), type: 'number', defaultValue: 0 },
    { name: 'decided', label: L('已定的处数', 'Decided'), type: 'number', defaultValue: 0 },
    { name: 'createdBy', label: L('建立人', 'Created by'), type: 'relationship', relationTo: 'users', required: true, index: true },
    { name: 'finalizedBy', label: L('定稿人', 'Finalized by'), type: 'relationship', relationTo: 'users' },
    { name: 'finalizedAt', label: L('定稿时间', 'Finalized at'), type: 'date', index: true },
    { name: 'note', label: L('备注', 'Notes'), type: 'textarea' },
  ],
}
