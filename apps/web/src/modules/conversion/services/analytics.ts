import { APIError, type Payload } from 'payload'

import { translatorFor } from '@/i18n/language'
import { accessibleCustomerIds, can, canAccessCustomer, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { tryWithAdvisoryLock } from '@/lib/db/advisoryLock'
import { getDbPool } from '@/lib/db/pool'
import { sendEmail, sendImMessage } from '@/lib/messaging'
import { readSystemSettings } from '@/lib/settings'
import { isCronDue } from '@/lib/utils/cronMatch'
import { recordAudit } from '@/modules/platform'

// 报表洞察与定时报表服务（平台蓝图 4.8 / N7-04）：
//   1. 运营指标：转化量、平均匹配率、交付量、平均复核周期（小时）、SLA 准时率、逐日趋势
//   2. 质量指标：置信分级分布、未匹配原因分布、人工纠正率、高频未匹配物料补库建议
//   3. 人员指标：复核员吞吐量（确认 / 手工绑定 / 驳回）与被推翻率
//   4. 定时报表：手动或定时执行，通过统一消息层发送邮件（及可选 IM 摘要）并记审计

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type DailyTrendPoint = {
  date: string
  boms: number
  rows: number
  matchedRows: number
  matchRatePct: number
}

export type ReplenishmentSuggestion = {
  signature: string
  sampleDescription: string
  samplePackage: string
  occurrences: number
  // 这些行落在几份 BOM 里
  bomCount: number
  // 行上的主未匹配原因（同签名的行取出现最多的一个；没有诊断信息时为空）
  reason: string | null
  // 窗口内最后一次出现的行创建时间
  lastSeenAt: string | null
}

export type DailyQualityTrendPoint = {
  date: string
  boms: number
  rows: number
  matchedRows: number
  needsReviewRows: number
  manualOverrideCount: number
  matchRatePct: number
}

export type QualityBreakdownRow = {
  // customer：按客户；rule_version：按规则版本（匹配运行引用的版本）
  key: string
  name: string
  boms: number
  rows: number
  matchedRows: number
  matchRatePct: number
}

export type ReviewerMetricRow = {
  userId: string
  email: string
  reviewedRows: number
  confirmedCount: number
  manualBindCount: number
  rejectedCount: number
  overturnedCount: number
  overturnRatePct: number
}

export type AnalyticsReport = {
  windowDays: number
  generatedAt: string
  operations: {
    totalBoms: number
    completedBoms: number
    deliveredBoms: number
    totalRows: number
    averageMatchRatePct: number
    averageCycleHours: number | null
    slaOnTimeRatePct: number | null
    dailyTrend: DailyTrendPoint[]
  }
  quality: {
    confidenceBreakdown: { high: number; medium: number; low: number }
    // 窗口内当前待复核（没有候选）的行数；未匹配原因按这些行的诊断信息统计（不是按历史匹配运行累加）
    unmatchedRows: number
    unmatchedReasons: Array<{ reason: string; count: number }>
    manualOverrideCount: number
    totalReviewedRows: number
    manualOverrideRatePct: number
    topUnmatchedItems: ReplenishmentSuggestion[]
    // 逐日匹配质量趋势（v2.40.0）：按 BOM 创建日（UTC）统计，只含窗口内有 BOM 的日子
    dailyTrend: DailyQualityTrendPoint[]
    // 匹配质量按维度拆分（v2.41.0）：按客户、按规则版本
    breakdown: {
      byCustomer: QualityBreakdownRow[]
      byRuleVersion: QualityBreakdownRow[]
    }
  }
  reviewers: ReviewerMetricRow[]
}

export const loadAnalyticsReport = async (
  _payload: Payload,
  input: { user: Actor | null; windowDays?: number; customerId?: string },
): Promise<AnalyticsReport> => {
  if (!input.user) throw new APIError('请先登录后再查看统计报表。', 401)
  if (!can(input.user, 'bom.read')) throw new APIError(deniedMessage('bom.read'), 403)

  const windowDays = Math.max(1, Math.min(365, Number(input.windowDays || 30)))
  const allowAll = seesEverything(input.user)
  let scopedIds: string[] | null = null
  if (input.customerId) {
    if (!allowAll && !canAccessCustomer(input.user, input.customerId)) {
      throw new APIError('当前账号无权查看该客户的统计报表。', 403)
    }
    // 不是 UUID 的客户 ID 查不出任何数据：与列表接口一致回零统计，不让数据库的报错变成 500
    scopedIds = UUID.test(input.customerId) ? [input.customerId] : []
  } else if (!allowAll) {
    scopedIds = accessibleCustomerIds(input.user)
  }

  // 无任何客户权限时返回零统计
  if (scopedIds && scopedIds.length === 0) {
    return {
      windowDays,
      generatedAt: new Date().toISOString(),
      operations: {
        totalBoms: 0,
        completedBoms: 0,
        deliveredBoms: 0,
        totalRows: 0,
        averageMatchRatePct: 0,
        averageCycleHours: null,
        slaOnTimeRatePct: null,
        dailyTrend: [],
      },
      quality: {
        confidenceBreakdown: { high: 0, medium: 0, low: 0 },
        unmatchedRows: 0,
        unmatchedReasons: [],
        manualOverrideCount: 0,
        totalReviewedRows: 0,
        manualOverrideRatePct: 0,
        topUnmatchedItems: [],
        dailyTrend: [],
        breakdown: { byCustomer: [], byRuleVersion: [] },
      },
      reviewers: [],
    }
  }

  const pool = getDbPool()
  const sinceIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString()
  const baseParams: unknown[] = [sinceIso]
  const customerFilter = (alias: string) => {
    if (!scopedIds) return ''
    if (baseParams.length === 1) baseParams.push(scopedIds)
    return ` AND ${alias}.customer_id = ANY($2::uuid[])`
  }
  const bfFilter = customerFilter('bf')
  const brFilter = customerFilter('br')
  const mrFilter = customerFilter('mr')

  const [opsRes, trendRes, runStatsRes, unmatchedReasonRes, unmatchedRes, reviewerRes, qualityTrendRes, byCustomerRes, byRuleVersionRes] = await Promise.all([
    pool.query<{
      total_boms: number
      completed_boms: number
      delivered_boms: number
      total_rows: number
      avg_cycle_hours: number | null
      sla_total: number
      sla_on_time: number
    }>(
      `SELECT count(*)::int AS total_boms,
              count(*) FILTER (WHERE bf.parse_status = 'completed')::int AS completed_boms,
              count(*) FILTER (WHERE bf.lifecycle_status = 'delivered')::int AS delivered_boms,
              COALESCE(sum(bf.row_count), 0)::int AS total_rows,
              avg(EXTRACT(EPOCH FROM (bf.review_completed_at - bf.created_at)) / 3600.0)
                FILTER (WHERE bf.review_completed_at IS NOT NULL)::float8 AS avg_cycle_hours,
              count(*) FILTER (WHERE bf.review_due_at IS NOT NULL AND bf.review_completed_at IS NOT NULL)::int AS sla_total,
              count(*) FILTER (WHERE bf.review_due_at IS NOT NULL AND bf.review_completed_at IS NOT NULL AND bf.review_completed_at <= bf.review_due_at)::int AS sla_on_time
         FROM bom_files bf
        WHERE bf.created_at >= $1${bfFilter}`,
      baseParams,
    ),
    pool.query<{ day: string; boms: number; rows: number; matched_rows: number }>(
      `SELECT to_char(bf.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
              count(DISTINCT bf.id)::int AS boms,
              count(r.id)::int AS rows,
              count(r.id) FILTER (WHERE r.current_status IN ('matched', 'confirmed'))::int AS matched_rows
         FROM bom_files bf
         LEFT JOIN bom_rows r ON r.bom_file_id = bf.id
        WHERE bf.created_at >= $1${bfFilter}
        GROUP BY 1
        ORDER BY 1 ASC`,
      baseParams,
    ),
    pool.query<{ stats: Record<string, unknown> | null }>(
      `SELECT mr.stats
         FROM matching_runs mr
        WHERE mr.created_at >= $1 AND mr.status = 'completed'${mrFilter}`,
      baseParams,
    ),
    // 未匹配原因按当前待复核行的诊断信息统计（同一行重跑匹配不会重复计数；历史运行里的累加数留在匹配运行详情里）
    pool.query<{ reason: string; cnt: number }>(
      `SELECT COALESCE(NULLIF(trim(COALESCE(br.normalized_data->'matchingDiagnostics'->>'unmatchedReason', '')), ''), '') AS reason,
              count(*)::int AS cnt
         FROM bom_rows br
        WHERE br.created_at >= $1
          AND br.current_status = 'needs_review'${brFilter}
        GROUP BY 1
        ORDER BY cnt DESC`,
      baseParams,
    ),
    // 补料建议：按料号 / 客户编码 / 描述前缀归并当前待复核行，带涉及 BOM 数、主未匹配原因与最近出现时间
    pool.query<{ sig: string; sample_desc: string; sample_pkg: string; cnt: number; bom_cnt: number; reason: string | null; last_seen_at: Date | null }>(
      `SELECT COALESCE(NULLIF(trim(br.manufacturer_p_n), ''), NULLIF(trim(br.customer_part_number), ''), left(COALESCE(br.description, ''), 60)) AS sig,
              max(COALESCE(br.description, '')) AS sample_desc,
              max(COALESCE(br.package_raw, '')) AS sample_pkg,
              count(*)::int AS cnt,
              count(DISTINCT br.bom_file_id)::int AS bom_cnt,
              NULLIF(trim(mode() within group (order by COALESCE(br.normalized_data->'matchingDiagnostics'->>'unmatchedReason', ''))), '') AS reason,
              max(br.created_at) AS last_seen_at
         FROM bom_rows br
        WHERE br.created_at >= $1
          AND br.current_status = 'needs_review'${brFilter}
        GROUP BY 1
        HAVING COALESCE(NULLIF(trim(br.manufacturer_p_n), ''), NULLIF(trim(br.customer_part_number), ''), left(COALESCE(br.description, ''), 60)) <> ''
        ORDER BY cnt DESC, sig ASC
        LIMIT 15`,
      baseParams,
    ),
    pool.query<{
      user_id: string
      email: string
      reviewed_rows: number
      confirmed_cnt: number
      manual_bind_cnt: number
      rejected_cnt: number
      overturned_cnt: number
    }>(
      `WITH ordered AS (
         SELECT rv.id,
                rv.bom_row_id,
                rv.reviewed_by_id,
                rv.action::text AS decision_type,
                rv.created_at,
                lead(rv.action::text) OVER (PARTITION BY rv.bom_row_id ORDER BY rv.created_at ASC, rv.id ASC) AS next_decision,
                lead(rv.selected_material_id) OVER (PARTITION BY rv.bom_row_id ORDER BY rv.created_at ASC, rv.id ASC) AS next_material,
                rv.selected_material_id
           FROM bom_row_reviews rv
           JOIN bom_rows br ON br.id = rv.bom_row_id
          WHERE rv.created_at >= $1
            AND rv.action::text <> 'reopen'${brFilter}
       )
       SELECT o.reviewed_by_id AS user_id,
              COALESCE(u.email, o.reviewed_by_id::text) AS email,
              count(*)::int AS reviewed_rows,
              count(*) FILTER (WHERE o.decision_type = 'confirm_candidate')::int AS confirmed_cnt,
              count(*) FILTER (WHERE o.decision_type = 'manual_bind')::int AS manual_bind_cnt,
              count(*) FILTER (WHERE o.decision_type = 'reject_all')::int AS rejected_cnt,
              count(*) FILTER (
                WHERE o.next_decision IS NOT NULL
                  AND o.next_decision <> 'reopen'
                  AND (o.next_decision <> o.decision_type OR COALESCE(o.next_material::text, '') <> COALESCE(o.selected_material_id::text, ''))
              )::int AS overturned_cnt
         FROM ordered o
         LEFT JOIN users u ON u.id = o.reviewed_by_id
        WHERE o.reviewed_by_id IS NOT NULL
        GROUP BY o.reviewed_by_id, u.email
        ORDER BY reviewed_rows DESC`,
      baseParams,
    ),
    // 逐日匹配质量趋势：每份 BOM 按创建日（UTC）归到一天，统计当天的行数 / 已匹配 / 待复核，
    // 以及当天对这一天 BOM 的行做出来的人工改判（手工绑定 + 驳回，按复核记录的时间归日）
    pool.query<{ day: string; boms: number; rows: number; matched_rows: number; needs_review_rows: number; manual_override: number }>(
      `WITH day_rows AS (
         SELECT to_char(bf.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                count(DISTINCT bf.id)::int AS boms,
                count(r.id)::int AS rows,
                count(r.id) FILTER (WHERE r.current_status IN ('matched', 'confirmed'))::int AS matched_rows,
                count(r.id) FILTER (WHERE r.current_status = 'needs_review')::int AS needs_review_rows
           FROM bom_files bf
           LEFT JOIN bom_rows r ON r.bom_file_id = bf.id
          WHERE bf.created_at >= $1${bfFilter}
          GROUP BY 1
       ),
       day_manual AS (
         SELECT to_char(rv.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                count(*)::int AS manual_override
           FROM bom_row_reviews rv
           JOIN bom_rows br ON br.id = rv.bom_row_id
          WHERE rv.created_at >= $1
            AND rv.action::text IN ('manual_bind', 'reject_all')${brFilter}
          GROUP BY 1
       )
       SELECT d.day, d.boms, d.rows, d.matched_rows, d.needs_review_rows, COALESCE(m.manual_override, 0) AS manual_override
         FROM day_rows d
         LEFT JOIN day_manual m ON m.day = d.day
        ORDER BY d.day ASC`,
      baseParams,
    ),
    // 按客户拆分（v2.41.0）：每份 BOM 的客户名、BOM 数、行数、已匹配 / 确认行
    pool.query<{ customer_id: string | null; customer_name: string | null; boms: number; rows: number; matched_rows: number }>(
      `SELECT bf.customer_id::text AS customer_id,
              c.name AS customer_name,
              count(DISTINCT bf.id)::int AS boms,
              count(r.id)::int AS rows,
              count(r.id) FILTER (WHERE r.current_status IN ('matched', 'confirmed'))::int AS matched_rows
         FROM bom_files bf
         LEFT JOIN customers c ON c.id = bf.customer_id
         LEFT JOIN bom_rows r ON r.bom_file_id = bf.id
        WHERE bf.created_at >= $1${bfFilter}
        GROUP BY bf.customer_id, c.name
        ORDER BY count(r.id) DESC, c.name ASC`,
      baseParams,
    ),
    // 按规则版本拆分（v2.41.0）：每份 BOM 取最近一次已完成的匹配运行所引用的规则版本
    pool.query<{ rule_version_id: string | null; version_code: string | null; boms: number; rows: number; matched_rows: number }>(
      `WITH latest_run AS (
         SELECT DISTINCT ON (mr.bom_file_id) mr.bom_file_id, mr.rule_version_id
           FROM matching_runs mr
          WHERE mr.status = 'completed'
          ORDER BY mr.bom_file_id, mr.finished_at DESC NULLS LAST, mr.created_at DESC
       )
       SELECT lr.rule_version_id::text AS rule_version_id,
              rv.version_code AS version_code,
              count(DISTINCT bf.id)::int AS boms,
              count(r.id)::int AS rows,
              count(r.id) FILTER (WHERE r.current_status IN ('matched', 'confirmed'))::int AS matched_rows
         FROM bom_files bf
         JOIN latest_run lr ON lr.bom_file_id = bf.id
         LEFT JOIN rule_versions rv ON rv.id = lr.rule_version_id
         LEFT JOIN bom_rows r ON r.bom_file_id = bf.id
        WHERE bf.created_at >= $1${bfFilter}
        GROUP BY lr.rule_version_id, rv.version_code
        ORDER BY count(r.id) DESC, rv.version_code ASC NULLS LAST`,
      baseParams,
    ),
  ])

  const ops = opsRes.rows[0]
  const dailyTrend: DailyTrendPoint[] = trendRes.rows.map((r) => ({
    date: r.day,
    boms: Number(r.boms || 0),
    rows: Number(r.rows || 0),
    matchedRows: Number(r.matched_rows || 0),
    matchRatePct: r.rows > 0 ? Math.round((r.matched_rows / r.rows) * 1000) / 10 : 0,
  }))
  const sumRows = dailyTrend.reduce((a, b) => a + b.rows, 0)
  const sumMatched = dailyTrend.reduce((a, b) => a + b.matchedRows, 0)

  const confidenceBreakdown = { high: 0, medium: 0, low: 0 }
  for (const row of runStatsRes.rows) {
    const st = row.stats
    if (!st || typeof st !== 'object') continue
    const cc = st.confidenceCounts as Record<string, unknown> | undefined
    if (cc && typeof cc === 'object') {
      confidenceBreakdown.high += Number(cc.high || 0)
      confidenceBreakdown.medium += Number(cc.medium || 0)
      confidenceBreakdown.low += Number(cc.low || 0)
    }
  }

  const reviewers: ReviewerMetricRow[] = reviewerRes.rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    reviewedRows: Number(r.reviewed_rows || 0),
    confirmedCount: Number(r.confirmed_cnt || 0),
    manualBindCount: Number(r.manual_bind_cnt || 0),
    rejectedCount: Number(r.rejected_cnt || 0),
    overturnedCount: Number(r.overturned_cnt || 0),
    overturnRatePct: r.reviewed_rows > 0 ? Math.round((r.overturned_cnt / r.reviewed_rows) * 1000) / 10 : 0,
  }))

  const totalReviewedRows = reviewers.reduce((a, r) => a + r.reviewedRows, 0)
  const manualOverrideCount = reviewers.reduce((a, r) => a + r.manualBindCount + r.rejectedCount, 0)

  return {
    windowDays,
    generatedAt: new Date().toISOString(),
    operations: {
      totalBoms: Number(ops?.total_boms || 0),
      completedBoms: Number(ops?.completed_boms || 0),
      deliveredBoms: Number(ops?.delivered_boms || 0),
      totalRows: Number(ops?.total_rows || 0),
      averageMatchRatePct: sumRows > 0 ? Math.round((sumMatched / sumRows) * 1000) / 10 : 0,
      averageCycleHours:
        ops?.avg_cycle_hours !== null && ops?.avg_cycle_hours !== undefined
          ? Math.round(Number(ops.avg_cycle_hours) * 10) / 10
          : null,
      slaOnTimeRatePct:
        ops && ops.sla_total > 0 ? Math.round((ops.sla_on_time / ops.sla_total) * 1000) / 10 : null,
      dailyTrend,
    },
    quality: {
      confidenceBreakdown,
      unmatchedRows: unmatchedReasonRes.rows.reduce((sum, row) => sum + Number(row.cnt || 0), 0),
      unmatchedReasons: unmatchedReasonRes.rows
        .filter((row) => row.reason)
        .map((row) => ({ reason: row.reason, count: Number(row.cnt || 0) }))
        .sort((a, b) => b.count - a.count),
      manualOverrideCount,
      totalReviewedRows,
      manualOverrideRatePct:
        totalReviewedRows > 0 ? Math.round((manualOverrideCount / totalReviewedRows) * 1000) / 10 : 0,
      topUnmatchedItems: unmatchedRes.rows.map((r) => ({
        signature: r.sig,
        sampleDescription: r.sample_desc,
        samplePackage: r.sample_pkg,
        occurrences: Number(r.cnt || 0),
        bomCount: Number(r.bom_cnt || 0),
        reason: r.reason ?? null,
        lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
      })),
      breakdown: {
        byCustomer: byCustomerRes.rows.map((r) => ({
          key: r.customer_id ?? '',
          name: r.customer_name ?? '',
          boms: Number(r.boms || 0),
          rows: Number(r.rows || 0),
          matchedRows: Number(r.matched_rows || 0),
          matchRatePct: Number(r.rows || 0) > 0 ? Math.round((Number(r.matched_rows || 0) / Number(r.rows || 0)) * 1000) / 10 : 0,
        })),
        byRuleVersion: byRuleVersionRes.rows.map((r) => ({
          key: r.rule_version_id ?? '',
          name: r.version_code ?? '',
          boms: Number(r.boms || 0),
          rows: Number(r.rows || 0),
          matchedRows: Number(r.matched_rows || 0),
          matchRatePct: Number(r.rows || 0) > 0 ? Math.round((Number(r.matched_rows || 0) / Number(r.rows || 0)) * 1000) / 10 : 0,
        })),
      },
      dailyTrend: qualityTrendRes.rows.map((r) => ({
        date: r.day,
        boms: Number(r.boms || 0),
        rows: Number(r.rows || 0),
        matchedRows: Number(r.matched_rows || 0),
        needsReviewRows: Number(r.needs_review_rows || 0),
        manualOverrideCount: Number(r.manual_override || 0),
        matchRatePct: Number(r.rows || 0) > 0 ? Math.round((Number(r.matched_rows || 0) / Number(r.rows || 0)) * 1000) / 10 : 0,
      })),
    },
    reviewers,
  }
}

