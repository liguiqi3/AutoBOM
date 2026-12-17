import { getDbPool } from '@/lib/db/pool'

// 数据维护记录（平台蓝图 4.10，v0.43.0）：每一次存储对账、孤儿对象回收、保留期清理与每日维护追加一条。
// 用 SQL 写入（不走 Local API）：认领是「比较并设置」的 UPDATE，同一个记录只会被执行一次；
// 集合本身对 REST 与后台只读（见 collections/MaintenanceRuns.ts）

export const MAINTENANCE_RUN_KINDS = ['storage_scan', 'storage_sweep', 'retention', 'scheduled'] as const
export type MaintenanceRunKind = (typeof MAINTENANCE_RUN_KINDS)[number]
// 人能在后台发起的三种；scheduled 是每日维护自己建的
export const MANUAL_MAINTENANCE_RUN_KINDS = ['storage_scan', 'storage_sweep', 'retention'] as const
export type ManualMaintenanceRunKind = (typeof MANUAL_MAINTENANCE_RUN_KINDS)[number]
export const isManualMaintenanceRunKind = (value: unknown): value is ManualMaintenanceRunKind =>
  typeof value === 'string' && (MANUAL_MAINTENANCE_RUN_KINDS as readonly string[]).includes(value)

export type MaintenanceRunOrigin = 'manual' | 'scheduled'
export type MaintenanceRunStatus = 'queued' | 'running' | 'completed' | 'failed'

export type MaintenanceRunRow = {
  id: string
  kind: MaintenanceRunKind
  origin: MaintenanceRunOrigin
  status: MaintenanceRunStatus
  requestedBy: string | null
  startedAt: string | null
  finishedAt: string | null
  summary: Record<string, unknown> | null
  samples: Record<string, unknown> | null
  error: string | null
  createdAt: string
}

type RawRow = {
  id: string
  kind: MaintenanceRunKind
  origin: MaintenanceRunOrigin
  status: MaintenanceRunStatus
  requested_by_id: string | null
  started_at: Date | null
  finished_at: Date | null
  summary: Record<string, unknown> | null
  samples: Record<string, unknown> | null
  error: string | null
  created_at: Date
}

const COLUMNS = 'id, kind::text AS kind, origin::text AS origin, status::text AS status, requested_by_id, started_at, finished_at, summary, samples, error, created_at'
const iso = (value: Date | null) => (value ? value.toISOString() : null)

const toRow = (row: RawRow): MaintenanceRunRow => ({
  id: row.id,
  kind: row.kind,
  origin: row.origin,
  status: row.status,
  requestedBy: row.requested_by_id,
  startedAt: iso(row.started_at),
  finishedAt: iso(row.finished_at),
  summary: row.summary,
  samples: row.samples,
  error: row.error,
  createdAt: row.created_at.toISOString(),
})

// 建一条记录。status 为 running 时开始时间一并写下（每日维护直接进执行中；人工发起的先排队）
export const createMaintenanceRun = async (input: {
  kind: MaintenanceRunKind
  origin: MaintenanceRunOrigin
  status: 'queued' | 'running'
  requestedBy?: string | null
}): Promise<string> => {
  const { rows } = await getDbPool().query<{ id: string }>(
    `INSERT INTO maintenance_runs (kind, origin, status, requested_by_id, started_at)
     VALUES ($1, $2, $3, $4::uuid, CASE WHEN $5 THEN now() END)
     RETURNING id`,
    // 状态是枚举：同一个参数不能再拿来与文本比较（PostgreSQL 推不出该按哪种类型算），开始与否单独传一个布尔
    [input.kind, input.origin, input.status, input.requestedBy ?? null, input.status === 'running'],
  )
  return String(rows[0]?.id || '')
}

// 认领：只有「排队中」的记录能被认领成「执行中」。同一个任务被投递两次、或者两个人点了同一个记录，也只执行一次
export const claimMaintenanceRun = async (id: string): Promise<boolean> => {
  const result = await getDbPool().query(
    "UPDATE maintenance_runs SET status = 'running', started_at = now(), updated_at = now() WHERE id = $1::uuid AND status = 'queued'",
    [id],
  )
  return (result.rowCount ?? 0) === 1
}

export const finishMaintenanceRun = async (
  id: string,
  outcome: { status: 'completed' | 'failed'; summary?: Record<string, unknown> | null; samples?: Record<string, unknown> | null; error?: string | null },
) => {
  await getDbPool().query(
    `UPDATE maintenance_runs
        SET status = $2, summary = COALESCE($3::jsonb, summary), samples = COALESCE($4::jsonb, samples),
            error = $5, finished_at = now(), updated_at = now()
      WHERE id = $1::uuid`,
    [id, outcome.status, outcome.summary ? JSON.stringify(outcome.summary) : null, outcome.samples ? JSON.stringify(outcome.samples) : null, outcome.error ?? null],
  )
}

export const getMaintenanceRun = async (id: string): Promise<MaintenanceRunRow | null> => {
  const { rows } = await getDbPool().query<RawRow>(`SELECT ${COLUMNS} FROM maintenance_runs WHERE id = $1::uuid`, [id])
  return rows[0] ? toRow(rows[0]) : null
}

export const listMaintenanceRuns = async (limit = 20): Promise<MaintenanceRunRow[]> => {
  const { rows } = await getDbPool().query<RawRow>(`SELECT ${COLUMNS} FROM maintenance_runs ORDER BY created_at DESC, id DESC LIMIT $1`, [limit])
  return rows.map(toRow)
}

// 最近有没有排过队的、执行中的记录（后台据此自动刷新）
export const countActiveMaintenanceRuns = async (): Promise<{ queued: number; running: number }> => {
  const { rows } = await getDbPool().query<{ queued: number; running: number }>(
    `SELECT count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status = 'running')::int AS running FROM maintenance_runs`,
  )
  return { queued: Number(rows[0]?.queued || 0), running: Number(rows[0]?.running || 0) }
}

// 某个时刻之后跑过每日维护没有（Worker 启动时用它决定要不要补跑一次）
export const hasScheduledMaintenanceSince = async (since: Date): Promise<boolean> => {
  const { rows } = await getDbPool().query(
    "SELECT 1 FROM maintenance_runs WHERE origin = 'scheduled' AND status IN ('running', 'completed') AND created_at >= $1 LIMIT 1",
    [since],
  )
  return rows.length > 0
}
