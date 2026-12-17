import type { Actor } from '@/lib/access/policy'
import { accessibleCustomerIds, can, seesEverything } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { parsePagination, type PaginationQuery } from '@/lib/utils/pagination'

import { APPROVAL_STATUSES, type ApprovalStatus } from './approval'
import { REVIEW_PRIORITIES, type ReviewPriority } from './queue'
import type { SubstitutePolicy } from './workbenchQuery'

// 复核队列的读取（工作台的复核队列页与总览共用），直连 SQL 做聚合，做法与总览统计（lib/dashboard/stats.ts）一致。
// 口径（蓝图 9.1）：
//   在队列里   匹配已完成（parse_status = completed）的 BOM
//   待处理     复核未完成：review_completed_at 为空，并且还有待处理行（已匹配或待确认的行）
//   超期       待处理，且截止时间已过
// 数据范围与集合的访问控制一致：看全部数据的角色看全部，其余只看自己客户范围内的 BOM 与行

// approval：等待我审批的 BOM（四眼审批，阶段 3-5）——客户要求审批、申请已提出、我不是申请人也没参与过复核
export const REVIEW_QUEUE_STATUSES = ['open', 'completed', 'approval', 'all'] as const
export const REVIEW_QUEUE_SORTS = ['due', 'priority', 'open', 'created'] as const
export const REVIEW_DUE_FILTERS = ['all', 'overdue', 'soon', 'none'] as const

export type ReviewQueueFilters = {
  status: (typeof REVIEW_QUEUE_STATUSES)[number]
  customer: string
  priority: ReviewPriority | ''
  // all 全部、mine 我的、unclaimed 未领取，其余为某个账号的 ID
  assignee: string
  due: (typeof REVIEW_DUE_FILTERS)[number]
  projectId: string
  project: string
  q: string
  sort: (typeof REVIEW_QUEUE_SORTS)[number]
}

export type ReviewQueueItem = {
  id: string
  versionLabel: string
  customerId: string
  customerName: string
  projectId: string
  projectName: string
  priority: ReviewPriority
  dueAt: string | null
  overdue: boolean
  assigneeId: string
  assigneeName: string
  assignedAt: string | null
  completedAt: string | null
  // 四眼审批：客户是否要求审批、当前状态、申请时间（不要求审批的客户状态一直是 not_required）
  approvalRequired: boolean
  approvalStatus: ApprovalStatus
  approvalRequestedAt: string | null
  // 生命周期与冻结（N5-03）
  lifecycleStatus: 'active' | 'delivered' | 'archived'
  frozen: boolean
  totalRows: number
  openRows: number
  needsReviewRows: number
  // 待处理里首选是替代料的行数（标记由匹配运行写进行级诊断），以及客户此刻的替代料策略
  substituteRows: number
  substitutePolicy: SubstitutePolicy
  createdAt: string
}

export type ReviewQueueKpi = {
  open: number
  overdue: number
  unclaimed: number
  mine: number
  // 24 小时内到期（不含已经超期的）
  dueSoon: number
  openRows: number
  completedThisWeek: number
  // 等待我审批的 BOM（没有「复核：四眼审批」权限点时是 0）
  pendingApproval: number
}

export type ReviewWorkload = {
  assigneeId: string
  assigneeName: string
  open: number
  overdue: number
  // 高优先级与紧急的合计
  important: number
  openRows: number
  completedThisWeek: number
}

export type ReviewQueueView = {
  items: ReviewQueueItem[]
  total: number
  page: number
  limit: number
  kpi: ReviewQueueKpi
  workload: ReviewWorkload[]
  filters: ReviewQueueFilters
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// 筛选条件里的 ID 来自地址栏：不是 UUID 的值当作没有这个筛选（直接拼进 SQL 会报类型错误）
const asId = (value: string) => (UUID.test(value) ? value.toLowerCase() : '')
const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 100) : '')

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback

export const parseReviewQueueFilters = (params: PaginationQuery): ReviewQueueFilters => {
  const priority = text(params.priority)
  return {
    status: oneOf(params.status, REVIEW_QUEUE_STATUSES, 'open'),
    customer: asId(text(params.customer)),
    priority: (REVIEW_PRIORITIES as readonly string[]).includes(priority) ? (priority as ReviewPriority) : '',
    assignee: text(params.assignee) || 'all',
    due: oneOf(params.due, REVIEW_DUE_FILTERS, 'all'),
    projectId: asId(text(params.projectId)),
    project: text(params.project),
    q: text(params.q),
    sort: oneOf(params.sort, REVIEW_QUEUE_SORTS, 'due'),
  }
}

