import type { CandidateEvidence, ConfidenceLevel, CoreMatchSource, UnmatchedReason } from './types'

export type RowMatchSnapshot = {
  rowId: string
  rowNo: number
  refdes?: string
  description?: string
  topMaterialId: string | null
  topMaterialCode?: string
  topMaterialName?: string
  topScore: number | null
  topSource: CoreMatchSource | null
  topConfidence: ConfidenceLevel | null
  unmatchedReason: UnmatchedReason | null
  candidateCount: number
  // 首选候选的结构化依据（有就带上，供界面展示与用例核对）
  evidence?: CandidateEvidence[]
}

export type RowDiffKind = 'gained' | 'lost' | 'changed' | 'score_changed' | 'unchanged'

export type RowMatchDiff = {
  rowId: string
  rowNo: number
  refdes: string
  description: string
  kind: RowDiffKind
  baseline: RowMatchSnapshot
  candidate: RowMatchSnapshot
  scoreDelta: number
}

export type ConfidenceCounts = Record<ConfidenceLevel, number>

export type ComparisonSummary = {
  totalRows: number
  baselineMatched: number
  candidateMatched: number
  baselineRate: number
  candidateRate: number
  // candidateRate - baselineRate（例如 +0.05 表示上升 5 个百分点）
  rateDelta: number
  gained: number
  lost: number
  changed: number
  scoreChanged: number
  unchanged: number
  baselineConfidence: ConfidenceCounts
  candidateConfidence: ConfidenceCounts
}

export type ComparisonResult = {
  summary: ComparisonSummary
  // 仅包含有差异的行，按影响严重度排序（lost → changed → gained → score_changed），再按行号
  diffs: RowMatchDiff[]
}

export type BenchmarkGateOptions = {
  // 允许的最大匹配率下降幅度（0–1，默认 0 表示匹配率不允许下降）
  maxRateDrop?: number
  // 最低匹配率硬底线（可选，0–1）
  minMatchRate?: number
}

export type BenchmarkGateResult = {
  passed: boolean
  reasons: string[]
  baselineRate: number
  candidateRate: number
  rateDelta: number
}

const DIFF_SEVERITY: Record<RowDiffKind, number> = {
  lost: 0,
  changed: 1,
  gained: 2,
  score_changed: 3,
  unchanged: 4,
}

const emptyConfidence = (): ConfidenceCounts => ({ high: 0, medium: 0, low: 0 })

const classifyRowDiff = (baseline: RowMatchSnapshot, candidate: RowMatchSnapshot): RowDiffKind => {
  const bHit = Boolean(baseline.topMaterialId)
  const cHit = Boolean(candidate.topMaterialId)
  if (!bHit && !cHit) return 'unchanged'
  if (!bHit && cHit) return 'gained'
  if (bHit && !cHit) return 'lost'
  if (baseline.topMaterialId !== candidate.topMaterialId) return 'changed'
  if ((baseline.topScore ?? 0) !== (candidate.topScore ?? 0)) return 'score_changed'
  return 'unchanged'
}

// 对比两次匹配输出（如线上规则版本 vs 草稿规则版本，或重构前基线 vs 重构后结果）
export const compareRunOutputs = (
  baselineRows: RowMatchSnapshot[],
  candidateRows: RowMatchSnapshot[],
): ComparisonResult => {
  const candidateById = new Map(candidateRows.map((row) => [row.rowId, row]))
  const baselineConfidence = emptyConfidence()
  const candidateConfidence = emptyConfidence()

  let baselineMatched = 0
  let candidateMatched = 0
  let gained = 0
  let lost = 0
  let changed = 0
  let scoreChanged = 0
  let unchanged = 0
  const diffs: RowMatchDiff[] = []

  for (const base of baselineRows) {
    const cand: RowMatchSnapshot = candidateById.get(base.rowId) ?? {
      rowId: base.rowId,
      rowNo: base.rowNo,
      refdes: base.refdes,
      description: base.description,
      topMaterialId: null,
      topScore: null,
      topSource: null,
      topConfidence: null,
      unmatchedReason: null,
      candidateCount: 0,
    }
    if (base.topMaterialId) baselineMatched += 1
    if (cand.topMaterialId) candidateMatched += 1
    if (base.topConfidence) baselineConfidence[base.topConfidence] += 1
    if (cand.topConfidence) candidateConfidence[cand.topConfidence] += 1

    const kind = classifyRowDiff(base, cand)
    if (kind === 'gained') gained += 1
    else if (kind === 'lost') lost += 1
    else if (kind === 'changed') changed += 1
    else if (kind === 'score_changed') scoreChanged += 1
    else unchanged += 1

    if (kind !== 'unchanged') {
      diffs.push({
        rowId: base.rowId,
        rowNo: base.rowNo,
        refdes: base.refdes || cand.refdes || '',
        description: base.description || cand.description || '',
        kind,
        baseline: base,
        candidate: cand,
        scoreDelta: (cand.topScore ?? 0) - (base.topScore ?? 0),
      })
    }
  }

  diffs.sort((a, b) => DIFF_SEVERITY[a.kind] - DIFF_SEVERITY[b.kind] || a.rowNo - b.rowNo)

  const totalRows = baselineRows.length
  const baselineRate = totalRows > 0 ? baselineMatched / totalRows : 0
  const candidateRate = totalRows > 0 ? candidateMatched / totalRows : 0

  return {
    summary: {
      totalRows,
      baselineMatched,
      candidateMatched,
      baselineRate,
      candidateRate,
      rateDelta: candidateRate - baselineRate,
      gained,
      lost,
      changed,
      scoreChanged,
      unchanged,
      baselineConfidence,
      candidateConfidence,
    },
    diffs,
  }
}

// 基准闸门判定：用于发布前仿真预警与 CI 匹配率不回退检查
export const evaluateBenchmarkGate = (
  summary: ComparisonSummary,
  options: BenchmarkGateOptions = {},
): BenchmarkGateResult => {
  const maxRateDrop = options.maxRateDrop ?? 0
  const reasons: string[] = []
  const drop = summary.baselineRate - summary.candidateRate
  if (drop > maxRateDrop + 1e-9) {
    reasons.push(
      `匹配率下降 ${(drop * 100).toFixed(2)}%（基线 ${(summary.baselineRate * 100).toFixed(2)}% → 候选 ${(summary.candidateRate * 100).toFixed(2)}%），超过允许阈值 ${(maxRateDrop * 100).toFixed(2)}%`,
    )
  }
  if (typeof options.minMatchRate === 'number' && summary.candidateRate + 1e-9 < options.minMatchRate) {
    reasons.push(
      `候选匹配率 ${(summary.candidateRate * 100).toFixed(2)}% 低于最低基准 ${(options.minMatchRate * 100).toFixed(2)}%`,
    )
  }
  return {
    passed: reasons.length === 0,
    reasons,
    baselineRate: summary.baselineRate,
    candidateRate: summary.candidateRate,
    rateDelta: summary.rateDelta,
  }
}
