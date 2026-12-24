import { APIError } from 'payload'
import type { Access, CollectionConfig, Where } from 'payload'

import { allow, can, seesEverything } from '@/lib/access/policy'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { L, N } from '@/lib/payload/labels'
import { auditAfterChange, auditAfterDelete } from '@/modules/platform'

import { LIBRARY_NAME_DUPLICATE, LIBRARY_OWNER_IMMUTABLE, canDeleteLibrary, canManageLibrary, libraryScopeOf } from '../services/libraries'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

// 物料库（清单第 205 节）：物料主数据的归属单位。物料、参数、别名都带着 library，一次匹配只在一个库里找候选。
//   系统库    kind=system，没有归属人，平台自带：有「物料：查看」的账号都读得到，数据范围是「全部」的角色维护它
//   私有库    kind=private，owner 是建立人：只有建立人、以及数据范围是「全部」的角色看得到
// 建库走工作台「我的物料库」与物料模块的服务（services/libraries.ts），后台里只用来查看与由维护人改名
// 改名与删除的判定：建立人自己（要有「物料库：自建维护」），或者数据范围是「全部」的「物料：维护」
const canChange = (mode: 'manage' | 'delete'): Access => async ({ req, id }) => {
  const user = req.user
  if (!user) return false
  if (can(user, 'materials.write') && seesEverything(user)) return true
  if (id === undefined) return false
  const library = await req.payload.findByID({ collection: 'material-libraries', id, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)
  if (!library) return false
  const scope = await libraryScopeOf(req.payload, user, req.context)
  const target = library as { id: unknown; kind?: unknown; owner?: unknown }
  return mode === 'delete' ? canDeleteLibrary(user, scope, target) : canManageLibrary(user, scope, target)
}

export const MaterialLibraries: CollectionConfig = {
  slug: 'material-libraries',
  labels: N('物料库', 'Material library', 'Material libraries'),
  defaultSort: '-updatedAt',
  admin: {
    useAsTitle: 'name',
    group: L('主数据', 'Master data'),
    defaultColumns: ['name', 'kind', 'owner', 'revision', 'materialCount', 'updatedAt'],
    // 修订号、物料数、内容哈希与最近一次导入由导入与删除服务写入，不在表单里手改
    description: L('物料主数据的归属单位：系统库由平台维护，私有库属于建立它的账号。物料数与修订号随导入更新，不在这里修改。', 'The unit that material master data belongs to: the system library is maintained by the platform, private libraries belong to the account that created them. The material count and revision change with imports and are not edited here.'),
  },
  // 同一个人的私有库不同名：系统库没有归属人，不受这一条约束（空值互不相等）
  indexes: [{ fields: ['owner', 'name'], unique: true }],
  access: {
    create: allow('libraries.own'),
    // 读得到系统库、自己的私有库与共享给自己的库；数据范围是「全部」的角色读得到所有库
    read: async ({ req }): Promise<Where | boolean> => {
      const user = req.user
      if (!user) return false
      if (!can(user, 'libraries.own') && !can(user, 'materials.read')) return false
      const scope = await libraryScopeOf(req.payload, user, req.context)
      if (scope.seesAll) return true
      return scope.readableIds.length > 0 ? { id: { in: scope.readableIds } } : false
    },
    // 改名与改说明（manage）：建立人、共享为 manager 的成员、或有「物料：维护」且范围是「全部」的角色；
    // 删除（delete）：只有建立人或范围是「全部」的「物料：维护」（manager 成员不能删库）
    update: canChange('manage'),
    delete: canChange('delete'),
  },
  fields: [
    { name: 'name', label: L('名称', 'Name'), type: 'text', required: true, index: true },
    { name: 'description', label: L('说明', 'Description'), type: 'textarea' },
    { name: 'owner', label: L('建立人', 'Library owner'), type: 'relationship', relationTo: 'users', index: true },
    {
      name: 'kind',
      label: L('类型', 'Kind'),
      type: 'select',
      required: true,
      defaultValue: 'private',
      index: true,
      options: [
        { label: L('系统库', 'System library'), value: 'system' },
        { label: L('私有库', 'Private library'), value: 'private' },
      ],
    },
    {
      // 修订号：每成功导入一次加一。匹配运行记下当时用的是哪个库的第几版，事后查得到这次匹配对着的是哪一份物料数据
      name: 'revision',
      label: L('修订号', 'Revision'),
      type: 'number',
      defaultValue: 1,
      admin: { readOnly: true },
    },
    {
      name: 'materialCount',
      label: L('物料数', 'Material count'),
      type: 'number',
      defaultValue: 0,
      admin: { readOnly: true },
    },
    {
      // 最近一次成功导入的文件哈希：同一个文件重复导入时任务层按它判断
      name: 'contentHash',
      label: L('最近导入的文件哈希', 'Last imported file hash'),
      type: 'text',
      admin: { readOnly: true },
    },
    {
      name: 'lastImportJob',
      label: L('最近一次导入', 'Last import job'),
      type: 'relationship',
      relationTo: 'import-jobs',
      admin: { readOnly: true },
    },
  ],
  hooks: {
    beforeValidate: [
      ({ data, operation }) => {
        if (!data || operation !== 'create') return data
        data.revision ??= 1
        data.materialCount ??= 0
        return data
      },
    ],
    beforeChange: [
      // 归属与类型不交给请求决定：只有系统路径（迁移之后的兜底创建，context.systemLibrary）能建系统库；
      // 其余一律是建立人的私有库。修订号、物料数、哈希与最近导入只由服务写入（services/libraries.ts 带 context.libraryService）
      async ({ data, operation, req, originalDoc, context }) => {
        if (!data) return data
        const flags = context as { systemLibrary?: unknown; libraryService?: unknown } | undefined
        if (operation === 'create') {
          if (flags?.systemLibrary !== true) {
            data.kind = 'private'
            data.owner ??= req.user?.id
          }
          // 直接经集合新建（不经服务）时同名的核对：不然撞的是唯一索引，回给调用方的是一句看不懂的字段校验
          if (flags?.libraryService !== true && flags?.systemLibrary !== true && data.name) {
            const duplicate = await req.payload.find({
              collection: 'material-libraries',
              where: { and: [{ owner: { equals: data.owner } }, { name: { equals: data.name } }] },
              depth: 0,
              limit: 1,
              overrideAccess: true,
            })
            if (duplicate.docs.length > 0) throw new APIError(LIBRARY_NAME_DUPLICATE, 422)
          }
          return data
        }
        if (originalDoc) {
          // 类型与归属谁都不能改（改归属等于把库里的物料送给别的账号，系统库更不能变成谁的私有库）：提交了不同的值就明说。
          // 之后按原值写回，不能把字段删掉：必填字段的校验排在集合的变更钩子之后，删掉就成了「没填」
          if (flags?.systemLibrary !== true && flags?.libraryService !== true) {
            const ownerChanged = Object.prototype.hasOwnProperty.call(data, 'owner') && relationId(data.owner) !== relationId(originalDoc.owner)
            const kindChanged = Object.prototype.hasOwnProperty.call(data, 'kind') && data.kind !== originalDoc.kind
            if (ownerChanged || kindChanged) throw new APIError(LIBRARY_OWNER_IMMUTABLE, 403)
          }
          data.kind = originalDoc.kind
          data.owner = originalDoc.owner ?? null
        }
        if (flags?.systemLibrary !== true && flags?.libraryService !== true) {
          delete data.revision
          delete data.materialCount
          delete data.contentHash
          delete data.lastImportJob
        }
        return data
      },
    ],
    beforeDelete: [
      // 系统库不能删。私有库要经服务删（services/libraries.ts 的 deleteLibrary：先核对有没有被匹配候选、复核结论引用，
      // 再清物料），直接删一个还有物料的库在这里挡下
      async (args) => {
        if (args.context.libraryDelete === true) return
        const library = (await args.req.payload.findByID({ collection: 'material-libraries', id: args.id, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as { kind?: string } | null
        if (library?.kind === 'system') {
          throw new APIError('系统物料库不能删除。', 422)
        }
        return requireNoDependents([{ collection: 'materials', field: 'library', label: DEPENDENT_LABELS.materials }])(args)
      },
    ],
    afterChange: [auditAfterChange('materials', 'material-libraries')],
    afterDelete: [auditAfterDelete('materials', 'material-libraries')],
  },
}