// ── SQL ──

const OPEN = "review_completed_at IS NULL AND open_rows > 0 AND COALESCE(lifecycle_status, 'active') <> 'archived'"
const COMPLETED_THIS_WEEK = "review_completed_at >= now() - interval '7 days'"
// 等待当前账号审批（KPI 里是 $3，列表里走参数绑定）：客户要求审批、申请已提出、我不是申请人、没参与过这份 BOM 任何一行的复核
const PENDING_MY_APPROVAL = (me: string) => `approval_required AND review_approval_status = 'pending' AND COALESCE(lifecycle_status, 'active') <> 'archived' AND review_approval_requested_by_id <> ${me}
  AND NOT EXISTS (
    SELECT 1 FROM bom_row_reviews rv JOIN bom_rows r ON r.id = rv.bom_row_id
     WHERE r.bom_file_id = queue.id AND rv.reviewed_by_id = ${me}
  )`

// 各 BOM 的行统计先按「匹配已完成、在数据范围内」的 BOM 聚合一次，再与 BOM、负责人拼上
const BASE = `
  WITH scoped AS (
    SELECT bf.id, bf.version_label, bf.project_id, bf.project_name, bf.review_priority, bf.review_due_at, bf.review_completed_at,
           bf.review_assignee_id, bf.review_assigned_at, bf.customer_id, bf.created_at, c.name AS customer_name,
           bf.review_approval_status, bf.review_approval_requested_by_id, bf.review_approval_requested_at,
           bf.lifecycle_status, bf.frozen,
           COALESCE(c.review_approval_required, false) AS approval_required,
           COALESCE(rs.total_rows, 0) AS total_rows,
           COALESCE(rs.open_rows, 0) AS open_rows,
           COALESCE(rs.needs_review_rows, 0) AS needs_review_rows,
           COALESCE(rs.substitute_rows, 0) AS substitute_rows,
           COALESCE(c.substitute_policy, 'allow') AS substitute_policy
      FROM bom_files bf
      JOIN customers c ON c.id = bf.customer_id
      LEFT JOIN (
        SELECT r.bom_file_id,
               count(*)::int AS total_rows,
               count(*) FILTER (WHERE r.current_status IN ('matched', 'needs_review'))::int AS open_rows,
               count(*) FILTER (WHERE r.current_status = 'needs_review')::int AS needs_review_rows,
               count(*) FILTER (WHERE r.current_status IN ('matched', 'needs_review') AND r.normalized_data->'matchingDiagnostics'->>'substituteSource' IS NOT NULL)::int AS substitute_rows
          FROM bom_rows r
          JOIN bom_files f ON f.id = r.bom_file_id
         WHERE f.parse_status = 'completed'
           AND ($1::uuid[] IS NULL OR f.customer_id = ANY($1::uuid[]))
         GROUP BY r.bom_file_id
      ) rs ON rs.bom_file_id = bf.id
     WHERE bf.parse_status = 'completed'
       AND ($1::uuid[] IS NULL OR bf.customer_id = ANY($1::uuid[]))
  ),
  queue AS (
    SELECT s.*,
           COALESCE(NULLIF(u.username, ''), u.email, '') AS assignee_name,
           (s.review_completed_at IS NULL AND s.review_due_at IS NOT NULL AND s.review_due_at < now()) AS overdue
      FROM scoped s
      LEFT JOIN users u ON u.id = s.review_assignee_id
  )`

const KPI_SQL = `${BASE}
  SELECT count(*) FILTER (WHERE ${OPEN})::int AS open,
         count(*) FILTER (WHERE ${OPEN} AND overdue)::int AS overdue,
         count(*) FILTER (WHERE ${OPEN} AND review_assignee_id IS NULL)::int AS unclaimed,
         count(*) FILTER (WHERE ${OPEN} AND review_assignee_id = $2)::int AS mine,
         count(*) FILTER (WHERE ${OPEN} AND review_due_at >= now() AND review_due_at < now() + interval '24 hours')::int AS due_soon,
         COALESCE(sum(open_rows) FILTER (WHERE ${OPEN}), 0)::int AS open_rows,
         count(*) FILTER (WHERE ${COMPLETED_THIS_WEEK})::int AS completed_this_week,
         count(*) FILTER (WHERE ${PENDING_MY_APPROVAL('$3::uuid')})::int AS pending_approval
    FROM queue`

