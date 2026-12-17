// 匹配域给浏览器代码用的公开入口：只有不依赖 Node、数据库与 Payload 的部分（匹配方案的结构、常量与类型）。
// 客户端组件（'use client'）只能从这里导入——index.ts 带着集合配置，引用它会把 Payload 拉进浏览器包。
// matchingPolicy.ts 是纯 Zod Schema + 常量，浏览器与服务端共用

export {
  CONFIDENCE_META,
  SUBSTITUTE_SOURCES,
  UNMATCHED_REASON_META,
  UNMATCHED_REASONS,
  buildCandidateEvidence,
  classifyConfidence,
  compareRunOutputs,
  evaluateBenchmarkGate,
  isTiedCandidate,
  substituteSourceOf,
  tiedWithOf,
  type BenchmarkGateResult,
  type CandidateEvidence,
  type ComparisonSummary,
  type ConfidenceLevel,
  type RowMatchDiff,
  type RowMatchSnapshot,
  type SubstituteSource,
  type TieMember,
  type UnmatchedReason,
} from '@autobom/core'
export type { GoldenBenchmarkReport, GoldenCaseResult } from './services/benchmarkBaseline'
export type { RuleSimulationReport } from './services/ruleSimulation'
export {
  DEFAULT_MATCHING_POLICY,
  MATCHING_POLICY_PRESETS,
  MATCHING_STRATEGIES,
  MATCHING_STRATEGY_LABELS,
  emptyMatchingPolicy,
  isEmptyMatchingPolicy,
  matchingPolicySchema,
  resolveMatchingPolicy,
  type MatchingPolicy,
  type MatchingPolicyInput,
  type MatchingStrategy,
} from './services/matchingPolicy'
// 置信分级、未匹配原因、候选依据、匹配依据摘要的叫法按界面语言取（词典键 core.* / reason.*）
export {
  EVIDENCE_LABEL_KEYS,
  REASON_SUMMARY_KEYS,
  confidenceText,
  evidenceText,
  reasonSummaryText,
  unmatchedHintText,
  unmatchedReasonText,
} from './services/matchingLabels'
export type { TrialCandidateView, TrialRowResult, TrialRunResult } from './services/matchingTrial'
export type { MatchingProfileInput, MatchingProfileSummary, MatchingProfileView } from './services/matchingProfiles'
