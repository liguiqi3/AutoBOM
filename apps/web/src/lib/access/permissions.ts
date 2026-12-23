import { L } from '@/lib/payload/labels'

// 权限点全集：<域>.<动作>。这里是唯一来源（平台蓝图 3.8）：角色的权限勾选、集合的访问控制、路由与页面守卫
// 都从这一份取，类型即文档。新增一条的做法：在下表加一行，更新内置角色的权限集（modules/identity/services/builtInRoles.ts），
// 再给它配允许与拒绝各一条集成用例（tests/int/permissions.int.spec.ts）
export type PermissionEntry = { label: ReturnType<typeof L>; description: ReturnType<typeof L> }

const entry = (zh: string, en: string, descriptionZh: string, descriptionEn: string): PermissionEntry => ({
  label: L(zh, en),
  description: L(descriptionZh, descriptionEn),
})

export const permissionCatalog = {
  'admin.access': entry('进入后台', 'Open the admin panel', '打开 Payload 后台，以及工作台里的管理页面', 'Open the Payload admin panel and the admin pages of the workbench'),
  'users.read': entry('用户：查看', 'Users: view', '列出与查看账号', 'List and view accounts'),
  'users.manage': entry(
    '用户：管理',
    'Users: manage',
    '新建账号；修改别人的角色、账号状态与客户范围',
    'Create accounts; change the role, status and customer scope of other accounts',
  ),
  'roles.read': entry('角色：查看', 'Roles: view', '查看角色、权限点与数据范围', 'View roles, their permissions and data scope'),
  'roles.manage': entry('角色：管理', 'Roles: manage', '新建角色；调整角色的权限点与数据范围', 'Create roles; change the permissions and data scope of a role'),
  'sso.manage': entry(
    '企业登录：管理',
    'Enterprise SSO: manage',
    '配置企业登录的提供方（OIDC / OAuth 2 / OAuth 1.0a）：端点、字段映射、密钥与启用开关',
    'Configure enterprise sign-in providers (OIDC / OAuth 2 / OAuth 1.0a): endpoints, claim mapping, secrets and the enabled switch',
  ),
  'rules.read': entry(
    '规则：查看',
    'Rules: view',
    '查看真值表、算子库与规则版本',
    'View truth tables, the operator library and rule versions',
  ),
  'rules.write': entry(
    '规则：维护',
    'Rules: edit',
    '在草稿版本里维护真值条目、算子与规则，改草稿的版本号与描述',
    'Edit truth entries, operators and rules inside draft versions; change the code and description of a draft',
  ),
  'rules.publish': entry(
    '规则版本：复制合并、发布、归档',
    'Rule versions: copy, merge, publish, archive',
    '由既有版本复制或合并出新草稿，发布与归档规则版本，发起与查看发布前仿真',
    'Copy or merge existing versions into a new draft; publish and archive rule versions; run and view pre-publish simulations',
  ),
  'rules.personal': entry('个人规则：维护自己的', 'Personal rules: edit own', '维护自己的个人正则规则', 'Edit one’s own personal regex rules'),
  'jobs.read': entry('导入任务：查看', 'Import jobs: view', '查看导入任务与任务详情', 'View import jobs and their details'),
  'jobs.retry': entry('导入任务：重试', 'Import jobs: retry', '重试失败或已取消的导入任务', 'Retry failed or cancelled import jobs'),
  'jobs.rollback': entry(
    '导入任务：回滚',
    'Import jobs: rollback',
    '撤销一次导入产生的数据（BOM 及其匹配记录，或导入生成的草稿规则版本）',
    'Undo the data an import produced (the BOM with its matching records, or the draft rule version it created)',
  ),
  'jobs.import': entry(
    '数据导入',
    'Data import',
    '导入规则、真值表与物料库',
    'Import rules, truth tables and the material library',
  ),
  'files.read': entry('文件库：查看', 'Stored files: view', '查看上传文件库与暂存记录', 'View stored files and staging records'),
  'audit.read': entry('审计日志：查看', 'Audit log: view', '查看审计日志', 'View the audit log'),
  'data.maintain': entry(
    '数据：维护',
    'Data: maintain',
    '修改或删除 BOM、BOM 行、匹配记录、导入配置、文件库与暂存记录，删除导入任务',
    'Update or delete BOMs, BOM rows, matching runs, import profiles, stored files and staging records; delete import jobs',
  ),
  'bom.import': entry('BOM：上传转化', 'BOM: upload and convert', '上传 BOM 并发起转化', 'Upload a BOM and start a conversion'),
  'bom.read': entry('BOM：查看', 'BOM: view', '查看 BOM、BOM 行与匹配记录', 'View BOMs, BOM rows and matching runs'),
  'bom.review': entry('BOM：人工确认', 'BOM: manual review', '对候选料做人工确认', 'Review candidates manually'),
  'bom.reparse': entry('BOM：重新解析', 'BOM: re-parse', '重新解析 BOM', 'Re-parse a BOM'),
  'bom.export': entry('BOM：导出', 'BOM: export', '导出转化结果', 'Export conversion results'),
  'bom.lifecycle': entry(
    'BOM：状态流转与冻结',
    'BOM: lifecycle & freeze',
    '将 BOM 标记已交付、撤回交付、归档、取消归档，以及冻结或解冻',
    'Mark BOMs as delivered, reopen delivery, archive or unarchive them, and freeze or unfreeze them',
  ),
  // BOM焊接（清单第 194 节）：焊接辅助视图的查看与上传是自己的两个权限点，不复用 bom.*——
  // 只做焊接不看 BOM 转化的账号（例如产线）与能上传板子的人分别授权
  'solder.read': entry('BOM焊接：查看', 'Solder view: view', '查看焊接板列表、板子明细、查看器数据与自己的焊接进度', 'View solder boards, board details, viewer data and your own soldering progress'),
  'solder.upload': entry(
    'BOM焊接：上传与删除',
    'Solder view: upload & delete',
    '上传贴装坐标、BOM 表、板框或 ibom 网页建焊接板，删除自己的焊接板',
    'Upload pick-and-place files, BOM tables, board outlines or ibom pages to create solder boards; delete your own solder boards',
  ),
  'runs.rerun': entry('匹配：重跑', 'Matching: re-run', '重新跑一次匹配', 'Run matching again'),
  'review.claim': entry('复核：领取', 'Review: claim', '把复核队列里的 BOM 领给自己，或释放回队列', 'Claim a BOM from the review queue for yourself, or release it back'),
  'review.assign': entry('复核：分派', 'Review: assign', '把复核队列里的 BOM 分派给别人', 'Assign a BOM in the review queue to someone else'),
  'review.triage': entry('复核：分诊', 'Review: triage', '设置复核的优先级、截止时间与项目', 'Set the priority, due date and project of a review'),
  'review.note': entry('复核：内部备注', 'Review: internal notes', '查看与添加复核的内部备注（对客户的提问不受此限）', 'View and add internal review notes (questions to the customer are not affected)'),
  'review.approve': entry(
    '复核：四眼审批',
    'Review: four-eyes approval',
    '审批或驳回别人复核完的 BOM；自己申请的、自己参与过复核的不能审批',
    'Approve or reject a BOM that someone else finished reviewing; not one you requested or reviewed yourself',
  ),
  'exports.read': entry('导出任务：查看', 'Export jobs: view', '查看导出任务的状态与结果', 'View the status and result of export jobs'),
  'customers.read': entry('客户：查看', 'Customers: view', '查看客户与客户的导入配置', 'View customers and their import profiles'),
  'customers.write': entry('客户：维护', 'Customers: edit', '新建与修改客户', 'Create and edit customers'),
  'materials.read': entry('物料：查看', 'Materials: view', '查看物料库', 'View the material library'),
  'materials.write': entry('物料：维护', 'Materials: edit', '新建与修改物料、参数与别名', 'Create and edit materials, parameters and aliases'),
  // 物料库（清单第 205 节）：账号自建私有库是自己的权限点，不复用 materials.write——普通用户能往自己的库里导料，
  // 不因此能改系统库；也不复用 jobs.import——那是后台数据导入的权限点
  'libraries.own': entry(
    '物料库：自建维护',
    'Material libraries: manage own',
    '新建自己的物料库，往里导入物料，修改、删除自己库里的物料与库本身；匹配时选用自己的库',
    'Create your own material libraries, import materials into them, edit or delete their materials and the libraries themselves; use them when matching',
  ),
  'prices.read': entry('价格：查看', 'Prices: view', '查看价格表、价格条目与汇率', 'View price lists, price items and exchange rates'),
  'prices.manage': entry(
    '价格：维护',
    'Prices: edit',
    '新建与修改价格表、价格条目与汇率',
    'Create and edit price lists, price items and exchange rates',
  ),
  'quotes.read': entry(
    '报价单：查看',
    'Quotations: view',
    '查看报价单、明细、成本与毛利（成本是敏感数据，默认只给管理员、物料工程师与审计员）',
    'View quotations, their items, costs and margins (costs are sensitive: granted to administrators, engineers and auditors by default)',
  ),
  'quotes.create': entry(
    '报价单：创建与计价',
    'Quotations: create and price',
    '从 BOM 生成报价单、重新计价、批量报价',
    'Create quotations from BOMs, reprice them, quote in batches',
  ),
  'quotes.issue': entry(
    '报价单：发布',
    'Quotations: issue',
    '发布报价单，以及之后的接受、拒绝与作废',
    'Issue quotations, and later accept, reject or cancel them',
  ),
  'fees.read': entry(
    '加工费：查看',
    'Processing fees: view',
    '查看加工费规则库的版本、基线与检查项，以及加工费代码的映射',
    'View processing fee versions, their base fees and checks, and the fee code mappings',
  ),
  'fees.manage': entry(
    '加工费：维护',
    'Processing fees: edit',
    '从现行版本复制草稿、整份替换草稿内容、统一上调、发布版本，登记加工费代码并设置映射',
    'Copy the active version into a draft, replace draft content, apply a uniform uplift, publish versions, register fee codes and set mappings',
  ),
} satisfies Record<string, PermissionEntry>

