// 纯函数匹配领域核心的类型定义（平台蓝图 3.5 / N4-01、N4-02）。
// 本包零外部运行时依赖，禁止引用 payload / next / 数据库 / 应用代码（由 architecture.test.ts R2 强制守护）。

export type CoreMatchSource = 'pn' | 'precise' | 'gear' | 'rule' | 'truth'

export type ConfidenceLevel = 'high' | 'medium' | 'low'

export const UNMATCHED_REASONS = [
  'no_identifiable_fields',
  'pn_not_in_library',
  'params_insufficient',
  'filtered_by_lifecycle',
  'filtered_by_min_score',
  'strategy_disabled',
  'no_match_found',
] as const
export type UnmatchedReason = (typeof UNMATCHED_REASONS)[number]

export type EvidenceKind =
  | 'truth'
  | 'pn_exact'
  | 'pn_alias'
  | 'pn_fuzzy'
  | 'param_match'
  | 'package'
  | 'classification'
  | 'gear'
  | 'descriptor'
  | 'manufacturer'
  // 与别的规格不同的候选同分（并列，置信降一级；见 ties.ts）
  | 'tied'

// 替代料的四种来源（一个候选算不算替代料，判定在 substitutes.ts）
export const SUBSTITUTE_SOURCES = ['pn_fuzzy', 'param_match', 'gear', 'descriptor'] as const
export type SubstituteSource = (typeof SUBSTITUTE_SOURCES)[number]

export type CandidateEvidence = {
  kind: EvidenceKind
  label: string
  detail?: string
  scoreDelta?: number
}

export type CoreCandidate = {
  material: string
  rank: number
  score: number
  matchSource: CoreMatchSource
  reasonSummary: string
  scoreBreakdown: Record<string, unknown>
  confidence?: ConfidenceLevel
  evidence?: CandidateEvidence[]
}

export type DeterministicCandidateKey = {
  score: number
  packageExact?: boolean
  matchedParameters?: number
  // 物料库行序（导入顺序）：旧系统同规格选料≈库序首选，缺失视为最末
  libraryOrder?: number
  materialCode?: string
}

export type RowDiagnostics = {
  hasPN: boolean
  effectiveParamCount: number
  // 行上数值参数（阻值、容值、感值、耐压、功率）的个数。给了它才按它归因；没给的调用方沿用只看参数个数的口径
  valueParamCount?: number
  minParamRequired: number
  hasDescription: boolean
  disabledStrategies: string[]
  // 管线各阶段统计：用于把「无候选」精准归因到具体原因
  rawCandidateCount: number
  droppedByMaterialFilter: number
  droppedByMinScore: number
  stageHits: Record<string, number>
}

export type StrategyStage<TContext = unknown> = {
  id: string
  fallback?: boolean
  run: (ctx: TContext) => Promise<CoreCandidate[]> | CoreCandidate[]
}

export type PipelineResult = {
  candidates: CoreCandidate[]
  topConfidence: ConfidenceLevel | null
  // 首选是不是并列的（与别的规格不同的候选同分，置信已经降了一级）
  topTied: boolean
  unmatchedReason: UnmatchedReason | null
  // 这一行的首选是不是替代料（替代来源；不是替代料或没有候选时为 null）
  substituteSource: SubstituteSource | null
  diagnostics: RowDiagnostics
}