// 定时报表的邮件与 IM 摘要按报表配置上记的语言写（新建报表时取当时界面的语言；没有记的旧报表是中文）。
// 文字取自词典的 mail.report.*，纯文本、不带 HTML
export const formatReportText = (name: string, report: AnalyticsReport, locale?: string | null): string => {
  const say = translatorFor(locale)
  const lines = [
    // 统计窗口是 1 天时英文、法文、德文取单数词条（last 1 day）
    say('mail.report.heading', { name, n: report.windowDays }),
    say('mail.report.generatedAt', { time: report.generatedAt }),
    '',
    say('mail.report.operations', {
      total: report.operations.totalBoms,
      completed: report.operations.completedBoms,
      delivered: report.operations.deliveredBoms,
      rows: report.operations.totalRows,
      rate: report.operations.averageMatchRatePct,
    }),
    say('mail.report.quality', {
      high: report.quality.confidenceBreakdown.high,
      medium: report.quality.confidenceBreakdown.medium,
      low: report.quality.confidenceBreakdown.low,
      rate: report.quality.manualOverrideRatePct,
      overrides: report.quality.manualOverrideCount,
      reviewed: report.quality.totalReviewedRows,
    }),
    say('mail.report.reviewers', { reviewers: report.reviewers.length, rows: report.quality.totalReviewedRows }),
  ]
  return lines.join('\n')
}