export type Permission = keyof typeof permissionCatalog
export const PERMISSIONS = Object.keys(permissionCatalog) as Permission[]

// 角色表单里的权限点按「域」分组显示（勾选清单见 components/admin/PermissionsField.tsx）。
// 每个权限点属于且只属于一个组，组内沿用全集里的先后顺序
const GROUP_OF_DOMAIN: Record<string, string> = {
  admin: 'accounts',
  users: 'accounts',
  roles: 'accounts',
  sso: 'accounts',
  rules: 'rules',
  jobs: 'imports',
  exports: 'imports',
  bom: 'conversion',
  runs: 'conversion',
  review: 'conversion',
  solder: 'conversion',
  customers: 'master',
  materials: 'master',
  libraries: 'master',
  prices: 'quotation',
  quotes: 'quotation',
  fees: 'quotation',
  files: 'platform',
  audit: 'platform',
  data: 'platform',
}
export const permissionGroups: Array<{ key: string; label: ReturnType<typeof L>; permissions: Permission[] }> = [
  { key: 'accounts', label: L('后台、账号与角色', 'Admin panel, accounts & roles') },
  { key: 'rules', label: L('规则', 'Rules') },
  { key: 'imports', label: L('导入与导出', 'Imports & exports') },
  { key: 'conversion', label: L('BOM 转化', 'BOM conversion') },
  { key: 'master', label: L('主数据', 'Master data') },
  { key: 'quotation', label: L('成本与报价', 'Cost & quotations') },
  { key: 'platform', label: L('文件、审计与数据维护', 'Files, audit & data') },
].map((group) => ({ ...group, permissions: PERMISSIONS.filter((permission) => GROUP_OF_DOMAIN[permission.split('.')[0]] === group.key) }))

// 数据范围：访问策略 = 权限点判断 + 范围约束。范围挂在角色上，客户清单挂在账号上
//   all       全部数据
//   customers 授权客户范围内的数据；没有客户归属的记录（导入任务、个人规则）只看自己的
//   own       只看本人创建或触发的记录
export type DataScope = 'all' | 'customers' | 'own'
export const dataScopeOptions: Array<{ label: ReturnType<typeof L>; value: DataScope }> = [
  { label: L('全部数据', 'All data'), value: 'all' },
  { label: L('授权客户范围内的数据', 'Data within the assigned customers'), value: 'customers' },
  { label: L('本人创建或触发的记录', 'Records the account created or triggered itself'), value: 'own' },
]
