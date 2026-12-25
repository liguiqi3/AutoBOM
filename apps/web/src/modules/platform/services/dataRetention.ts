import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'

import { recordAudit } from './audit/record'

// 运行记录的保留期清理（数据维护，平台蓝图 4.10，v0.43.0）：
//   任务外箱          只清已经派发到队列的记录；待派发与派发失败的留着（中继与人工重放还要用它们）
//   Webhook 投递日志   只清已送达的；失败与待发送的留着供排查与重放
//   数据维护记录      清 90 天前已经结束的（排队中与执行中的不动）
//   接口错误记录      清 90 天前的（清单第 141 节，保留期固定）
//   已过期会话        清已经过了 expires_at 的登录会话（清单第 209 节，过期即清、不走系统设置）——
//                     否则登录一次就多一行，公开演示账号与长期运行会让 users_sessions 越积越多
// 「一天」都按自然时间差算，不按时区。保留天数配 0 表示一直保留，这一类一条都不删。
// 清理一律「先查出 ID、放进事务、再按 ID 删」：表名与条件都是这里写死的常量，不带任何外部输入。
// 真的删掉了才写一条审计（对象是截止日，快照里记删了多少行与保留天数）。
// 不清理的：审计日志、候选、人工确认、匹配运行、暂存记录、任务与文件库——它们是追溯依据，只追加

export const RETENTION_BATCH = 1000
// 一轮最多清这么多批：剩下的下一轮接着清，不让一轮维护占着不放
export const RETENTION_MAX_BATCHES = 20
export const MAINTENANCE_RUNS_RETENTION_DAYS = 90
export const REQUEST_ERRORS_RETENTION_DAYS = 90

export type RetentionCategoryReport = { retentionDays: number; deleted: number }

export type RetentionReport = {
  jobOutbox: RetentionCategoryReport
  webhookDeliveries: RetentionCategoryReport
  maintenanceRuns: RetentionCategoryReport
  requestErrors: RetentionCategoryReport
  expiredSessions: RetentionCategoryReport
}

export type RetentionSettings = {
  jobOutboxRetentionDays: number
  webhookDeliveryRetentionDays: number
}

type Category = {
  key: keyof RetentionReport
  table: string
  where: string
  auditAction: string
  retentionSetting: (settings: RetentionSettings, now: Date) => { days: number; cutoff: Date }
  // 主键类型：多数表的 id 是 uuid，users_sessions 的 id 是 varchar
  idType?: 'uuid' | 'text'
  // 保留天数配 0 表示一直保留，但这一类例外（会话过期即清）
  alwaysRun?: boolean
}

const DAY_MS = 86_400_000
const daysOrZero = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

export const retentionCategories: Category[] = [
  {
    key: 'jobOutbox',
    table: 'job_outbox',
    where: "status = 'dispatched' AND dispatched_at < $1::timestamptz",
    auditAction: 'prune_job_outbox',
    retentionSetting: (settings, now) => ({ days: daysOrZero(settings.jobOutboxRetentionDays), cutoff: new Date(now.getTime() - daysOrZero(settings.jobOutboxRetentionDays) * DAY_MS) }),
  },
  {
    key: 'webhookDeliveries',
    table: 'webhook_deliveries',
    where: "status = 'delivered' AND COALESCE(delivered_at, updated_at) < $1::timestamptz",
    auditAction: 'prune_webhook_deliveries',
    retentionSetting: (settings, now) => ({ days: daysOrZero(settings.webhookDeliveryRetentionDays), cutoff: new Date(now.getTime() - daysOrZero(settings.webhookDeliveryRetentionDays) * DAY_MS) }),
  },
  {
    key: 'maintenanceRuns',
    table: 'maintenance_runs',
    where: "status IN ('completed', 'failed') AND created_at < $1::timestamptz",
    auditAction: 'prune_maintenance_runs',
    retentionSetting: (_settings, now) => ({ days: MAINTENANCE_RUNS_RETENTION_DAYS, cutoff: new Date(now.getTime() - MAINTENANCE_RUNS_RETENTION_DAYS * DAY_MS) }),
  },
  // 接口错误记录（清单第 141 节）：保留期固定 90 天，不走系统设置
  {
    key: 'requestErrors',
    table: 'request_errors',
    where: 'created_at < $1::timestamptz',
    auditAction: 'prune_request_errors',
    retentionSetting: (_settings, now) => ({ days: REQUEST_ERRORS_RETENTION_DAYS, cutoff: new Date(now.getTime() - REQUEST_ERRORS_RETENTION_DAYS * DAY_MS) }),
  },
  // 已过期会话（清单第 209 节）：过了 expires_at 就清，保留天数记 0（过期即清，不是「一直保留」）
  {
    key: 'expiredSessions',
    table: 'users_sessions',
    where: 'expires_at <= $1::timestamptz',
    auditAction: 'prune_expired_sessions',
    idType: 'text',
    alwaysRun: true,
    retentionSetting: (_settings, now) => ({ days: 0, cutoff: now }),
  },
]

