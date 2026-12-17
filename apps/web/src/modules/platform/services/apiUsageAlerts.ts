import { getDbPool } from '@/lib/db/pool'
import { dayKeyInTimeZone, nextDayStartInTimeZone } from '@/lib/utils/datetime'

import { normalizeDailyQuota, usageTimeZone } from './apiUsage'

// 开放 API 用量的额度提醒与保留期（v0.42.0）。判断与认领在这里，发通知在 Worker（worker/apiUsageWorker.ts）：
// platform 是叶子模块，不引用通知模块——Worker 每隔一段时间调用 claimDueQuotaAlerts，拿到「这一次认领到的提醒」再发。
// 先认领后发送：认领是一条「比较并设置」的 UPDATE，多个 Worker 同时跑、或者同一轮重跑，同一条提醒只会被认领一次；
// 发失败了不补发（宁可少提醒一次，也不要重复打扰）。

export const DEFAULT_QUOTA_ALERT_THRESHOLDS: readonly number[] = [80, 100]

// 阈值的写法：逗号分隔的 1 到 100 的整数，重复的去掉、从小到大排。空表示用默认值；写了但不成规矩返回 null（由调用方告警）
const parseThresholds = (value: string | undefined): number[] | null => {
  if (value === undefined || value.trim() === '') return null
  const numbers = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map(Number)
  if (numbers.length === 0 || numbers.some((number) => !Number.isInteger(number) || number < 1 || number > 100)) return null
  return [...new Set(numbers)].sort((a, b) => a - b)
}

// 解析阈值配置：没配、或配得不成规矩，都用默认值（80 与 100）
export const parseQuotaAlertThresholds = (value: unknown): number[] =>
  parseThresholds(typeof value === 'string' ? value : undefined) ?? [...DEFAULT_QUOTA_ALERT_THRESHOLDS]

let warnedInvalidThresholds = false

// 读环境变量里的提醒阈值（每次调用都读：测试里会改它）。配错了回退默认值，并在第一次用到时告警
export const quotaAlertThresholds = (): number[] => {
  const parsed = parseThresholds(process.env.API_USAGE_QUOTA_ALERT_THRESHOLDS)
  if (parsed) return parsed
  const configured = String(process.env.API_USAGE_QUOTA_ALERT_THRESHOLDS || '').trim()
  if (configured && !warnedInvalidThresholds) {
    warnedInvalidThresholds = true
    console.warn(
      `[api-usage] API_USAGE_QUOTA_ALERT_THRESHOLDS 不是 1 到 100 的整数列表（${configured}），已回退默认值 ${DEFAULT_QUOTA_ALERT_THRESHOLDS.join(',')}。`,
    )
  }
  return [...DEFAULT_QUOTA_ALERT_THRESHOLDS]
}

// 已经提醒过的阈值：{ "80": 10 } 表示额度为 10 时提醒过 80% 这一档
export type QuotaAlerts = Record<string, number>

const alertsOf = (value: unknown): QuotaAlerts | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const alerts: QuotaAlerts = {}
  for (const [threshold, quota] of Object.entries(value as Record<string, unknown>)) {
    if (/^\d{1,3}$/.test(threshold) && typeof quota === 'number' && Number.isFinite(quota)) alerts[threshold] = quota
  }
  return alerts
}

// 某一档对应的次数：额度乘以百分比向上取整，至少 1（额度 1 时 80% 也算 1 次）
export const usageForThreshold = (quota: number, threshold: number): number => Math.max(1, Math.ceil((quota * threshold) / 100))

export interface QuotaAlertState {
  quota: number
  used: number
  // 今天已经提醒过的阈值，还没有提醒过时是 null
  alerts: QuotaAlerts | null
}

export interface QuotaAlertDecision {
  // 这一次要发的那一档：跨过的几档里最高的那个（一次跳过两档时只发一句「已用完」）
  threshold: number
  // 认领之后写回用量行的完整记录
  alerts: QuotaAlerts
}