export const scheduledReportSubject = (name: string, locale?: string | null): string => translatorFor(locale)('mail.report.subject', { name })

export const runScheduledReport = async (
  payload: Payload,
  input: { reportId: string; user: Actor | null },
) => {
  if (!input.user) throw new APIError('请先登录后再运行定时报表。', 401)
  if (!can(input.user, 'admin.access')) throw new APIError(deniedMessage('admin.access'), 403)

  const doc = await payload
    .findByID({ collection: 'scheduled-reports', id: input.reportId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!doc) throw new APIError('定时报表配置不存在。', 404)

  const customerId =
    doc.customer && typeof doc.customer === 'object' && 'id' in doc.customer
      ? String((doc.customer as { id: unknown }).id)
      : typeof doc.customer === 'string'
        ? doc.customer
        : undefined

  const report = await loadAnalyticsReport(payload, {
    user: input.user,
    windowDays: Number(doc.windowDays || 30),
    customerId,
  })
  const text = formatReportText(doc.name, report, doc.locale)
  const subject = scheduledReportSubject(doc.name, doc.locale)

  const recipients = Array.isArray(doc.recipients)
    ? doc.recipients.map((r) => String(r).trim()).filter(Boolean)
    : []
  let emailsSent = 0
  for (const to of recipients) {
    await sendEmail({ to, subject, text }).catch(() => undefined)
    emailsSent += 1
  }

  let imSent = false
  if (doc.notifyIm) {
    const settings = await readSystemSettings(payload)
    if (settings.enableImNotifications) {
      await sendImMessage({ title: subject, text }).catch(() => undefined)
      imSent = true
    }
  }

  const runSummary = {
    executedAt: new Date().toISOString(),
    windowDays: report.windowDays,
    totalBoms: report.operations.totalBoms,
    averageMatchRatePct: report.operations.averageMatchRatePct,
    emailsSent,
    imSent,
  }

  await payload.update({
    collection: 'scheduled-reports',
    id: doc.id,
    data: { lastRunAt: runSummary.executedAt, lastRunSummary: runSummary },
    overrideAccess: true,
    context: { skipAudit: true },
  })

  await recordAudit(payload, {
    actor: input.user.id ? String(input.user.id) : undefined,
    module: 'system',
    action: 'run_scheduled_report',
    targetType: 'scheduled-reports',
    targetId: String(doc.id),
    afterData: runSummary,
  })

  return { report, runSummary }
}

// 后台 Worker 定时扫描并执行到期的定时报表（N7-04 生产闭环）：
// 每分钟由 Worker 调用一次，通过 isCronDue 比对 cronExpression 与 lastRunAt，防止同一分钟重复发送。
// 多 Worker 同时到点时用一把数据库咨询锁让只有一个进入扫描与发送，其余这一轮直接跳过（清单第 209 节多实例准备）
export const SCHEDULED_REPORTS_LOCK_CLASS_ID = 2026122502
export const runDueScheduledReports = async (payload: Payload, now = new Date()) => {
  return tryWithAdvisoryLock(
    SCHEDULED_REPORTS_LOCK_CLASS_ID,
    'scheduled-reports',
    async () => {
      const list = await payload.find({
        collection: 'scheduled-reports',
        where: { isActive: { equals: true } },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      })
      const systemActor: NonNullable<Actor> = { roleCode: 'admin', dataScope: 'all', permissions: [] }
      let executed = 0
      let failed = 0
      for (const doc of list.docs) {
        if (!isCronDue(String(doc.cronExpression || ''), now, doc.lastRunAt)) continue
        try {
          await runScheduledReport(payload, { reportId: String(doc.id), user: systemActor })
          executed += 1
        } catch {
          failed += 1
        }
      }
      return { checked: list.docs.length, executed, failed, skipped: false }
    },
    () => ({ checked: 0, executed: 0, failed: 0, skipped: true }),
  )
}
