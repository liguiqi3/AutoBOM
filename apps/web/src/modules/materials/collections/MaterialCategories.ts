import { APIError, type CollectionConfig } from 'payload'
import { detectCategoryCycle, normalizeCategoryTemplate } from '@autobom/core'

import { allow } from '@/lib/access/policy'
import { translatorOf } from '@/i18n/language'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { L, N } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '@/modules/platform'

// 物料类目树与参数模板（平台蓝图 4.3 / N7-01）：
// 支持多级父类目继承（beforeValidate 拦截成环）与按类目定义参数名、类型、单位与是否必填
export const MaterialCategories: CollectionConfig = {
  slug: 'material-categories',
  labels: N('物料类目', 'Material category', 'Material Categories'),
  defaultSort: 'sortOrder',
  admin: {
    listSearchableFields: ['code', 'name'],
    useAsTitle: 'name',
    group: L('主数据', 'Master data'),
    defaultColumns: ['code', 'name', 'parent', 'sortOrder', 'isActive'],
  },
  access: {
    create: allow('materials.write'),
    read: allow('materials.read'),
    update: allow('materials.write'),
    delete: allow('materials.write'),
  },
  fields: [
    { name: 'code', label: L('类目编码', 'Category code'), type: 'text', required: true, unique: true, index: true },
    { name: 'name', label: L('类目名称', 'Category name'), type: 'text', required: true, index: true },
    {
      name: 'parent',
      label: L('上级类目', 'Parent category'),
      type: 'relationship',
      relationTo: 'material-categories',
      index: true,
    },
    { name: 'description', label: L('说明', 'Description'), type: 'textarea' },
    {
      name: 'parameterTemplate',
      label: L('参数模板', 'Parameter template'),
      type: 'json',
      admin: {
        description: L(
          'JSON 数组：每项含 key、label、dataType（string/number/enum/boolean）、unit、required、enumValues',
          'JSON array of { key, label, dataType, unit, required, enumValues }',
        ),
      },
    },
    { name: 'sortOrder', label: L('排序', 'Sort order'), type: 'number', defaultValue: 0, index: true },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
  ],
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        if (!data) return data
        if (data.parameterTemplate !== undefined) {
          data.parameterTemplate = normalizeCategoryTemplate(data.parameterTemplate)
        }
        const rawParent = data.parent
        const parentId =
          typeof rawParent === 'string'
            ? rawParent
            : rawParent && typeof rawParent === 'object' && 'id' in rawParent
              ? String((rawParent as { id: unknown }).id)
              : null
        const selfId = originalDoc?.id ? String(originalDoc.id) : ''
        if (selfId && parentId) {
          const all = await req.payload.find({
            collection: 'material-categories',
            limit: 1000,
            depth: 0,
            overrideAccess: true,
            req,
          })
          const nodes = all.docs.map((doc) => ({
            id: String(doc.id),
            parentId: doc.parent ? (typeof doc.parent === 'string' ? doc.parent : String(doc.parent.id)) : null,
          }))
          if (detectCategoryCycle(nodes, selfId, parentId)) {
            // 原因按后台界面的语言取词（2026-12-11 之前是写死的中文）；经应用自己的路由时路由那一层再按请求的语言查表
            throw new APIError(translatorOf(req)('adm.materialCategories.reason.cycle'), 422)
          }
        }
        return data
      },
    ],
    beforeDelete: [
      requireNoDependents([
        { collection: 'material-categories', field: 'parent', label: DEPENDENT_LABELS.childCategories },
        { collection: 'materials', field: 'categoryNode', label: DEPENDENT_LABELS.materials },
      ]),
    ],
    afterChange: [auditAfterChange('materials', 'material-categories')],
    afterDelete: [auditAfterDelete('materials', 'material-categories')],
  },
}
