import { accessibleCustomerIds, seesEverything } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { User } from '@/payload-types'

// 工作台总览与 Payload 后台总览共用的统计查询：两处的数字出自同一份 SQL，不会对不上。
// 这里直连 SQL 做聚合（跳过 Payload 中间层）；按业务域分模块时随工作台一起迁入对应模块。

export const jobTypeKeys: Record<string, string> = {
  bom_import: 'dash.jobType.bom_import',
  rule_import: 'dash.jobType.rule_import',
  material_import: 'dash.jobType.material_import',
  truth_import: 'dash.jobType.truth_import',
  price_import: 'dash.jobType.price_import',
  customer_import: 'dash.jobType.customer_import',
}

export type WorklistItem = {
  id: string
  versionLabel: string
  customerName: string
  totalRows: number
  pendingRows: number
  unmatchedRows: number
  reviewedRows: number
  successRate: number | null
  // 复核队列上的安排（字段由 review 模块维护，这里只带出来显示）
  assigneeName: string
  dueAt: string | null
  overdue: boolean
}
export type RecentJob = { id: string; jobType: string; status: string; createdAt: string; filename: string }
export type RecentBom = { id: string; versionLabel: string; customerName: string; parseStatus: string; pendingRows: number; successRate: number | null }

export type DashboardData = {
  todayImports: number
  pendingRows: number
  failedJobs: number
  latestRuleCode: string | null
  weekSuccessRate: number | null
  worklist: WorklistItem[]
  recentJobs: RecentJob[]
  recentBoms: RecentBom[]
}

const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value || ''))

