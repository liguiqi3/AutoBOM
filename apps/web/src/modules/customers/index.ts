// 客户与项目：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Customers } from './collections/Customers'
export { Projects, deriveProjectCode } from './collections/Projects'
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
  PROJECT_STATUSES,
  SUBSTITUTE_POLICIES,
  type CustomerPreferenceView,
  type ProjectBomSummary,
  type ProjectDetail,
  type ProjectStatus,
  type ProjectView,
  type SubstitutePolicy,
} from './client'