const WORKLOAD_SQL = `${BASE}
  SELECT review_assignee_id AS assignee_id, assignee_name,
         count(*) FILTER (WHERE ${OPEN})::int AS open,
         count(*) FILTER (WHERE ${OPEN} AND overdue)::int AS overdue,
         count(*) FILTER (WHERE ${OPEN} AND review_priority IN ('high', 'urgent'))::int AS important,
         COALESCE(sum(open_rows) FILTER (WHERE ${OPEN}), 0)::int AS open_rows,
         count(*) FILTER (WHERE ${COMPLETED_THIS_WEEK})::int AS completed_this_week
    FROM queue
   GROUP BY review_assignee_id, assignee_name
  HAVING count(*) FILTER (WHERE ${OPEN}) > 0 OR count(*) FILTER (WHERE ${COMPLETED_THIS_WEEK}) > 0
   ORDER BY overdue DESC, open DESC, assignee_name`

const ORDERS: Record<ReviewQueueFilters['sort'], string> = {
  due: 'review_due_at ASC NULLS LAST, review_priority DESC, created_at ASC, id',
  priority: 'review_priority DESC, review_due_at ASC NULLS LAST, created_at ASC, id',
  open: 'open_rows DESC, review_priority DESC, review_due_at ASC NULLS LAST, created_at ASC, id',
  created: 'created_at DESC, id',
}

type ListRow = {
  id: string
  version_label: string | null
  project_id: string | null
  project_name: string | null
  review_priority: ReviewPriority
  review_due_at: Date | null
  review_completed_at: Date | null
  review_assignee_id: string | null
  review_assigned_at: Date | null
  customer_id: string
  customer_name: string | null
  assignee_name: string
  overdue: boolean
  created_at: Date
  total_rows: number
  open_rows: number
  needs_review_rows: number
  substitute_rows: number
  substitute_policy: string | null
  review_approval_status: ApprovalStatus | null
  review_approval_requested_by_id: string | null
  review_approval_requested_at: Date | null
  lifecycle_status: 'active' | 'delivered' | 'archived' | null
  frozen: boolean | null
  approval_required: boolean | null
  total: number
}
type KpiRow = { open: number; overdue: number; unclaimed: number; mine: number; due_soon: number; open_rows: number; completed_this_week: number; pending_approval: number }
type WorkRow = { assignee_id: string | null; assignee_name: string; open: number; overdue: number; important: number; open_rows: number; completed_this_week: number }

const scopeOf = (user: Actor): string[] | null => (seesEverything(user) ? null : accessibleCustomerIds(user))
const idOf = (user: Actor): string | null => (user?.id === undefined || user?.id === null ? null : String(user.id))
const iso = (value: Date | null) => (value ? value.toISOString() : null)
const n = (value: number | string | null | undefined) => Number(value || 0)

const queryKpi = async (scope: string[] | null, me: string | null, approver: string | null): Promise<ReviewQueueKpi> => {
  const { rows } = await getDbPool().query<KpiRow>(KPI_SQL, [scope, me, approver])
  const row = rows[0]
  return {
    open: n(row?.open),
    overdue: n(row?.overdue),
    unclaimed: n(row?.unclaimed),
    mine: n(row?.mine),
    dueSoon: n(row?.due_soon),
    openRows: n(row?.open_rows),
    completedThisWeek: n(row?.completed_this_week),
    pendingApproval: n(row?.pending_approval),
  }
}

// 队列的整体情况（总览的入口卡片用）：待处理、超期、我的
export const loadReviewKpi = (user: Actor): Promise<ReviewQueueKpi> => queryKpi(scopeOf(user), idOf(user), can(user, 'review.approve') ? idOf(user) : null)

