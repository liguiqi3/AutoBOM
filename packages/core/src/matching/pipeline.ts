import { buildCandidateEvidence, classifyConfidence, classifyUnmatchedReason } from './explain'
import { topSubstituteSource } from './substitutes'
import { downgradeConfidence, isTiedGroup, tiedEvidence, tieMembersOf, topScoreGroup } from './ties'
import type {
  CoreCandidate,
  DeterministicCandidateKey,
  PipelineResult,
  RowDiagnostics,
  StrategyStage,
} from './types'

// 纯函数匹配管线与确定性算法（平台蓝图 3.5 / N4-01）。
// 零数据库 / Payload / Next 依赖：可单独测试、可插拔替换策略。

export const normalizePNText = (value: unknown) =>
  String(value ?? '')
    .replace(/^~\s*/, '')
    .replace(/\s*~$/, '')
    .replace(/["'‘’“”]/g, '')
    .trim()

export const normalizePNForSimilarity = (value: unknown) =>
  normalizePNText(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')

export const jaroWinklerSimilarity = (leftValue: unknown, rightValue: unknown) => {
  const left = normalizePNForSimilarity(leftValue)
  const right = normalizePNForSimilarity(rightValue)
  if (!left || !right) return 0
  if (left === right) return 1

  const matchWindow = Math.max(Math.floor(Math.max(left.length, right.length) / 2) - 1, 0)
  const leftMatches = new Array<boolean>(left.length).fill(false)
  const rightMatches = new Array<boolean>(right.length).fill(false)
  let matches = 0

  for (let i = 0; i < left.length; i += 1) {
    const start = Math.max(0, i - matchWindow)
    const end = Math.min(i + matchWindow + 1, right.length)
    for (let j = start; j < end; j += 1) {
      if (rightMatches[j] || left[i] !== right[j]) continue
      leftMatches[i] = true
      rightMatches[j] = true
      matches += 1
      break
    }
  }

  if (matches === 0) return 0

  const leftMatched: string[] = []
  const rightMatched: string[] = []
  for (let i = 0; i < left.length; i += 1) if (leftMatches[i]) leftMatched.push(left[i])
  for (let i = 0; i < right.length; i += 1) if (rightMatches[i]) rightMatched.push(right[i])

  let transpositions = 0
  for (let i = 0; i < leftMatched.length; i += 1) {
    if (leftMatched[i] !== rightMatched[i]) transpositions += 1
  }

  const jaro = (matches / left.length + matches / right.length + (matches - transpositions / 2) / matches) / 3
  let prefix = 0
  while (prefix < Math.min(4, left.length, right.length) && left[prefix] === right[prefix]) prefix += 1

  return Math.min(1, jaro + prefix * 0.1 * (1 - jaro))
}

// 两个料号「只差数字」：去掉分隔符之后一样长，字母的位置都对得上，不同的只有同一位上数字的取值
// （RC0603FR-0710KL 与 RC0603FR-0715KL、STM32F103C8T6 与 STM32F104C8T6）。结构化料号里的数字往往就是标称值，
// 这样的两只不是同一只料；编辑距离只差一位，Jaro-Winkler 却给出 0.98。模糊匹配认不认一只相近的料由下面的 fuzzyPNRelation
// 决定（只差数字的不在其中）；这个函数留着给分析与对照脚本分「只差数字」这一类
// 字母不同（O 与 0、后缀版本）、长度不同的不算：那些才轮到相似度去判断
export const differOnlyInDigits = (leftValue: unknown, rightValue: unknown): boolean => {
  const left = normalizePNForSimilarity(leftValue)
  const right = normalizePNForSimilarity(rightValue)
  if (left === right || left.length !== right.length) return false
  let digitDiff = false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? ''
    const b = right[index] ?? ''
    if (a === b) continue
    if (!(/\d/.test(a) && /\d/.test(b))) return false
    digitDiff = true
  }
  return digitDiff
}

// 模糊命中的两种情形（路线图第一组「模糊料号收紧」）：
// - spelling：写法不同但字符一样，只差分隔符、大小写、首尾的引号与波浪线（WR08X301 JTL 与 WR08X301JTL）；
// - suffix：一边比另一边多出结尾的一段（PDTC123YU 与 PDTC123YU-115、料号后面带着注记），包装后缀与被截断的料号都是这一种。
// 其余相近料号不算同一只料，不进候选：字母位不同的（精度 F 对 J、温度特性 G 对 J）、只差数字的、长度不同又不止是结尾多一段的
// （10K0 对 150K）——结构化料号里差一位往往就是另一只料，交给参数匹配与人工复核。空串与谁都不算
export type FuzzyPNRelation = 'spelling' | 'suffix'

export const fuzzyPNRelation = (leftValue: unknown, rightValue: unknown): FuzzyPNRelation | undefined => {
  const left = normalizePNForSimilarity(leftValue)
  const right = normalizePNForSimilarity(rightValue)
  if (!left || !right) return undefined
  if (left === right) return 'spelling'
  if (left.startsWith(right) || right.startsWith(left)) return 'suffix'
  return undefined
}

// 确定性决胜规则（PRD §15 可回放要求）：得分 → 封装一致 → 关参命中数 → 库序（早优先）→ 物料编码升序
export const compareDeterministicCandidates = (left: DeterministicCandidateKey, right: DeterministicCandidateKey) => {
  const scoreDiff = right.score - left.score
  if (scoreDiff !== 0) return scoreDiff
  const packageDiff = Number(Boolean(right.packageExact)) - Number(Boolean(left.packageExact))
  if (packageDiff !== 0) return packageDiff
  const matchedDiff = (right.matchedParameters || 0) - (left.matchedParameters || 0)
  if (matchedDiff !== 0) return matchedDiff
  const leftOrder = Number.isFinite(left.libraryOrder) ? (left.libraryOrder as number) : Number.MAX_SAFE_INTEGER
  const rightOrder = Number.isFinite(right.libraryOrder) ? (right.libraryOrder as number) : Number.MAX_SAFE_INTEGER
  if (leftOrder !== rightOrder) return leftOrder - rightOrder
  return String(left.materialCode || '').localeCompare(String(right.materialCode || ''))
}

export const mergeUniqueCandidate = (target: CoreCandidate[], candidate: CoreCandidate) => {
  const existingIndex = target.findIndex((item) => item.material === candidate.material)
  if (existingIndex >= 0) {
    if (candidate.score > target[existingIndex].score) {
      target[existingIndex] = { ...candidate, rank: target[existingIndex].rank }
    }
    return
  }
  target.push({ ...candidate, rank: target.length + 1 })
}

export type RunPipelineInput<TContext> = {
  context: TContext
  // 主策略列表（已按方案顺序排好并过滤掉禁用的）
  mainStages: StrategyStage<TContext>[]
  // 回退策略列表（只在当前候选列表为空时按顺序尝试）
  fallbackStages?: StrategyStage<TContext>[]
  // 后置评分（封装 / 分类规则 / 真值确认与冲突）
  postScore?: (candidates: CoreCandidate[]) => Promise<CoreCandidate[]> | CoreCandidate[]
  // 物料过滤与优选制造商加分
  materialFilter?: (candidates: CoreCandidate[]) => Promise<CoreCandidate[]> | CoreCandidate[]
  minScore: number
  limit: number
  baseDiagnostics: Omit<RowDiagnostics, 'rawCandidateCount' | 'droppedByMaterialFilter' | 'droppedByMinScore' | 'stageHits'>
}

// 策略管线统一编排：主策略依次执行合并去重 → 若空则按序跑回退策略 → 后置评分 → 物料过滤 → 最低得分门槛 → 按最终分数重排 → 并列判断 → 截断 → 标注依据与置信分级 / 未匹配归因
export const runStrategyPipeline = async <TContext>(input: RunPipelineInput<TContext>): Promise<PipelineResult> => {
  const candidates: CoreCandidate[] = []
  const stageHits: Record<string, number> = {}

  for (const stage of input.mainStages) {
    const hits = await stage.run(input.context)
    stageHits[stage.id] = hits.length
    for (const candidate of hits) mergeUniqueCandidate(candidates, candidate)
  }

  for (const stage of input.fallbackStages ?? []) {
    if (candidates.length > 0) break
    const hits = await stage.run(input.context)
    stageHits[stage.id] = hits.length
    for (const candidate of hits) mergeUniqueCandidate(candidates, candidate)
  }

  const rawCandidateCount = candidates.length
  const postScored = input.postScore ? await input.postScore(candidates) : candidates
  const afterMaterial = input.materialFilter ? await input.materialFilter(postScored) : postScored
  const droppedByMaterialFilter = Math.max(0, postScored.length - afterMaterial.length)

  const afterMinScore = afterMaterial.filter((candidate) => candidate.score >= input.minScore)
  const droppedByMinScore = Math.max(0, afterMaterial.length - afterMinScore.length)

  // 加分之后按最终分数重排：各策略交上来的候选是按它自己算的分数排好的，封装、规则、真值的加分与优选制造商的加分
  // 是在那之后加上去的，不重排的话排第一的可能不是分数最高的那一只，并列判断跟着取错「同分的一组」。
  // 最终分数相同的保持前面的先后：同分时谁在前只是先后顺序，没有分数上的依据
  const ordered = afterMinScore
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => right.candidate.score - left.candidate.score || left.index - right.index)
    .map((entry) => entry.candidate)

  // 并列判断在截断之前做：与首选同分的候选哪怕被数量上限截掉、界面上看不到，这一行也是「有几只规格不同的料同分」
  const ranked = ordered.map((candidate, index) => ({ ...candidate, rank: index + 1 }))
  const scoreGroup = topScoreGroup(ranked)
  const tied = isTiedGroup(scoreGroup)
  const tieMaterials = tied ? new Set(scoreGroup.map((candidate) => candidate.material)) : null

  const finalCandidates: CoreCandidate[] = ranked.slice(0, input.limit).map((candidate) => {
    // 并列的一组都降一级：它们同分，组里有规格不同的，哪一只都不比别的更有依据
    const tiedWith = tieMaterials?.has(candidate.material) ? tieMembersOf(candidate, scoreGroup) : []
    const confidence = classifyConfidence(candidate)
    const finalConfidence = tiedWith.length > 0 ? downgradeConfidence(confidence) : confidence
    const evidence = tiedWith.length > 0 ? [...buildCandidateEvidence(candidate), tiedEvidence(tiedWith)] : buildCandidateEvidence(candidate)
    return {
      ...candidate,
      confidence: finalConfidence,
      evidence,
      scoreBreakdown: {
        ...candidate.scoreBreakdown,
        ...(tiedWith.length > 0 ? { tiedWith } : {}),
        confidence: finalConfidence,
        evidence,
      },
    }
  })

  const diagnostics: RowDiagnostics = {
    ...input.baseDiagnostics,
    rawCandidateCount,
    droppedByMaterialFilter,
    droppedByMinScore,
    stageHits,
  }

  return {
    candidates: finalCandidates,
    topConfidence: finalCandidates[0]?.confidence ?? null,
    topTied: tied,
    unmatchedReason: finalCandidates.length === 0 ? classifyUnmatchedReason(diagnostics) : null,
    substituteSource: topSubstituteSource(finalCandidates),
    diagnostics,
  }
}
