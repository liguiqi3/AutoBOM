import { type DataScope, PERMISSIONS, type Permission } from '@/lib/access/permissions'

// 内置的四个角色是预置数据（平台蓝图 3.8）：由迁移写入，之后管理员可以在后台调整或新增角色。
// 这里的权限集与迁移前写死在代码里的角色判断一一对应，是「权限矩阵」的初始版本：
//   系统管理员  全部权限，看全部数据（这个角色始终拥有全部权限，见 lib/access/policy.ts）
//   物料工程师  除「用户」「角色」的管理与规则版本流转之外的全部，看全部数据
//   只读审计员  各处的查看权限，不写任何业务数据，看全部数据
//   普通用户    上传转化、自己客户范围内的查看与操作、个人规则
// 清单写死而不是「全部减去几个」：以后新增权限点时要在这里逐个决定哪些角色默认拥有
// 成本与报价（阶段 9）：价格与报价的权限默认只给管理员、物料工程师（全部）与审计员（只读）；普通用户看不到成本
export type BuiltinRoleDefinition = {
  code: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  permissions: Permission[]
  dataScope: DataScope
}

export const BUILT_IN_ROLES: BuiltinRoleDefinition[] = [
  {
    code: 'admin',
    name: '系统管理员',
    nameEn: 'System Administrator',
    description: '全部权限。这个角色始终拥有全部权限，不能被删改',
    descriptionEn: 'Every permission. This role always has every permission and cannot be weakened',
    permissions: [...PERMISSIONS],
    dataScope: 'all',
  },
  {
    code: 'engineer',
    name: '物料工程师',
    nameEn: 'Material Engineer',
    description: '维护规则、执行数据导入、处理导入任务，管理客户、物料与物料库；不管账号与角色',
    descriptionEn: 'Maintains rules, runs data imports, handles import jobs, manages customers, materials and material libraries; no account or role management',
    permissions: [
      'admin.access',
      'roles.read',
      'rules.read',
      'rules.write',
      'rules.personal',
      'jobs.read',
      'jobs.retry',
      'jobs.rollback',
      'jobs.import',
      'files.read',
      'audit.read',
      'data.maintain',
      'bom.import',
      'bom.read',
      'bom.review',
      'bom.reparse',
      'bom.export',
      'bom.lifecycle',
      // BOM焊接（清单第 194 节）：照 bom.read / bom.import 的口径给
      'solder.read',
      'solder.upload',
      'runs.rerun',
      'review.claim',
      'review.assign',
      'review.triage',
      'review.note',
      'review.approve',
      'exports.read',
      'customers.read',
      'customers.write',
      'materials.read',
      'materials.write',
      // 物料库（清单第 205 节）：工程师照 materials.write 的口径也有自建库
      'libraries.own',
      'prices.read',
      'prices.manage',
      'quotes.read',
      'quotes.create',
      'quotes.issue',
      // 加工费规则库（清单第 197 节）：工程师建草稿、上调、发布与映射（照 prices.* 的给法）
      'fees.read',
      'fees.manage',
    ],
    dataScope: 'all',
  },
  {
    code: 'auditor',
    name: '只读审计员',
    nameEn: 'Read-only Auditor',
    description: '查看规则、导入任务与审计日志，不写任何业务数据',
    descriptionEn: 'Views rules, import jobs and the audit log; never writes business data',
    permissions: [
      'admin.access',
      'roles.read',
      'rules.read',
      'jobs.read',
      'files.read',
      'audit.read',
      'bom.read',
      // BOM焊接：审计员照 bom.read 的口径只给查看，不给上传与删除
      'solder.read',
      'customers.read',
      'materials.read',
      'prices.read',
      'quotes.read',
      // 加工费规则库与映射只读（照 prices.read 的给法）
      'fees.read',
    ],
    dataScope: 'all',
  },
  {
    code: 'user',
    name: '普通用户',
    nameEn: 'User',
    description: '上传 BOM 发起转化，在自己的客户范围内查看、确认、导出，维护个人规则与自己的物料库；不进后台',
    descriptionEn: 'Uploads BOMs for conversion; views, reviews and exports within the assigned customers; keeps personal rules and own material libraries; no admin panel',
    permissions: [
      'rules.personal',
      'jobs.read',
      'bom.import',
      'bom.read',
      // BOM焊接：普通用户照 bom.import / bom.read 的口径给
      'solder.read',
      'solder.upload',
      'bom.review',
      'bom.reparse',
      'bom.export',
      'runs.rerun',
      'review.claim',
      'customers.read',
      'materials.read',
      // 物料库（清单第 205 节）：普通用户可以建自己的物料库、导入自己的物料数据、匹配时选用（系统库只读）
      'libraries.own',
    ],
    dataScope: 'customers',
  },
]