// 现在要不要提醒、提醒哪一档。同一档在同一个额度下每天只提醒一次——记录里记的是提醒当时的额度，
// 额度调整之后这一档对应的次数变了，就再提醒一次。不需要提醒时返回 null。纯函数，便于单独验证
export const decideQuotaAlert = (state: QuotaAlertState, thresholds: readonly number[] = DEFAULT_QUOTA_ALERT_THRESHOLDS): QuotaAlertDecision | null => {
  const recorded = state.alerts ?? {}
  const next: QuotaAlerts = { ...recorded }
  let highest = 0
  for (const threshold of thresholds) {
    if (state.used < usageForThreshold(state.quota, threshold)) continue
    if (recorded[String(threshold)] === state.quota) continue
    next[String(threshold)] = state.quota
    highest = threshold
  }
  return highest > 0 ? { threshold: highest, alerts: next } : null
}

interface CandidateRow {
  key_id: string
  key_prefix: string
  name: string
  conversions: string | number
  daily_conversion_quota: string | number
  quota_alerts: unknown
  owner_id: string | null
  owner_status: string | null
  owner_email: string | null
}

// 今天有用量、启用的、设了额度的密钥（连同主人的状态）
const listQuotaAlertCandidates = async (day: string): Promise<CandidateRow[]> => {
  const { rows } = await getDbPool().query<CandidateRow>(
    `SELECT d.key_id, d.key_prefix, k.name, d.conversions, k.daily_conversion_quota, d.quota_alerts,
            k.owner_id, u.status::text AS owner_status, u.email AS owner_email
       FROM api_usage_daily d
       JOIN api_keys k ON k.id = d.key_id
       LEFT JOIN users u ON u.id = k.owner_id
      WHERE d.day = $1 AND k.is_active = true AND k.daily_conversion_quota IS NOT NULL`,
    [day],
  )
  return rows
}

// 认领一条提醒：只有用量行上的记录还是读出来的那一份时才写回去。返回是不是这一次认领到的
export const claimQuotaAlerts = async (input: { apiKeyId: string; day: string; previous: QuotaAlerts | null; next: QuotaAlerts }): Promise<boolean> => {
  const result = await getDbPool().query(
    `UPDATE api_usage_daily SET quota_alerts = $4::jsonb, updated_at = now()
      WHERE key_id = $1 AND day = $2 AND quota_alerts IS NOT DISTINCT FROM $3::jsonb`,
    [input.apiKeyId, input.day, input.previous === null ? null : JSON.stringify(input.previous), JSON.stringify(input.next)],
  )
  return (result.rowCount ?? 0) > 0
}

export interface ClaimedQuotaAlert {
  apiKeyId: string
  keyPrefix: string
  name: string
  threshold: number
  quota: number
  used: number
  day: string
  resetsAt: string
  ownerId: string
  ownerEmail: string | null
}

export interface QuotaAlertScan {
  // 今天检查了多少把设了额度的密钥
  scanned: number
  // 这一次认领到的提醒，Worker 照着它发
  claimed: ClaimedQuotaAlert[]
  // 用够了但主人不存在或账号已停用、没提醒的密钥数
  skipped: number
}

// 扫一遍今天的用量，把该提醒的认领下来。主人不存在或账号已停用的不提醒，也不占掉这一档（换了主人之后还能提醒）
export const claimDueQuotaAlerts = async ({ now = new Date(), thresholds = quotaAlertThresholds() }: { now?: Date; thresholds?: readonly number[] } = {}): Promise<QuotaAlertScan> => {
  const timeZone = usageTimeZone()
  const day = dayKeyInTimeZone(now, timeZone)
  const resetsAt = nextDayStartInTimeZone(now, timeZone).toISOString()
  const rows = await listQuotaAlertCandidates(day)

  const claimed: ClaimedQuotaAlert[] = []
  let skipped = 0
  for (const row of rows) {
    const quota = normalizeDailyQuota(row.daily_conversion_quota)
    if (quota === null) continue
    const used = Math.floor(Number(row.conversions) || 0)
    const previous = alertsOf(row.quota_alerts)
    const decision = decideQuotaAlert({ quota, used, alerts: previous }, thresholds)
    if (!decision) continue
    if (!row.owner_id || row.owner_status !== 'active') {
      skipped += 1
      continue
    }
    const won = await claimQuotaAlerts({ apiKeyId: row.key_id, day, previous, next: decision.alerts })
    if (!won) continue
    claimed.push({
      apiKeyId: row.key_id,
      keyPrefix: row.key_prefix,
      name: row.name,
      threshold: decision.threshold,
      quota,
      used,
      day,
      resetsAt,
      ownerId: row.owner_id,
      ownerEmail: row.owner_email,
    })
  }
  return { scanned: rows.length, claimed, skipped }
}

