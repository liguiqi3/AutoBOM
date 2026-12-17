// Payload 后台里各集合的地址。工作台里凡是要跳进后台的地方（侧边栏、工作台总览、帮助与官网的特色页）都从这里取，
// 不要各处手写：手写的后台页面删除之后，这些就是后台页面的唯一地址。
// 这个文件不依赖任何别的东西：next.config.ts 要引用它来生成旧地址的永久重定向，所以不要在这里引入别的模块
export const ADMIN_ROUTES = {
  users: '/admin/collections/users',
  roles: '/admin/collections/roles',
  auditLogs: '/admin/collections/audit-logs',
  importJobs: '/admin/collections/import-jobs',
  truthRecords: '/admin/collections/truth-records',
  regexPatterns: '/admin/collections/regex-patterns',
  ruleVersions: '/admin/collections/rule-versions',
  materials: '/admin/collections/materials',
  // 成本与报价（阶段 9）：价格表、汇率与客户的商务条款在后台里维护；报价单本身在工作台的 /quotations
  priceLists: '/admin/collections/price-lists',
  priceItems: '/admin/collections/price-items',
  exchangeRates: '/admin/collections/exchange-rates',
  quotationProfiles: '/admin/collections/quotation-profiles',
  // 后台首页（自己的总览视图）
  panel: '/admin',
} as const

// 后台里某一条记录的地址（列表页地址 + 记录 ID）
export const adminDocumentRoute = (listRoute: string, id: string): string => `${listRoute}/${id}`

// 带筛选条件的后台列表页。写法与 Payload 列表同步到地址栏的一致：where[字段][运算符]=值。
// 例：adminListRoute(ADMIN_ROUTES.importJobs, { status: { equals: 'failed' } })
export const adminListRoute = (route: string, where: Record<string, Record<string, string>>): string => {
  const params = new URLSearchParams()
  for (const [field, conditions] of Object.entries(where)) {
    for (const [operator, value] of Object.entries(conditions)) params.append(`where[${field}][${operator}]`, value)
  }
  const query = params.toString()
  return query ? `${route}?${query}` : route
}

// 工作台里的导入任务详情页。触发任务的普通用户也要能回来看自己任务的状态，所以它不在后台里，
// /admin/ 下只剩 Payload 后台。各处链接都从这里取
export const importJobRoute = (id: string): string => `/import-jobs/${id}`

// 旧的手写后台页面 → 后台里的对应页面。next.config.ts 的永久重定向用的就是这一份。
// 路径参数的写法与 Next 的重定向一致（:id）
export const MOVED_ADMIN_PATHS: ReadonlyArray<readonly [from: string, to: string]> = [
  ['/admin/users', ADMIN_ROUTES.users],
  ['/admin/roles', ADMIN_ROUTES.roles],
  ['/admin/audit-logs', ADMIN_ROUTES.auditLogs],
  ['/admin/import-jobs', ADMIN_ROUTES.importJobs],
  ['/admin/import-jobs/:id', '/import-jobs/:id'],
  ['/truth-tables', ADMIN_ROUTES.truthRecords],
  ['/regex-patterns', ADMIN_ROUTES.regexPatterns],
  ['/rule-versions', ADMIN_ROUTES.ruleVersions],
]
