// 客户与项目：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Customers } from './collections/Customers'
export { CUSTOMER_SHEET_HEADERS, buildCustomerTemplateBuffer, buildCustomerWorkbookBuffer, normalizeCustomerRow, parseCustomerWorkbookBuffer, type CustomerNormalizedRow, type CustomerSheetRecord } from './services/customerSheet'
export { Projects, deriveProjectCode } from './collections/Projects'
export {
  CUSTOMER_MANAGE_MESSAGES,
  createCustomer,
  deleteCustomer,
  exportCustomers,
  listCustomers,
  updateCustomer,
  type CustomerListOptions,
} from './services/customers'
export {
  PROJECT_MESSAGES,
  createProject,
  deleteProject,
  getCustomerPreferences,
  getProject,
  listCustomerPreferences,
  listProjects,
  updateCustomerPreferences,
  updateProject,
  type CustomerPreferenceInput,
  type ProjectInput,
} from './services/projects'
export {
  CUSTOMER_STATUSES,
  PROJECT_STATUSES,
  SUBSTITUTE_POLICIES,
  type CustomerInput,
  type CustomerListResult,
  type CustomerPreferenceView,
  type CustomerStatus,
  type CustomerView,
  type ProjectBomSummary,
  type ProjectDetail,
  type ProjectStatus,
  type ProjectView,
  type SubstitutePolicy,
} from './client'