const dayKey = (value: Date) => value.toISOString().slice(0, 10)

// 这一类现在可以清多少行（后台的数据维护页显示用；保留天数为 0 时是 0）
export const countRetentionCandidates = async (settings: RetentionSettings, now: Date = new Date()): Promise<Record<keyof RetentionReport, number>> => {
  const pool = getDbPool()
  const entries = await Promise.all(
    retentionCategories.map(async (category) => {
      const { days, cutoff } = category.retentionSetting(settings, now)
      if (!category.alwaysRun && days <= 0) return [category.key, 0] as const
      const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${category.table} WHERE ${category.where}`, [cutoff])
      return [category.key, Number(rows[0]?.n || 0)] as const
    }),
  )
  return {
    jobOutbox: 0,
    webhookDeliveries: 0,
    maintenanceRuns: 0,
    requestErrors: 0,
    expiredSessions: 0,
    ...Object.fromEntries(entries),
  } as Record<keyof RetentionReport, number>
}

const pruneCategory = async (category: Category, cutoff: Date): Promise<number> => {
  let deleted = 0
  const client = await getDbPool().connect()
  const idCast = category.idType === 'text' ? 'text[]' : 'uuid[]'
  try {
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch += 1) {
      const selected = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ${category.table} WHERE ${category.where} ORDER BY id LIMIT $2`,
        [cutoff, RETENTION_BATCH],
      )
      if (selected.rows.length === 0) break
      await client.query('BEGIN')
      try {
        const result = await client.query(`DELETE FROM ${category.table} WHERE id = ANY($1::${idCast})`, [selected.rows.map((row) => row.id)])
        await client.query('COMMIT')
        deleted += result.rowCount ?? 0
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      }
      if (selected.rows.length < RETENTION_BATCH) break
    }
  } finally {
    client.release()
  }
  return deleted
}

// 按保留期清理一轮。某一类清理失败不影响其余几类（失败的那一类这一轮按 0 记，原因交给调用方写进维护记录）
export const pruneOperationalLogs = async (
  payload: Payload,
  options: { now: Date; settings: RetentionSettings; audit?: boolean },
): Promise<{ report: RetentionReport; errors: string[] }> => {
  const report: RetentionReport = {
    jobOutbox: { retentionDays: 0, deleted: 0 },
    webhookDeliveries: { retentionDays: 0, deleted: 0 },
    maintenanceRuns: { retentionDays: 0, deleted: 0 },
    requestErrors: { retentionDays: 0, deleted: 0 },
    expiredSessions: { retentionDays: 0, deleted: 0 },
  }
  const errors: string[] = []
  for (const category of retentionCategories) {
    const { days, cutoff } = category.retentionSetting(options.settings, options.now)
    report[category.key].retentionDays = days
    if (!category.alwaysRun && days <= 0) continue
    try {
      const deleted = await pruneCategory(category, cutoff)
      report[category.key].deleted = deleted
      if (deleted > 0 && options.audit !== false) {
        await recordAudit(payload, {
          actor: null,
          module: 'system',
          action: category.auditAction,
          targetType: 'system',
          targetId: dayKey(cutoff),
          afterData: { deleted, retentionDays: days, before: cutoff.toISOString() },
          meta: { source: 'data-maintenance' },
        })
      }
    } catch (error) {
      errors.push(`${category.key}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { report, errors }
}
