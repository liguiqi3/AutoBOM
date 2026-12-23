import { buildCandidateEvidence, classifyConfidence, isTiedCandidate, substituteSourceOf, type CandidateEvidence, type ConfidenceLevel, type SubstituteSource } from '@autobom/core'
import type { BomFile, BomRow, MatchingCandidate, MatchingRun, RuleVersion } from '@/payload-types'

import { getPayloadClient } from '@/lib/payload'
import type { User } from '@/payload-types'

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

const relationObject = <T extends { id: string }>(value: unknown): T | null =>
  value && typeof value === 'object' && 'id' in value ? (value as T) : null

export type MatchingRunDetailData = Awaited<ReturnType<typeof loadMatchingRunDetail>>

// 运行统计里的物料库快照（runMatching 写的 stats.materialLibrary）：名字、类型与修订号；早于物料库的运行没有
const materialLibraryOf = (stats: Record<string, unknown>): { name: string; kind: 'system' | 'private'; revision: number } | null => {
  const snapshot = stats.materialLibrary
  if (!snapshot || typeof snapshot !== 'object') return null
  const record = snapshot as Record<string, unknown>
  if (typeof record.name !== 'string') return null
  return {
    name: record.name,
    kind: record.kind === 'system' ? 'system' : 'private',
    revision: typeof record.revision === 'number' ? record.revision : 1,
  }
}