export const loadReviewQueue = async (user: Actor, params: PaginationQuery): Promise<ReviewQueueView> => {
  const filters = parseReviewQueueFilters(params)
  const { page, limit } = parsePagination(params, 20, 100)
  const scope = scopeOf(user)
  const me = idOf(user)

  // 筛选条件全部由白名单里的片段拼出，值一律走参数绑定
  const values: unknown[] = [scope]
  const bind = (value: unknown) => `$${values.push(value)}`
  const conditions: string[] = []
  if (filters.status === 'open') conditions.push(OPEN)
  if (filters.status === 'completed') conditions.push('review_completed_at IS NOT NULL')
  // 「待审批」只给有「复核：四眼审批」权限点的人；没有的人什么也看不到（不是空名单报错，这一页本来就对所有能看队列的人开放）
  if (filters.status === 'approval') conditions.push(me && can(user, 'review.approve') ? PENDING_MY_APPROVAL(bind(me)) : 'false')
  if (filters.customer) conditions.push(`customer_id = ${bind(filters.customer)}`)
  if (filters.priority) conditions.push(`review_priority = ${bind(filters.priority)}`)
  if (filters.assignee === 'mine') conditions.push(me ? `review_assignee_id = ${bind(me)}` : 'false')
  else if (filters.assignee === 'unclaimed') conditions.push('review_assignee_id IS NULL')
  else if (filters.assignee !== 'all' && asId(filters.assignee)) conditions.push(`review_assignee_id = ${bind(asId(filters.assignee))}`)
  if (filters.due === 'overdue') conditions.push('overdue')
  if (filters.due === 'soon') conditions.push(`review_due_at >= now() AND review_due_at < now() + interval '7 days'`)
  if (filters.due === 'none') conditions.push('review_due_at IS NULL')
  if (filters.projectId) conditions.push(`project_id = ${bind(filters.projectId)}`)
  if (filters.project) conditions.push(`strpos(lower(COALESCE(project_name, '')), lower(${bind(filters.project)})) > 0`)
  if (filters.q) {
    const keyword = bind(filters.q)
    conditions.push(`(strpos(lower(version_label), lower(${keyword})) > 0 OR strpos(lower(customer_name), lower(${keyword})) > 0 OR strpos(lower(COALESCE(project_name, '')), lower(${keyword})) > 0)`)
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  // 「全部」里待处理的排在已完成的前面；已完成的列表按完成时间倒序
  const openFirst = filters.status === 'all' ? `CASE WHEN ${OPEN} THEN 0 ELSE 1 END, ` : ''
  const order =
    filters.status === 'completed' && filters.sort === 'due'
      ? 'review_completed_at DESC, id'
      : filters.status === 'approval' && filters.sort === 'due'
        ? 'review_approval_requested_at ASC, id'
        : ORDERS[filters.sort]
  const listSql = `${BASE}
    SELECT *, count(*) OVER()::int AS total FROM queue ${where}
     ORDER BY ${openFirst}${order}
     LIMIT ${bind(limit)} OFFSET ${bind((page - 1) * limit)}`
  const listValues = [...values]

  const pool = getDbPool()
  const [list, kpi, workload] = await Promise.all([
    pool.query<ListRow>(listSql, listValues),
    queryKpi(scope, me, can(user, 'review.approve') ? me : null),
    pool.query<WorkRow>(WORKLOAD_SQL, [scope]),
  ])

  return {
    items: list.rows.map((row) => ({
      id: row.id,
      versionLabel: row.version_label || '',
      customerId: row.customer_id,
      customerName: row.customer_name || '',
      projectId: row.project_id || '',
      projectName: row.project_name || '',
      priority: row.review_priority,
      dueAt: iso(row.review_due_at),
      overdue: Boolean(row.overdue),
      assigneeId: row.review_assignee_id || '',
      assigneeName: row.assignee_name || '',
      assignedAt: iso(row.review_assigned_at),
      completedAt: iso(row.review_completed_at),
      approvalRequired: row.approval_required === true,
      approvalStatus: (APPROVAL_STATUSES as readonly string[]).includes(row.review_approval_status || '') ? (row.review_approval_status as ApprovalStatus) : 'not_required',
      approvalRequestedAt: iso(row.review_approval_requested_at),
      lifecycleStatus: row.lifecycle_status === 'delivered' || row.lifecycle_status === 'archived' ? row.lifecycle_status : 'active',
      frozen: Boolean(row.frozen),
      totalRows: n(row.total_rows),
      openRows: n(row.open_rows),
      needsReviewRows: n(row.needs_review_rows),
      substituteRows: n(row.substitute_rows),
      substitutePolicy: (['allow', 'require_approval', 'strict_pn'] as const).includes(row.substitute_policy as SubstitutePolicy) ? (row.substitute_policy as SubstitutePolicy) : 'allow',
      createdAt: iso(row.created_at) || '',
    })),
    total: n(list.rows[0]?.total),
    page,
    limit,
    kpi,
    workload: workload.rows.map((row) => ({
      assigneeId: row.assignee_id || '',
      assigneeName: row.assignee_name || '',
      open: n(row.open),
      overdue: n(row.overdue),
      important: n(row.important),
      openRows: n(row.open_rows),
      completedThisWeek: n(row.completed_this_week),
    })),
    filters,
  }
}