// 匹配率取最近一次已完成的运行；还没有这样的运行时为空，由界面显示「—」并说明原因
export const percent = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`)

// 访问范围与集合 access 保持一致：普通用户只统计其客户范围内的数据（BOM、行、运行按 customer_id；
// 导入任务按 staging_stats.customerId，且后台数据导入任务对普通用户不可见），其余角色全量。
export const loadDashboardStats = async (user: User): Promise<DashboardData> => {
  const pool = getDbPool()
  const scope: string[] | null = seesEverything(user) ? null : accessibleCustomerIds(user)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const weekAgo = new Date(Date.now() - 7 * 864e5)
  const args = [scope]

  const [todayImports, pendingRows, failedJobs, latestRule, worklist, recentJobs, recentBoms, weekStats] = await Promise.all([
    pool.query(
      `SELECT count(*) AS n FROM import_jobs j
       WHERE j.created_at >= $2
         AND ($1::uuid[] IS NULL OR (j.job_type = 'bom_import' AND (j.staging_stats->>'customerId')::uuid = ANY($1::uuid[])))`,
      [scope, today.toISOString()],
    ),
    pool.query(
      "SELECT count(*) AS n FROM bom_rows WHERE current_status = 'needs_review' AND ($1::uuid[] IS NULL OR customer_id = ANY($1::uuid[]))",
      args,
    ),
    pool.query(
      `SELECT count(*) AS n FROM import_jobs j
       WHERE j.status = 'failed'
         AND ($1::uuid[] IS NULL OR (j.job_type = 'bom_import' AND (j.staging_stats->>'customerId')::uuid = ANY($1::uuid[])))`,
      args,
    ),
    pool.query('SELECT version_code FROM rule_versions ORDER BY published_at DESC NULLS LAST LIMIT 1'),
    // 待确认工作清单：仍有待确认行的 BOM，按待确认行数倒序；无候选 = 需要手工绑定的行。
    // 匹配率与无候选数取最近一次「已完成」的运行：重跑进行中（几十秒到几分钟）最新一次运行还没有统计，
    // 按最新运行取会让匹配率整段时间显示为「—」。
    // 带上复核队列的负责人与截止时间（超期：复核未完成且截止时间已过），清单里的每一份都能看出归谁、急不急
    pool.query(
      `WITH scoped AS (
         SELECT bf.id, bf.version_label, bf.created_at, c.name AS customer_name,
                bf.review_due_at,
                (bf.review_completed_at IS NULL AND bf.review_due_at IS NOT NULL AND bf.review_due_at < now()) AS overdue,
                COALESCE(NULLIF(u.username, ''), u.email, '') AS assignee_name,
                (SELECT m.id FROM matching_runs m WHERE m.bom_file_id = bf.id AND m.status = 'completed' ORDER BY m.created_at DESC LIMIT 1) AS run_id,
                (SELECT (m.stats->>'successRate')::float FROM matching_runs m WHERE m.bom_file_id = bf.id AND m.status = 'completed' ORDER BY m.created_at DESC LIMIT 1) AS success_rate
           FROM bom_files bf
           LEFT JOIN customers c ON c.id = bf.customer_id
           LEFT JOIN users u ON u.id = bf.review_assignee_id
          WHERE $1::uuid[] IS NULL OR bf.customer_id = ANY($1::uuid[])
       )
       SELECT s.id, s.version_label, s.customer_name, s.success_rate, s.review_due_at, s.overdue, s.assignee_name,
              count(*)::int AS total_rows,
              count(*) FILTER (WHERE r.current_status = 'needs_review')::int AS pending_rows,
              count(*) FILTER (WHERE r.current_status IN ('confirmed', 'rejected', 'ignored'))::int AS reviewed_rows,
              count(*) FILTER (
                WHERE r.current_status = 'needs_review' AND s.run_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM matching_candidates mc WHERE mc.matching_run_id = s.run_id AND mc.bom_row_id = r.id)
              )::int AS unmatched_rows
         FROM scoped s
         JOIN bom_rows r ON r.bom_file_id = s.id
        GROUP BY s.id, s.version_label, s.customer_name, s.success_rate, s.review_due_at, s.overdue, s.assignee_name, s.created_at
        HAVING count(*) FILTER (WHERE r.current_status = 'needs_review') > 0
        ORDER BY pending_rows DESC, s.created_at DESC
        LIMIT 8`,
      args,
    ),
    pool.query(
      `SELECT j.id, j.job_type, j.status, j.created_at, sf.original_filename
       FROM import_jobs j
       LEFT JOIN stored_files sf ON sf.id = j.source_file_id
       WHERE $1::uuid[] IS NULL OR (j.job_type = 'bom_import' AND (j.staging_stats->>'customerId')::uuid = ANY($1::uuid[]))
       ORDER BY j.created_at DESC LIMIT 6`,
      args,
    ),
    pool.query(
      `SELECT bf.id, bf.version_label, bf.parse_status, c.name AS customer_name,
              (SELECT count(*) FROM bom_rows r WHERE r.bom_file_id = bf.id AND r.current_status = 'needs_review')::int AS pending_rows,
              (SELECT (m.stats->>'successRate')::float FROM matching_runs m WHERE m.bom_file_id = bf.id AND m.status = 'completed' ORDER BY m.created_at DESC LIMIT 1) AS success_rate
       FROM bom_files bf
       LEFT JOIN customers c ON c.id = bf.customer_id
       WHERE $1::uuid[] IS NULL OR bf.customer_id = ANY($1::uuid[])
       ORDER BY bf.created_at DESC LIMIT 6`,
      args,
    ),
    pool.query(
      `SELECT COALESCE(SUM((stats->>'rowCount')::int), 0) AS total_rows,
              COALESCE(SUM((stats->>'matchedRows')::int), 0) AS matched_rows
       FROM matching_runs
       WHERE status = 'completed' AND created_at >= $2
         AND ($1::uuid[] IS NULL OR customer_id = ANY($1::uuid[]))`,
      [scope, weekAgo.toISOString()],
    ),
  ])

  const totalWeekRows = Number(weekStats.rows[0]?.total_rows || 0)
  const matchedWeekRows = Number(weekStats.rows[0]?.matched_rows || 0)

  return {
    todayImports: Number(todayImports.rows[0]?.n || 0),
    pendingRows: Number(pendingRows.rows[0]?.n || 0),
    failedJobs: Number(failedJobs.rows[0]?.n || 0),
    latestRuleCode: latestRule.rows[0]?.version_code || null,
    weekSuccessRate: totalWeekRows > 0 ? matchedWeekRows / totalWeekRows : null,
    worklist: worklist.rows.map((row) => ({
      id: row.id,
      versionLabel: row.version_label,
      customerName: row.customer_name || '—',
      totalRows: Number(row.total_rows),
      pendingRows: Number(row.pending_rows),
      unmatchedRows: Number(row.unmatched_rows),
      reviewedRows: Number(row.reviewed_rows),
      successRate: typeof row.success_rate === 'number' ? row.success_rate : null,
      assigneeName: row.assignee_name || '',
      dueAt: iso(row.review_due_at) || null,
      overdue: Boolean(row.overdue),
    })),
    recentJobs: recentJobs.rows.map((row) => ({
      id: row.id,
      jobType: row.job_type,
      status: row.status,
      createdAt: iso(row.created_at),
      filename: row.original_filename || '',
    })),
    recentBoms: recentBoms.rows.map((row) => ({
      id: row.id,
      versionLabel: row.version_label,
      customerName: row.customer_name || '—',
      parseStatus: row.parse_status,
      pendingRows: Number(row.pending_rows || 0),
      successRate: typeof row.success_rate === 'number' ? row.success_rate : null,
    })),
  }
}

// 查询失败时总览退回空数据而不是整页报错
export const emptyDashboard: DashboardData = {
  todayImports: 0, pendingRows: 0, failedJobs: 0, latestRuleCode: null, weekSuccessRate: null,
  worklist: [], recentJobs: [], recentBoms: [],
}
