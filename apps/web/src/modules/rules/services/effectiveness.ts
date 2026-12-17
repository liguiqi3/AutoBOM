import { APIError, type Payload } from 'payload'

import { can, deniedMessage } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { ClassificationRule, RuleVersion, User } from '@/payload-types'

// 规则有效性统计（蓝图阶段 4 N4-04）：
// 基于 matching_candidates.score_breakdown 与每行最新人工复核结论（bom_row_reviews），
// 聚合每条分类规则的命中次数、Top1 命中次数、人工确认次数、被人工推翻次数与推翻率，
// 同时汇总封装归一化匹配与真值策略的有效性，帮助规则维护者优先定位高推翻规则。

export type ClassificationRuleEffectiveness = {
  // 同一版本内同名规则合并成一行时为空
  ruleId: string | null
  // 合并了几条同名规则（1 表示精确到一条）
  groupSize: number
  ruleName: string
  category: string
  ruleVersionId: string
  versionCode: string
  enabled: boolean
  hitCount: number
  top1HitCount: number
  confirmedCount: number
  overriddenCount: number
  overrideRate: number | null
}

export type PackageMatchEffectiveness = {
  token: string
  hitCount: number
  top1HitCount: number
  confirmedCount: number
  overriddenCount: number
  overrideRate: number | null
}

export type StrategyEffectivenessRow = {
  source: string
  hitCount: number
  top1HitCount: number
  confirmedCount: number
  overriddenCount: number
  overrideRate: number | null
}

export type RuleEffectivenessReport = {
  ruleVersionId: string | null
  versions: Array<{ id: string; versionCode: string; status: string }>
  summary: {
    totalRules: number
    hitRules: number
    totalHits: number
    totalConfirmed: number
    totalOverridden: number
    overallOverrideRate: number | null
  }
  classificationRules: ClassificationRuleEffectiveness[]
  packageMatches: PackageMatchEffectiveness[]
  strategyBreakdown: StrategyEffectivenessRow[]
}

const calcRate = (overridden: number, confirmed: number) => {
  const decided = overridden + confirmed
  return decided > 0 ? overridden / decided : null
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String((value as { id: unknown }).id)
  return ''
}

