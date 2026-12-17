import { APIError } from 'payload'
import type { CollectionBeforeValidateHook, CollectionConfig, PayloadRequest } from 'payload'

import { translatorOf } from '@/i18n/language'
import { statusField } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { allow, scoped } from '@/lib/access/policy'

import { L, N, labelText } from '@/lib/payload/labels'
import type { AdminLabel } from '@/lib/payload/labels'

import { prepareCustomer } from '../services/customerCode'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

// 校验客户偏好的导出模板 / 匹配方案：存在、未归档，且属于当前客户或为全局（防止把甲客户的专属方案挂给乙客户）
const validateCustomerPreferences: CollectionBeforeValidateHook = async ({ data, originalDoc, req }) => {
  if (!data) return data
  const next = data as Record<string, unknown>
  const selfId = String((originalDoc as { id?: unknown } | undefined)?.id ?? '')
  const checks: Array<{ field: 'preferredExportTemplate' | 'preferredMatchingProfile'; collection: 'bom-export-templates' | 'matching-profiles'; label: AdminLabel }> = [
    { field: 'preferredExportTemplate', collection: 'bom-export-templates', label: L('首选导出模板', 'Preferred export template') },
    { field: 'preferredMatchingProfile', collection: 'matching-profiles', label: L('首选匹配方案', 'Preferred matching profile') },
  ]
  // 原因按后台界面的语言取词，点名的字段也按同一种语言换成后台字段叫法表里的写法（2026-12-11 之前是写死的中文）。
  // 经应用自己的路由调用时这里拿到的是中文，路由那一层再按请求的语言查表（i18n/apiMessages.ts 的 patterns）
  const t = translatorOf(req)
  for (const check of checks) {
    if (!(check.field in next)) continue
    const targetId = relationId(next[check.field])
    if (!targetId) continue
    const target = (await req.payload.findByID({
      collection: check.collection,
      id: targetId,
      depth: 0,
      overrideAccess: true,
      disableErrors: true,
      req,
    })) as Record<string, unknown> | null
    const name = labelText(check.label, req.i18n?.language)
    if (!target) throw new APIError(t('adm.customer.reason.preferenceMissing', { name }), 422)
    if (target.status === 'archived') throw new APIError(t('adm.customer.reason.preferenceArchived', { name }), 422)
    const owner = relationId(target.customer)
    if (owner && (!selfId || owner !== selfId)) {
      throw new APIError(t('adm.customer.reason.preferenceOtherCustomer', { name }), 422)
    }
  }
  return data
}

