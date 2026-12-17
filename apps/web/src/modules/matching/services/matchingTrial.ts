import { APIError } from 'payload'
import type { Payload } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'

import { matchingPolicySchema, resolveMatchingPolicy, type MatchingPolicy } from './matchingPolicy'
import { findCandidatesForRow, loadRuleBundle, type MatchingRuleBundle } from './simpleMatcher'

// 匹配方案的试跑对比（v0.19.0）：对一份 BOM 的前 N 行，分别用「基线策略」和「试跑策略」各跑一遍匹配器，
// 逐行对比候选差异。只读：不写 matching-runs、不写候选、不碰行状态。设计器里改方案时实时调用。
// 基线由调用方给（通常是客户当前生效的方案，或系统默认策略），保证「对比的是什么」在页面上说得清楚
const SIGN_IN_REQUIRED = '请先登录后再试跑匹配方案。'
const READ_DENIED = '当前账号没有「BOM：查看」权限。'
const BOM_MISSING = 'BOM 不存在。'
const BOM_NOT_READY = '这份 BOM 还没有匹配完成，不能试跑。'
const SCOPE_DENIED = '当前账号无权查看该客户的 BOM。'
const POLICY_INVALID = '匹配策略不合法。'

export const TRIAL_ROW_LIMIT = 50

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

export type TrialCandidateView = { material: string; score: number; matchSource: string; reason: string }
export type TrialRowResult = {
  rowId: string
  rowNo: number
  refdes: string
  description: string
  manufacturerPN: string
  baseline: TrialCandidateView[]
  trial: TrialCandidateView[]
  // 两种策略下候选的物料序列是否一致（只比物料，不比名次之外的分值）
  changed: boolean
  baselineCount: number
  trialCount: number
}
export type TrialRunResult = {
  bomFileId: string
  bomLabel: string
  rowCount: number
  changedRows: number
  // 基线有候选而方案没有 / 方案有而基线没有 的行数
  lostRows: number
  gainedRows: number
  baselineMatched: number
  trialMatched: number
  rows: TrialRowResult[]
  baselinePolicy: MatchingPolicy
  trialPolicy: MatchingPolicy
  materialNames: Record<string, string>
}

const validatePolicy = (value: unknown): MatchingPolicy => {
  const parsed = matchingPolicySchema.safeParse(value ?? {})
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    throw new APIError(`${POLICY_INVALID}${first?.path?.length ? `${first.path.join('.')}: ` : ''}${first?.message ?? ''}`, 422)
  }
  return parsed.data
}

const toView = (candidates: Awaited<ReturnType<typeof findCandidatesForRow>>): TrialCandidateView[] =>
  candidates.map((candidate) => ({ material: candidate.material, score: candidate.score, matchSource: candidate.matchSource, reason: candidate.reasonSummary }))

export const trialRunMatching = async (
  payload: Payload,
  input: { bomFileId: string; policy?: unknown; baselinePolicy?: unknown },
  user: Actor | null,
): Promise<TrialRunResult> => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(user, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const trialPolicy = validatePolicy(input.policy)
  const baselinePolicy = validatePolicy(input.baselinePolicy)

  const bomFile = await payload.findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!bomFile) throw new APIError(BOM_MISSING, 404)
  const customerId = relationId(bomFile.customer)
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
  if (bomFile.parseStatus !== 'completed') throw new APIError(BOM_NOT_READY, 422)

  // 与正式匹配同一套输入：最近一次运行的规则包、该客户的真值记录
  const [latestRun, customer, { docs }] = await Promise.all([
    payload.find({ collection: 'matching-runs', where: { bomFile: { equals: input.bomFileId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true }),
    payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null),
    payload.find({ collection: 'bom-rows', where: { bomFile: { equals: input.bomFileId } }, sort: 'rowNo', limit: TRIAL_ROW_LIMIT, depth: 0, overrideAccess: true }),
  ])
  const ruleVersionId = relationId(latestRun.docs[0]?.ruleVersion)
  const customerName = String(customer?.name ?? '')
  const [ruleBundle, truthRecords] = await Promise.all([
    ruleVersionId ? loadRuleBundle(payload, ruleVersionId).catch(() => undefined) : Promise.resolve(undefined),
    customerName
      ? payload.find({ collection: 'truth-records', where: { inputSignature: { like: `${customerName}|%` } }, limit: 1000, overrideAccess: true }).then((result) => result.docs as never)
      : Promise.resolve(undefined),
  ])
  const matchingOptions = { matchMode: '性能优先' as const, customerName, rules: ruleBundle as MatchingRuleBundle | undefined, truthRecords }

  const results: TrialRowResult[] = []
  for (const row of docs) {
    const matchable = {
      manufacturerPN: row.manufacturerPN,
      packageRaw: row.packageRaw,
      refdes: row.refdes,
      description: row.description,
      normalizedData: row.normalizedData,
    }
    const [baselineCandidates, trialCandidates] = await Promise.all([
      findCandidatesForRow(payload, matchable, { ...matchingOptions, policy: baselinePolicy }),
      findCandidatesForRow(payload, matchable, { ...matchingOptions, policy: trialPolicy }),
    ])
    const baseline = toView(baselineCandidates)
    const trial = toView(trialCandidates)
    results.push({
      rowId: String(row.id),
      rowNo: row.rowNo,
      refdes: row.refdes ?? '',
      description: row.description ?? '',
      manufacturerPN: row.manufacturerPN ?? '',
      baseline,
      trial,
      changed: baseline.map((candidate) => candidate.material).join('|') !== trial.map((candidate) => candidate.material).join('|'),
      baselineCount: baseline.length,
      trialCount: trial.length,
    })
  }

  // 一次把两边涉及的物料名读出来
  const materialIds = [...new Set(results.flatMap((row) => [...row.baseline, ...row.trial].map((candidate) => candidate.material)).filter(Boolean))]
  const materialNames: Record<string, string> = {}
  if (materialIds.length > 0) {
    const { docs: materials } = await payload.find({ collection: 'materials', where: { id: { in: materialIds } }, limit: materialIds.length, depth: 0, overrideAccess: true })
    for (const material of materials) materialNames[String(material.id)] = String(material.normalizedName || material.materialCode || '')
  }

  return {
    bomFileId: input.bomFileId,
    bomLabel: String(bomFile.versionLabel || bomFile.id),
    rowCount: results.length,
    changedRows: results.filter((row) => row.changed).length,
    lostRows: results.filter((row) => row.baselineCount > 0 && row.trialCount === 0).length,
    gainedRows: results.filter((row) => row.baselineCount === 0 && row.trialCount > 0).length,
    baselineMatched: results.filter((row) => row.baselineCount > 0).length,
    trialMatched: results.filter((row) => row.trialCount > 0).length,
    rows: results,
    baselinePolicy,
    trialPolicy,
    materialNames,
  }
}

export const TRIAL_MESSAGES = { POLICY_INVALID, BOM_NOT_READY, BOM_MISSING, SCOPE_DENIED, READ_DENIED, SIGN_IN_REQUIRED } as const
export { resolveMatchingPolicy }
