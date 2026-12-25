// 客户与项目模块的浏览器端公开导出（仅包含不依赖 Node / Payload 的类型与常量）

export type ProjectStatus = 'active' | 'on_hold' | 'archived'
export type SubstitutePolicy = 'allow' | 'require_approval' | 'strict_pn'

export type ProjectView = {
  id: string
  name: string
  code: string
  customerId: string
  customerName: string
  status: ProjectStatus
  notes: string
  bomCount: number
  openReviewCount: number
  completedReviewCount: number
  lastBomAt: string | null
  updatedAt: string
  createdAt: string
}

export type ProjectBomSummary = {
  id: string
  versionLabel: string
  parseStatus: string
  rowCount: number
  reviewPriority: string
  reviewCompletedAt: string | null
  createdAt: string
}

export type ProjectDetail = ProjectView & {
  boms: ProjectBomSummary[]
}

export type CustomerPreferenceView = {
  customerId: string
  customerName: string
  customerCode: string
  status: string
  reviewSlaHours: number | null
  reviewApprovalRequired: boolean
  preferredExportTemplateId: string
  preferredExportTemplateName: string
  preferredMatchingProfileId: string
  preferredMatchingProfileName: string
  substitutePolicy: SubstitutePolicy
  preferredManufacturers: string[]
  updatedAt: string
}

export const PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'on_hold', 'archived']
export const SUBSTITUTE_POLICIES: readonly SubstitutePolicy[] = ['allow', 'require_approval', 'strict_pn']

export type CustomerStatus = 'active' | 'inactive'

export type CustomerView = {
  id: string
  name: string
  code: string
  status: CustomerStatus
  aliases: string[]
  contact: string
  phone: string
  email: string
  notes: string
  projectCount: number
  bomCount: number
  updatedAt: string
  createdAt: string
}

export type CustomerInput = {
  name?: string
  code?: string
  status?: CustomerStatus
  aliases?: string[]
  contact?: string
  phone?: string
  email?: string
  notes?: string
}

export const CUSTOMER_STATUSES: readonly CustomerStatus[] = ['active', 'inactive']

export type CustomerListResult = {
  customers: CustomerView[]
  pagination: { page: number; limit: number; totalDocs: number; totalPages: number }
}