export const Customers: CollectionConfig = {
  slug: 'customers',
  labels: N('客户', 'Customer', 'Customers'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['name', 'code', 'status', 'updatedAt'],
    listSearchableFields: ['name', 'code', 'contactInfo'],
    useAsTitle: 'name',
    group: L('主数据', 'Master data'),
  },
  access: {
    create: allow('customers.write'),
    // 数据范围受限的角色只能读到自己客户范围内的客户（上传 BOM 时的客户下拉、各页的客户筛选）
    read: scoped('customers.read', { customer: 'id' }),
    update: allow('customers.write'),
    delete: allow('customers.write'),
  },
  fields: [
    { name: 'name', label: L('客户名称', 'Customer name'), type: 'text', required: true, index: true },
    {
      name: 'code',
      label: L('客户编码', 'Customer code'),
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        description: L('留空则按名称生成：英文名取大写，中文名生成 CUST- 加四位随机码', 'Leave empty to derive it from the name: an English name in upper case, a Chinese name as CUST- plus four random characters'),
      },
    },
    {
      name: 'aliases',
      label: L('客户别名', 'Customer aliases'),
      type: 'array',
      // 数组字段的「添加 X」按钮用的是单复数标签；不显式给出时 Payload 会按字段名 aliases 推出英文的 Alias
      labels: { singular: L('别名', 'Alias'), plural: L('客户别名', 'Customer aliases') },
      fields: [{ name: 'value', label: L('别名', 'Alias'), type: 'text', required: true }],
    },
    statusField(
      [
        { label: L('启用', 'Active'), value: 'active' },
        { label: L('停用', 'Inactive'), value: 'inactive' },
      ],
      'active',
    ),
    { name: 'contactInfo', label: L('联系方式', 'Contact'), type: 'json' },
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
    {
      name: 'reviewSlaHours',
      label: L('复核时限（小时）', 'Review time limit (hours)'),
      type: 'number',
      admin: {
        description: L(
          'BOM 匹配完成后，按这个小时数算出复核的截止时间；留空表示不限时',
          'After matching finishes, the review due date is now plus this many hours; leave empty for no time limit',
        ),
      },
      validate: (value: number | null | undefined, options: { req?: PayloadRequest } | undefined) =>
        value === undefined || value === null || Number(value) > 0 ? true : translatorOf(options?.req)('adm.customer.reason.reviewSla'),
    },
    // 四眼审批（平台蓝图 9.4、阶段 3-5）：勾上之后，这个客户的 BOM 复核完成后要由另一个没参与复核、有「复核：四眼审批」
    // 权限点的人审批通过，才能生成导出、下载转化结果。审批的状态与经过记在 BOM 上，只经 review 模块的服务写入
    {
      name: 'reviewApprovalRequired',
      label: L('交付前需第二人审批', 'Second-person approval before delivery'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          '勾上之后，这个客户的 BOM 复核完成后要申请审批，由另一位没有参与复核的人通过才能导出转化结果',
          'When checked, a BOM of this customer needs an approval by someone who did not review it before its conversion results can be exported',
        ),
      },
    },
    // 客户偏好（蓝图 4.4、阶段 5 N5-01）：交付模板、匹配方案、替代料策略与优选品牌。
    // 优先级：单次转化显式指定 / 转化方案指定 > 客户偏好 > 客户默认 > 全局默认 > 系统默认
    {
      name: 'preferredExportTemplate',
      label: L('首选导出模板', 'Preferred export template'),
      type: 'relationship',
      relationTo: 'bom-export-templates',
      index: true,
      admin: {
        description: L(
          '未显式指定导出模板时优先采用该模板（需未归档，且属于本客户或为全局模板）',
          'Used when no export template is explicitly chosen (must be active and global or belong to this customer)',
        ),
      },
    },
    {
      name: 'preferredMatchingProfile',
      label: L('首选匹配方案', 'Preferred matching profile'),
      type: 'relationship',
      relationTo: 'matching-profiles',
      index: true,
      admin: {
        description: L(
          '未显式指定匹配方案时优先采用该方案（需未归档，且属于本客户或为全局方案）',
          'Used when no matching profile is explicitly chosen (must be active and global or belong to this customer)',
        ),
      },
    },
    {
      name: 'substitutePolicy',
      label: L('替代料策略', 'Substitute policy'),
      type: 'select',
      defaultValue: 'allow',
      options: [
        { label: L('允许替代料（默认）', 'Allow substitutes (default)'), value: 'allow' },
        { label: L('替代料需重点复核', 'Substitutes require review attention'), value: 'require_approval' },
        { label: L('严格按原厂料号（只按真值表与原厂料号）', 'Strict manufacturer PN (truth table and manufacturer PN only)'), value: 'strict_pn' },
      ],
      admin: {
        description: L(
          '「允许替代料」：照常推荐替代料。「替代料需重点复核」：复核台里确认替代料必须写明核验依据，批量确认没写依据的替代料行留给人工逐行确认。「严格按原厂料号」：匹配只认真值表与原厂料号（精确与别名），参数匹配、档位回退、描述关键词与料号模糊匹配都关掉。',
          'Allow substitutes: substitutes are recommended as usual. Substitutes require review attention: in the review workbench, confirming a substitute needs a written reason, and batch confirmations without one leave the substitute rows for row-by-row review. Strict manufacturer PN: matching goes by the truth table and the manufacturer PN (exact and alias) only; parameter match, gear fallback, descriptor keywords and fuzzy PN matching are all switched off.',
        ),
      },
    },
    {
      name: 'preferredManufacturers',
      label: L('优选品牌', 'Preferred brands'),
      type: 'array',
      labels: { singular: L('优选品牌', 'Preferred brand'), plural: L('优选品牌', 'Preferred brands') },
      fields: [{ name: 'value', label: L('品牌 / 制造商', 'Brand / manufacturer'), type: 'text', required: true }],
      admin: {
        description: L(
          '当本次所用的匹配方案未显式配置优选制造商时，自动沿用这里的品牌列表为候选加分',
          'Applied as preferred-manufacturer bonus when the active matching profile does not specify its own list',
        ),
      },
    },
  ],
  hooks: {
    beforeValidate: [prepareCustomer, validateCustomerPreferences],
    beforeDelete: [requireNoDependents([
      { collection: 'bom-files', field: 'customer', label: DEPENDENT_LABELS.bom },
      { collection: 'matching-runs', field: 'customer', label: DEPENDENT_LABELS.matchingRuns },
      { collection: 'projects', field: 'customer', label: DEPENDENT_LABELS.projects },
      // 有报价单或商务条款的客户不能删（阶段 9）
      { collection: 'quotations', field: 'customer', label: DEPENDENT_LABELS.quotations },
      { collection: 'quotation-profiles', field: 'customer', label: DEPENDENT_LABELS.quotationProfiles },
    ])],
    afterChange: [auditAfterChange('master-data', 'customers')],
    afterDelete: [auditAfterDelete('master-data', 'customers')],
  },
}
