import { APIError } from 'payload'
import type { CollectionBeforeValidateHook, CollectionConfig } from 'payload'

import { allow, scoped } from '@/lib/access/policy'
import { translatorOf } from '@/i18n/language'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { L, N, statusField } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '@/modules/platform'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

// 项目编码缺省时的生成规则：ASCII 名称取大写并保留字母数字连字符；中文或过短则生成 PRJ- 加四位随机码
export const deriveProjectCode = (name: string): string => {
  const cleaned = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (cleaned.length >= 2) return cleaned
  return `PRJ-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

// 保存前钩子：修剪名称与编码、缺省自动派生编码、保证同一客户下项目编码不区分大小写唯一
const prepareProject: CollectionBeforeValidateHook = async ({ data, operation, originalDoc, req }) => {
  if (!data) return data
  const next = data as Record<string, unknown>
  const prev = (originalDoc || {}) as Record<string, unknown>
  const name = typeof next.name === 'string' ? next.name.trim() : String(prev.name ?? '').trim()
  if (typeof next.name === 'string') next.name = name

  const customerId = relationId(next.customer !== undefined ? next.customer : prev.customer)
  let code = typeof next.code === 'string' ? next.code.trim() : String(prev.code ?? '').trim()

  if (!code && name) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = attempt === 0 ? deriveProjectCode(name) : `${deriveProjectCode(name).slice(0, 26)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
      if (!customerId) {
        code = candidate
        break
      }
      const existing = await req.payload.find({
        collection: 'projects',
        where: { and: [{ customer: { equals: customerId } }, { code: { like: candidate } }] },
        limit: 20,
        depth: 0,
        overrideAccess: true,
        req,
      })
      const taken = existing.docs.some((doc) => String(doc.code ?? '').toLowerCase() === candidate.toLowerCase())
      if (!taken) {
        code = candidate
        break
      }
    }
  }
  if (code) next.code = code

  if (customerId && code) {
    const existing = await req.payload.find({
      collection: 'projects',
      where: { and: [{ customer: { equals: customerId } }, { code: { like: code } }] },
      limit: 50,
      depth: 0,
      overrideAccess: true,
      req,
    })
    const selfId = operation === 'update' ? String(prev.id ?? '') : ''
    const clash = existing.docs.find(
      (doc) => String(doc.id) !== selfId && String(doc.code ?? '').toLowerCase() === code.toLowerCase(),
    )
    if (clash) {
      // 原因按后台界面的语言取词（2026-12-11 之前是写死的中文）；经应用自己的路由时路由那一层再按请求的语言查表
      throw new APIError(translatorOf(req)('adm.projects.reason.codeExists', { code: String(clash.code ?? '') }), 422)
    }
  }

  return data
}

// 项目 / 机型（蓝图 4.2、阶段 5 N5-01）：把同一客户同一机型下的多份 BOM 串成一条主线，
// 替代 BOM 上单纯的文本标签（bom-files 保留 projectName 作兼容冗余，选定项目时自动同步）
export const Projects: CollectionConfig = {
  slug: 'projects',
  labels: N('项目', 'Project', 'Projects'),
  defaultSort: '-updatedAt',
  admin: {
    defaultColumns: ['name', 'code', 'customer', 'status', 'updatedAt'],
    listSearchableFields: ['name', 'code', 'notes'],
    useAsTitle: 'name',
    group: L('主数据', 'Master data'),
  },
  access: {
    create: allow('customers.write'),
    read: scoped('customers.read', { customer: 'customer' }),
    update: allow('customers.write'),
    delete: allow('customers.write'),
  },
  fields: [
    { name: 'name', label: L('项目名称', 'Project name'), type: 'text', required: true, index: true },
    {
      name: 'code',
      label: L('项目编码', 'Project code'),
      type: 'text',
      required: true,
      index: true,
      admin: {
        description: L(
          '同一客户下唯一；留空时按项目名称自动生成',
          'Unique within the customer; derived from the project name when left empty',
        ),
      },
    },
    { name: 'customer', label: L('所属客户', 'Customer'), type: 'relationship', relationTo: 'customers', required: true, index: true },
    statusField(
      [
        { label: L('进行中', 'Active'), value: 'active' },
        { label: L('已暂停', 'On hold'), value: 'on_hold' },
        { label: L('已归档', 'Archived'), value: 'archived' },
      ],
      'active',
    ),
    { name: 'notes', label: L('备注', 'Notes'), type: 'textarea' },
  ],
  hooks: {
    beforeValidate: [prepareProject],
    beforeDelete: [requireNoDependents([{ collection: 'bom-files', field: 'project', label: DEPENDENT_LABELS.bom }])],
    afterChange: [auditAfterChange('master-data', 'projects')],
    afterDelete: [auditAfterDelete('master-data', 'projects')],
  },
}
