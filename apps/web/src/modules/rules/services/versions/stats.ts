import type { PayloadRequest } from 'payload'

import { getDbPool } from '@/lib/db/pool'

export type RuleFamilyCounts = { 'classification-rules': number; 'package-rules': number; 'regex-patterns': number }
export type RuleVersionStats = { activeVersionId: string; counts: Map<string, RuleFamilyCounts> }

const emptyCounts = (): RuleFamilyCounts => ({ 'classification-rules': 0, 'package-rules': 0, 'regex-patterns': 0 })

const load = async (): Promise<RuleVersionStats> => {
  const pool = getDbPool()
  const grouped = 'SELECT rule_version_id, count(*) as n FROM $1 GROUP BY 1'
  const [classification, packages, patterns, active] = await Promise.all([
    pool.query<{ rule_version_id: string; n: string }>(grouped.replace('$1', 'classification_rules')),
    pool.query<{ rule_version_id: string; n: string }>(grouped.replace('$1', 'package_rules')),
    pool.query<{ rule_version_id: string; n: string }>(grouped.replace('$1', 'regex_patterns')),
    // 多个已发布版本并存时，publishedAt 最新的才是匹配运行采用的版本
    pool.query<{ id: string }>(
      "SELECT id FROM rule_versions WHERE status = 'published' AND published_at IS NOT NULL ORDER BY published_at DESC LIMIT 1",
    ),
  ])

  const counts = new Map<string, RuleFamilyCounts>()
  const bump = (rows: { rule_version_id: string; n: string }[], key: keyof RuleFamilyCounts) => {
    for (const row of rows) {
      const entry = counts.get(row.rule_version_id) ?? emptyCounts()
      entry[key] = Number(row.n)
      counts.set(row.rule_version_id, entry)
    }
  }
  bump(classification.rows, 'classification-rules')
  bump(packages.rows, 'package-rules')
  bump(patterns.rows, 'regex-patterns')

  return { activeVersionId: active.rows[0]?.id ?? '', counts }
}

// 各规则版本的三类规则条数与「运行采用的版本」，四条聚合 SQL 一次取完。不在请求上下文里的调用方（没有请求可挂缓存）直接用这个
export const readRuleVersionStats = (): Promise<RuleVersionStats> => load()

// 同一个请求里的多个文档共用同一份结果（挂在请求上下文里）：列表页一次渲染多少个版本都只查四条 SQL
export const loadRuleVersionStats = (req: PayloadRequest): Promise<RuleVersionStats> => {
  const context = req.context as { ruleVersionStats?: Promise<RuleVersionStats> }
  if (!context.ruleVersionStats) {
    // 失败了就把缓存清掉，下次重新查，而不是一直拿着一个失败的 Promise
    context.ruleVersionStats = readRuleVersionStats().catch((error: unknown) => {
      delete context.ruleVersionStats
      throw error
    })
  }
  return context.ruleVersionStats
}

export const countsOf = (stats: RuleVersionStats, versionId: string): RuleFamilyCounts => stats.counts.get(versionId) ?? emptyCounts()