// ── 保留期 ──

// 用量行默认留 400 天：查用量最多回看 90 天，留出对账的余量。0 表示不清理
export const DEFAULT_USAGE_RETENTION_DAYS = 400

// 保留天数：不小于 0 的整数；空表示用默认值；写了但不成规矩返回 null（由调用方告警）
const parseRetentionDays = (value: string | undefined): number | null => {
  if (value === undefined || value.trim() === '') return null
  const trimmed = value.trim()
  return /^\d{1,6}$/.test(trimmed) ? Number(trimmed) : null
}

export const parseUsageRetentionDays = (value: unknown): number =>
  parseRetentionDays(typeof value === 'string' ? value : undefined) ?? DEFAULT_USAGE_RETENTION_DAYS

let warnedInvalidRetention = false

// 读环境变量里的保留天数（每次调用都读：测试里会改它）。配错了回退默认值，并在第一次用到时告警
export const usageRetentionDays = (): number => {
  const parsed = parseRetentionDays(process.env.API_USAGE_RETENTION_DAYS)
  if (parsed !== null) return parsed
  const configured = String(process.env.API_USAGE_RETENTION_DAYS || '').trim()
  if (configured && !warnedInvalidRetention) {
    warnedInvalidRetention = true
    console.warn(`[api-usage] API_USAGE_RETENTION_DAYS 不是非负整数（${configured}），已回退默认值 ${DEFAULT_USAGE_RETENTION_DAYS} 天。`)
  }
  return DEFAULT_USAGE_RETENTION_DAYS
}

const DAY_MS = 86_400_000

// 早于这一天的用量行过了保留期（按统计时区的日键比较）
export const usageRetentionCutoff = (now: Date, retentionDays: number): string =>
  dayKeyInTimeZone(new Date(now.getTime() - retentionDays * DAY_MS), usageTimeZone())

export interface UsagePruneResult {
  retentionDays: number
  // 不清理时为 null
  beforeDay: string | null
  deleted: number
}

// 清理过了保留期的用量行：先查出 ID、再按 ID 一批一批删——不长时间锁表，也不会因为一句写错的条件删掉整张表。
// 返回删了多少行，由调用方留审计
export const pruneApiUsage = async ({
  now = new Date(),
  retentionDays = usageRetentionDays(),
  batchSize = 1000,
}: { now?: Date; retentionDays?: number; batchSize?: number } = {}): Promise<UsagePruneResult> => {
  if (retentionDays <= 0) return { retentionDays, beforeDay: null, deleted: 0 }
  const beforeDay = usageRetentionCutoff(now, retentionDays)
  const pool = getDbPool()
  let deleted = 0
  for (;;) {
    const batch = await pool.query<{ id: string }>(
      'SELECT id FROM api_usage_daily WHERE day < $1::text ORDER BY day, id LIMIT $2',
      [beforeDay, batchSize],
    )
    if (batch.rows.length === 0) break
    const result = await pool.query('DELETE FROM api_usage_daily WHERE id = ANY($1::uuid[]) AND day < $2::text', [
      batch.rows.map((row) => row.id),
      beforeDay,
    ])
    deleted += result.rowCount ?? 0
    if (batch.rows.length < batchSize) break
  }
  return { retentionDays, beforeDay, deleted }
}