// 匹配运行详情：运行摘要、规则版本、得分来源分布、每行 Top1 候选与导出文件
export const loadMatchingRunDetail = async (id: string, user?: User | null) => {
  const payload = await getPayloadClient()
  // 授权在这一步完成：必须显式 overrideAccess: false——Local API 默认绕过访问控制（此前没有传，
  // 普通用户凭 URL 就能打开任何客户的匹配详情）。范围外与不存在一律视为不存在，由页面返回 404
  const allowed = await payload.findByID({ collection: 'matching-runs', id, user, depth: 0, overrideAccess: false }).catch(() => null)
  if (!allowed) return null
  // 授权通过后再带关系读一遍供页面展示；下面的候选以这个已授权的运行为条件
  const run = (await payload.findByID({ collection: 'matching-runs', id, depth: 2 })) as MatchingRun

  const bomFile = relationObject<BomFile>(run.bomFile)
  const ruleVersion = relationObject<RuleVersion>(run.ruleVersion)

  const [top1Candidates, runStats] = await Promise.all([
    payload.find({
      collection: 'matching-candidates',
      user,
      where: { and: [{ matchingRun: { equals: id } }, { rank: { equals: 1 } }] },
      sort: '-createdAt',
      limit: 200,
      depth: 1,
    }),
    payload.find({
      collection: 'matching-candidates',
      user,
      where: { matchingRun: { equals: id } },
      limit: 0,
    }),
  ])

  // Top1 候选的匹配来源分布（衡量主候选质量）
  const sourceCounts: Record<string, number> = {}
  for (const candidate of top1Candidates.docs as MatchingCandidate[]) {
    const source = candidate.matchSource || 'rule'
    sourceCounts[source] = (sourceCounts[source] || 0) + 1
  }

  const candidatesByRow = new Map<string, MatchingCandidate[]>()
  for (const candidate of top1Candidates.docs as MatchingCandidate[]) {
    const rowId = relationId(candidate.bomRow)
    candidatesByRow.set(rowId, [...(candidatesByRow.get(rowId) || []), candidate])
  }

  const stats = asRecord(run.stats)
  const conversionFileId = typeof stats.conversionFile === 'string' ? stats.conversionFile : ''
  const conversionFilename =
    typeof stats.conversionFilename === 'string' ? stats.conversionFilename : 'BOM转化结果.xlsx'

  return {
    run: {
      id: run.id,
      status: run.status,
      startedAt: run.startedAt || '',
      finishedAt: run.finishedAt || '',
      durationMs: run.durationMs || 0,
      errorMessage: run.errorMessage || '',
      triggeredBy: relationObject<{ id: string; email?: string }>(run.triggeredBy)?.email || relationId(run.triggeredBy) || '-',
      createdAt: run.createdAt,
    },
    bomFile: bomFile
      ? {
          id: bomFile.id,
          versionLabel: bomFile.versionLabel,
          parseStatus: bomFile.parseStatus,
          rowCount: bomFile.rowCount || 0,
          customerId: relationId(bomFile.customer),
          customerName: relationObject<{ id: string; name?: string }>(bomFile.customer)?.name || relationId(bomFile.customer),
        }
      : null,
    ruleVersion: ruleVersion
      ? { id: ruleVersion.id, versionCode: ruleVersion.versionCode, status: ruleVersion.status }
      : null,
    // 这次匹配对着哪个物料库（清单第 205 节）：按运行时记下的快照给——库被改名或删了之后也查得到当时是哪个库的第几版
    materialLibrary: materialLibraryOf(stats),
    stats: {
      rowCount: typeof stats.rowCount === 'number' ? stats.rowCount : 0,
      matchedRows: typeof stats.matchedRows === 'number' ? stats.matchedRows : 0,
      pendingRows: typeof stats.pendingRows === 'number' ? stats.pendingRows : 0,
      successRate: typeof stats.successRate === 'number' ? stats.successRate : 0,
      totalCandidates: runStats.totalDocs,
      top1BySource: sourceCounts,
      confidenceCounts: asRecord(stats.confidenceCounts) as Partial<Record<ConfidenceLevel, number>>,
      unmatchedReasonCounts: asRecord(stats.unmatchedReasonCounts) as Record<string, number>,
      // 首选是替代料的行数与各替代来源的行数（匹配运行写入）。升级之前完成的运行没有这两项：不能显示成「0 行」
      // （会被读成没有替代料行），所以另给一个「有没有记录」的标记，页面据实说明
      substituteStatsRecorded: typeof stats.substituteRows === 'number',
      substituteRows: typeof stats.substituteRows === 'number' ? stats.substituteRows : 0,
      substituteSourceCounts: asRecord(stats.substituteSourceCounts) as Partial<Record<SubstituteSource, number>>,
      // 这次运行采用的客户替代料策略（运行开始时的快照）
      substitutePolicy: (asRecord(stats.customerPreferences).substitutePolicy as string | undefined) || 'allow',
      // 首选并列的行数（同分的候选规格不同，置信降了一级）。升级之前完成的运行没有这一项：给 null，页面不显示成 0 行
      tiedRows: typeof stats.tiedRows === 'number' ? stats.tiedRows : null,
    },
    conversion: { conversionFileId, conversionFilename, exportedAt: typeof stats.exportedAt === 'string' ? stats.exportedAt : '' },
    top1: (top1Candidates.docs as MatchingCandidate[]).map((candidate) => {
      const row = relationObject<BomRow>(candidate.bomRow)
      const breakdown = asRecord(candidate.scoreBreakdown)
      const matchSource = (candidate.matchSource || 'rule') as 'pn' | 'precise' | 'gear' | 'rule' | 'truth'
      const confidence =
        breakdown.confidence === 'high' || breakdown.confidence === 'medium' || breakdown.confidence === 'low'
          ? (breakdown.confidence as ConfidenceLevel)
          : classifyConfidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
      const evidence = Array.isArray(breakdown.evidence)
        ? (breakdown.evidence as CandidateEvidence[])
        : buildCandidateEvidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
      return {
        id: candidate.id,
        rowId: relationId(candidate.bomRow),
        rowNo: row?.rowNo ?? null,
        refdes: row?.refdes || '',
        description: row?.description || '',
        materialCode: relationObject<{ id: string; materialCode?: string }>(candidate.material)?.materialCode || '',
        materialName: relationObject<{ id: string; normalizedName?: string }>(candidate.material)?.normalizedName || '',
        manufacturerPN: relationObject<{ id: string; manufacturerPN?: string }>(candidate.material)?.manufacturerPN || '',
        score: candidate.score,
        matchSource,
        // 这个首选是不是替代料（按候选自己的来源与得分明细判断，不依赖行上的标记）
        substituteSource: substituteSourceOf({ matchSource, scoreBreakdown: breakdown }),
        // 这个首选是不是并列的（同分的其它候选记在它的得分明细里）
        tied: isTiedCandidate({ scoreBreakdown: breakdown }),
        confidence,
        evidence,
        reasonSummary: candidate.reasonSummary || '',
        reviewStatus: candidate.reviewStatus || 'pending',
      }
    }),
  }
}