export const loadRuleEffectiveness = async (
  payload: Payload,
  input: { ruleVersionId?: string | null; limit?: number; user?: User | null },
): Promise<RuleEffectivenessReport> => {
  const user = input.user ?? null
  if (!user) throw new APIError('请先登录。', 401)
  if (!can(user, 'rules.read')) throw new APIError(deniedMessage('rules.read'), 403)

  const ruleVersionId = input.ruleVersionId?.trim() || null
  const limit = Math.min(200, Math.max(10, input.limit ?? 100))

  const [versionsRes, rulesRes] = await Promise.all([
    payload.find({
      collection: 'rule-versions',
      sort: '-createdAt',
      limit: 50,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'classification-rules',
      ...(ruleVersionId ? { where: { ruleVersion: { equals: ruleVersionId } } } : {}),
      sort: 'priority',
      limit: 500,
      depth: 0,
      overrideAccess: true,
    }),
  ])

  const versions = (versionsRes.docs as RuleVersion[]).map((doc) => ({
    id: String(doc.id),
    versionCode: String(doc.versionCode || ''),
    status: String(doc.status || 'draft'),
  }))
  const versionCodeById = new Map(versions.map((v) => [v.id, v.versionCode]))

  const pool = getDbPool()
  const versionFilterSql = ruleVersionId ? 'AND mr.rule_version_id = $1::uuid' : ''
  const params = ruleVersionId ? [ruleVersionId] : []

  // 最新有效人工结论（跳过 reopen 以外的覆盖顺序：按每行每运行的最新一条 reviewed_at 判定当前结论）
  const latestReviewsCte = `
    WITH latest_reviews AS (
      SELECT DISTINCT ON (bom_row_id, matching_run_id)
        bom_row_id,
        matching_run_id,
        action,
        selected_candidate_id
      FROM bom_row_reviews
      ORDER BY bom_row_id, matching_run_id, reviewed_at DESC, created_at DESC
    )
  `

  // 1. 分类规则命中与推翻聚合（兼容历史只写 rule 名与新写入 ruleId 两种记录）
  const classAggRes = await pool.query<{
    run_version_id: string
    rule_id: string | null
    rule_name: string | null
    hit_count: number
    top1_hit_count: number
    confirmed_count: number
    overridden_count: number
  }>(
    `
    ${latestReviewsCte}
    SELECT
      mr.rule_version_id::text AS run_version_id,
      mc.score_breakdown -> 'ruleHit' ->> 'ruleId' AS rule_id,
      mc.score_breakdown -> 'ruleHit' ->> 'rule' AS rule_name,
      COUNT(*)::int AS hit_count,
      COUNT(*) FILTER (WHERE mc.rank = 1)::int AS top1_hit_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND lr.action = 'confirm_candidate' AND lr.selected_candidate_id = mc.id
      )::int AS confirmed_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND (
          lr.action IN ('reject_all', 'manual_bind')
          OR (lr.action = 'confirm_candidate' AND lr.selected_candidate_id IS DISTINCT FROM mc.id)
        )
      )::int AS overridden_count
    FROM matching_candidates mc
    JOIN matching_runs mr ON mr.id = mc.matching_run_id
    LEFT JOIN latest_reviews lr ON lr.bom_row_id = mc.bom_row_id AND lr.matching_run_id = mc.matching_run_id
    WHERE mc.score_breakdown -> 'ruleHit' IS NOT NULL
      ${versionFilterSql}
    GROUP BY 1, 2, 3
    `,
    params,
  )

  type Stat = { hit: number; top1: number; confirmed: number; overridden: number }
  const empty = (): Stat => ({ hit: 0, top1: 0, confirmed: 0, overridden: 0 })
  const add = (stat: Stat, other: Stat) => {
    stat.hit += other.hit
    stat.top1 += other.top1
    stat.confirmed += other.confirmed
    stat.overridden += other.overridden
  }
  const statOf = (row: { hit_count: number; top1_hit_count: number; confirmed_count: number; overridden_count: number }): Stat => ({
    hit: Number(row.hit_count || 0),
    top1: Number(row.top1_hit_count || 0),
    confirmed: Number(row.confirmed_count || 0),
    overridden: Number(row.overridden_count || 0),
  })
  // 两把钥匙都带上运行所用版本：同一名字的规则在别的版本里的命中不算到这个版本头上
  const statsById = new Map<string, Stat>()
  const statsByName = new Map<string, Stat>()
  for (const row of classAggRes.rows) {
    if (row.rule_id) {
      const key = `${row.run_version_id}|${row.rule_id}`
      add(statsById.get(key) ?? statsById.set(key, empty()).get(key)!, statOf(row))
    } else if (row.rule_name) {
      const key = `${row.run_version_id}|${row.rule_name}`
      add(statsByName.get(key) ?? statsByName.set(key, empty()).get(key)!, statOf(row))
    }
  }
  // 同一版本内的同名规则视为一组：只凭名字的命中（历史数据不记 ruleId）归属到这一组，合并成一行「名字 ×N」；
  // 带 ruleId 的命中仍精确到具体那一条，按各条加总进这一组
  const sameNameCount = new Map<string, number>()
  for (const rule of rulesRes.docs as ClassificationRule[]) {
    const key = `${relationId(rule.ruleVersion)}|${String(rule.name || '')}`
    sameNameCount.set(key, (sameNameCount.get(key) ?? 0) + 1)
  }

  let totalHits = 0
  let totalConfirmed = 0
  let totalOverridden = 0

  // 按（版本, 名字）归组：每组一行
  const groupKeyOf = (rule: ClassificationRule) => `${relationId(rule.ruleVersion)}|${String(rule.name || '')}`
  const groupKeys: string[] = []
  const groupMembers = new Map<string, ClassificationRule[]>()
  for (const rule of rulesRes.docs as ClassificationRule[]) {
    const key = groupKeyOf(rule)
    if (!groupMembers.has(key)) {
      groupMembers.set(key, [])
      groupKeys.push(key)
    }
    groupMembers.get(key)!.push(rule)
  }

  const classificationRules: ClassificationRuleEffectiveness[] = groupKeys
    .map((key) => {
      const members = groupMembers.get(key)!
      const first = members[0]
      const name = String(first.name || '')
      const rvId = relationId(first.ruleVersion)
      // 带 ruleId 的命中：各成员精确相加
      const byId = members.reduce(
        (acc, member) => {
          const stat = statsById.get(`${rvId}|${String(member.id)}`)
          if (stat) add(acc, stat)
          return acc
        },
        { hit: 0, top1: 0, confirmed: 0, overridden: 0 },
      )
      // 只凭名字的命中：归属到这一组（不摊到每一条上）
      const byName = statsByName.get(key)
      const hitCount = byId.hit + (byName?.hit ?? 0)
      const top1HitCount = byId.top1 + (byName?.top1 ?? 0)
      const confirmedCount = byId.confirmed + (byName?.confirmed ?? 0)
      const overriddenCount = byId.overridden + (byName?.overridden ?? 0)
      totalHits += hitCount
      totalConfirmed += confirmedCount
      totalOverridden += overriddenCount
      return {
        ruleId: members.length === 1 ? String(first.id) : null,
        groupSize: members.length,
        ruleName: name,
        category: String((first.outputs as Record<string, unknown> | undefined)?.category ?? name),
        ruleVersionId: rvId,
        versionCode: versionCodeById.get(rvId) || rvId,
        enabled: members.some((member) => member.enabled !== false),
        hitCount,
        top1HitCount,
        confirmedCount,
        overriddenCount,
        overrideRate: calcRate(overriddenCount, confirmedCount),
      }
    })
    .sort((a, b) => b.overriddenCount - a.overriddenCount || b.hitCount - a.hitCount || a.ruleName.localeCompare(b.ruleName))
    .slice(0, limit)

  // 2. 封装归一化匹配聚合
  const pkgAggRes = await pool.query<{
    token: string
    hit_count: number
    top1_hit_count: number
    confirmed_count: number
    overridden_count: number
  }>(
    `
    ${latestReviewsCte}
    SELECT
      mc.score_breakdown -> 'packageMatch' ->> 'material' AS token,
      COUNT(*)::int AS hit_count,
      COUNT(*) FILTER (WHERE mc.rank = 1)::int AS top1_hit_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND lr.action = 'confirm_candidate' AND lr.selected_candidate_id = mc.id
      )::int AS confirmed_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND (
          lr.action IN ('reject_all', 'manual_bind')
          OR (lr.action = 'confirm_candidate' AND lr.selected_candidate_id IS DISTINCT FROM mc.id)
        )
      )::int AS overridden_count
    FROM matching_candidates mc
    JOIN matching_runs mr ON mr.id = mc.matching_run_id
    LEFT JOIN latest_reviews lr ON lr.bom_row_id = mc.bom_row_id AND lr.matching_run_id = mc.matching_run_id
    WHERE mc.score_breakdown -> 'packageMatch' ->> 'material' IS NOT NULL
      ${versionFilterSql}
    GROUP BY 1
    ORDER BY overridden_count DESC, hit_count DESC
    LIMIT 30
    `,
    params,
  )

  const packageMatches: PackageMatchEffectiveness[] = pkgAggRes.rows.map((row) => ({
    token: row.token,
    hitCount: Number(row.hit_count || 0),
    top1HitCount: Number(row.top1_hit_count || 0),
    confirmedCount: Number(row.confirmed_count || 0),
    overriddenCount: Number(row.overridden_count || 0),
    overrideRate: calcRate(Number(row.overridden_count || 0), Number(row.confirmed_count || 0)),
  }))

  // 3. 按策略来源（truth / pn / precise / gear / rule）汇总命中与人工推翻
  const strategyAggRes = await pool.query<{
    source: string
    hit_count: number
    top1_hit_count: number
    confirmed_count: number
    overridden_count: number
  }>(
    `
    ${latestReviewsCte}
    SELECT
      COALESCE(mc.match_source::text, 'rule') AS source,
      COUNT(*)::int AS hit_count,
      COUNT(*) FILTER (WHERE mc.rank = 1)::int AS top1_hit_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND lr.action = 'confirm_candidate' AND lr.selected_candidate_id = mc.id
      )::int AS confirmed_count,
      COUNT(*) FILTER (
        WHERE mc.rank = 1 AND (
          lr.action IN ('reject_all', 'manual_bind')
          OR (lr.action = 'confirm_candidate' AND lr.selected_candidate_id IS DISTINCT FROM mc.id)
        )
      )::int AS overridden_count
    FROM matching_candidates mc
    JOIN matching_runs mr ON mr.id = mc.matching_run_id
    LEFT JOIN latest_reviews lr ON lr.bom_row_id = mc.bom_row_id AND lr.matching_run_id = mc.matching_run_id
    WHERE 1=1
      ${versionFilterSql}
    GROUP BY 1
    ORDER BY top1_hit_count DESC, hit_count DESC
    `,
    params,
  )

  const strategyBreakdown: StrategyEffectivenessRow[] = strategyAggRes.rows.map((row) => ({
    source: row.source,
    hitCount: Number(row.hit_count || 0),
    top1HitCount: Number(row.top1_hit_count || 0),
    confirmedCount: Number(row.confirmed_count || 0),
    overriddenCount: Number(row.overridden_count || 0),
    overrideRate: calcRate(Number(row.overridden_count || 0), Number(row.confirmed_count || 0)),
  }))

  return {
    ruleVersionId,
    versions,
    summary: {
      totalRules: rulesRes.totalDocs,
      hitRules: classificationRules.filter((r) => r.hitCount > 0).length,
      totalHits,
      totalConfirmed,
      totalOverridden,
      overallOverrideRate: calcRate(totalOverridden, totalConfirmed),
    },
    classificationRules,
    packageMatches,
    strategyBreakdown,
  }
}
