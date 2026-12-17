import {
  compareRunOutputs,
  evaluateBenchmarkGate,
  type BenchmarkGateResult,
  type ComparisonSummary,
  type CoreMatchSource,
  type RowMatchDiff,
  type RowMatchSnapshot,
} from '@autobom/core'
import type { Payload } from 'payload'

import type { BomFile, BomRow } from '@/payload-types'

import type { MatchingPolicy } from './matchingPolicy'
import { resolveEffectivePolicy } from './runMatching'
import { findCandidatesWithDiagnostics, pickTruthMatch, type MatchingRuleBundle, type TruthMatch } from './simpleMatcher'
import { checkRowsAgainstTruth, type TruthCheckedSide, type TruthCheckResult } from './truthCheck'

// 发布前仿真的计算部分（蓝图阶段 4 N4-03；清单第 139 节起每次仿真留档）：
// 在真实的 BOM 行上同时用「基线规则版本」与「草稿规则版本」各跑一遍匹配管线，汇总匹配率的变化与逐行差异。
// 这里只读、只算：不写候选、不建匹配运行、不改 BOM 行。留档、入队与发布门槛在 rules 模块（services/simulations）。
//
// 仿真与真实匹配（runMatchingForBomFile）走同一套做法：每份 BOM 按它的客户解析实际生效的匹配方案与客户偏好，
// 真值记录按客户一次预取。所以仿真看到的，就是发布之后对同一份 BOM 真实匹配会得到的。
// 仿真的只是匹配这一步：正则算子在导入时生效（导入器用当时运行的版本），草稿里改了算子要重新导入才看得到

export type SimulationRowInput = {
  row: BomRow
  context: SimulationBomContext
}

export type SimulationBomContext = {
  bomFileId: string
  versionLabel: string
  customerId: string
  customerName: string
  rowCount: number
  policy: MatchingPolicy | undefined
  truthRecords: TruthRecordLite[]
}

export type RuleSimulationReport = {
  rowCount: number
  summary: ComparisonSummary
  gate: BenchmarkGateResult
  // 有差异的行，按影响程度排（丢失命中 → 首选变化 → 新增命中 → 分值变化），再按行号
  diffs: RowMatchDiff[]
  // 草稿一侧每一行的结果（含首选依据）：差异表只列有变化的行，需要逐行核对时看这里。数据量大，不落库
  rows: RowMatchSnapshot[]
  // 基线一侧每一行的结果：拿真值表核对两边的结果时用
  baselineRows: RowMatchSnapshot[]
  // 拿真值表核对两边的结果：真值表对得上位号的行里，首选与真值表说的对不上的行
  truthCheck: TruthCheckResult
}

export type TruthRecordLite = { inputSignature: string; expectedMaterial?: string | { id: string } | null }

export const emptyRuleBundle = (): MatchingRuleBundle => ({ classification: [], packageAliases: new Map() })

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in value) return String((value as { id: unknown }).id)
  return String(value)
}
const relationName = (value: unknown) =>
  value && typeof value === 'object' && 'name' in value ? String((value as { name?: unknown }).name || '') : ''

// 一次仿真用到的 BOM 的上下文：客户、行数、实际生效的匹配策略与这个客户的真值记录（与真实匹配同样的取法）
export const loadSimulationBomContexts = async (payload: Payload, bomFileIds: string[]): Promise<SimulationBomContext[]> => {
  if (bomFileIds.length === 0) return []
  const found = await payload.find({
    collection: 'bom-files',
    where: { id: { in: bomFileIds } },
    limit: bomFileIds.length,
    depth: 1,
    overrideAccess: true,
  })
  const docs = new Map(found.docs.map((doc) => [String(doc.id), doc as BomFile]))
  const contexts: SimulationBomContext[] = []
  // 策略与真值都按客户算一次
  const policyByCustomer = new Map<string, MatchingPolicy | undefined>()
  const truthByCustomer = new Map<string, TruthRecordLite[]>()
  for (const bomFileId of bomFileIds) {
    const bom = docs.get(bomFileId)
    if (!bom) continue
    const customerId = relationId(bom.customer)
    const customerName = relationName(bom.customer)
    if (customerId && !policyByCustomer.has(customerId)) {
      // 解析不出策略（客户已删等）时按系统默认策略跑
      policyByCustomer.set(customerId, (await resolveEffectivePolicy(payload, customerId).catch(() => null))?.effectivePolicy)
    }
    if (customerName && !truthByCustomer.has(customerName)) {
      truthByCustomer.set(customerName, await loadTruthRecordsForCustomer(payload, customerName))
    }
    contexts.push({
      bomFileId,
      versionLabel: String(bom.versionLabel || bomFileId),
      customerId,
      customerName,
      rowCount: Number(bom.rowCount || 0),
      policy: customerId ? policyByCustomer.get(customerId) : undefined,
      truthRecords: customerName ? (truthByCustomer.get(customerName) ?? []) : [],
    })
  }
  return contexts
}

// 一次为一个客户取回多少条真值记录（runMatching 取真值记录时是同一个上限）：超过的部分不参与匹配，也不参与真值表核对
export const TRUTH_RECORDS_PER_CUSTOMER = 1000

export const loadTruthRecordsForCustomer = async (payload: Payload, customerName: string): Promise<TruthRecordLite[]> => {
  if (!customerName) return []
  const res = await payload
    .find({
      collection: 'truth-records',
      // 真值表没有客户名字段：按签名前缀「客户名|」查，与 runMatching 同一口径、同一个上限
      where: { inputSignature: { like: `${customerName}|%` } },
      limit: TRUTH_RECORDS_PER_CUSTOMER,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => ({ docs: [] }))
  return res.docs.map((doc) => ({
    inputSignature: String(doc.inputSignature || ''),
    expectedMaterial: doc.expectedMaterial,
  }))
}

const snapshotOf = (row: BomRow, outcome: Awaited<ReturnType<typeof findCandidatesWithDiagnostics>>): RowMatchSnapshot => {
  const top = outcome.candidates[0]
  return {
    rowId: String(row.id),
    rowNo: row.rowNo,
    refdes: row.refdes || '',
    description: row.description || '',
    topMaterialId: top?.material ?? null,
    topScore: top?.score ?? null,
    topSource: (top?.matchSource as CoreMatchSource | undefined) ?? null,
    topConfidence: outcome.topConfidence,
    unmatchedReason: outcome.unmatchedReason,
    candidateCount: outcome.candidates.length,
    evidence: top?.evidence,
  }
}

// 逐行各跑一遍基线与草稿：两边用同一份行、同一个匹配策略与同一批真值记录，只有规则包不同
export const compareRowsOnBothVersions = async (
  payload: Payload,
  input: { rows: SimulationRowInput[]; draftBundle: MatchingRuleBundle; baselineBundle: MatchingRuleBundle; maxRateDrop: number },
): Promise<RuleSimulationReport> => {
  const baselineSnaps: RowMatchSnapshot[] = []
  const draftSnaps: RowMatchSnapshot[] = []
  const materialIds = new Set<string>()
  // 每一行命中的真值记录：拿真值表核对两边的结果时用（与匹配器同一个取法）
  const truthByRow = new Map<string, TruthMatch | null>()

  for (const { row, context } of input.rows) {
    const truth = pickTruthMatch(context.truthRecords, row)
    truthByRow.set(String(row.id), truth)
    if (truth?.expectedMaterialId) materialIds.add(truth.expectedMaterialId)
    const shared = { matchMode: '性能优先' as const, customerName: context.customerName, truthRecords: context.truthRecords, policy: context.policy }
    const [baseOut, draftOut] = await Promise.all([
      findCandidatesWithDiagnostics(payload, row, { ...shared, rules: input.baselineBundle }),
      findCandidatesWithDiagnostics(payload, row, { ...shared, rules: input.draftBundle }),
    ])
    baselineSnaps.push(snapshotOf(row, baseOut))
    draftSnaps.push(snapshotOf(row, draftOut))
    if (baseOut.candidates[0]?.material) materialIds.add(baseOut.candidates[0].material)
    if (draftOut.candidates[0]?.material) materialIds.add(draftOut.candidates[0].material)
  }

  // 一次查出涉及的物料编码、名称与类别（期望物料也在内），差异表与真值核对里直接可读
  const materialMeta = new Map<string, { code: string; name: string; category: string }>()
  if (materialIds.size > 0) {
    const mats = await payload.find({
      collection: 'materials',
      where: { id: { in: [...materialIds] } },
      limit: materialIds.size,
      depth: 0,
      overrideAccess: true,
    })
    for (const mat of mats.docs) {
      materialMeta.set(String(mat.id), {
        code: String(mat.materialCode || ''),
        name: String(mat.normalizedName || ''),
        category: String(mat.category || ''),
      })
    }
  }
  const hydrate = (snaps: RowMatchSnapshot[]) =>
    snaps.map((snap) => {
      const meta = snap.topMaterialId ? materialMeta.get(snap.topMaterialId) : undefined
      return meta ? { ...snap, topMaterialCode: meta.code, topMaterialName: meta.name } : snap
    })

  const hydratedBaseline = hydrate(baselineSnaps)
  const hydratedDraft = hydrate(draftSnaps)
  const { summary, diffs } = compareRunOutputs(hydratedBaseline, hydratedDraft)
  const gate = evaluateBenchmarkGate(summary, { maxRateDrop: input.maxRateDrop })

  // 拿真值表核对：两边各核对一遍，任一边对不上就列出来
  const byRowOf = (snaps: RowMatchSnapshot[]) => new Map(snaps.map((snap) => [snap.rowId, snap]))
  const baselineByRow = byRowOf(hydratedBaseline)
  const draftByRow = byRowOf(hydratedDraft)
  const sideOf = (snap: RowMatchSnapshot | undefined): TruthCheckedSide => ({
    topMaterialId: snap?.topMaterialId ?? null,
    topMaterialCategory: snap?.topMaterialId ? (materialMeta.get(snap.topMaterialId)?.category ?? null) : null,
  })
  const truthCheck = checkRowsAgainstTruth(
    input.rows.map(({ row }) => {
      const rowId = String(row.id)
      return {
        rowId,
        rowNo: row.rowNo,
        refdes: row.refdes || '',
        description: row.description || '',
        truth: truthByRow.get(rowId) ?? null,
        sides: { baseline: sideOf(baselineByRow.get(rowId)), candidate: sideOf(draftByRow.get(rowId)) },
      }
    }),
    ['baseline', 'candidate'],
  )
  // 期望物料可能不在任何一份结果的首选里：这里把它查出来的编码与名称补到行上
  truthCheck.rows = truthCheck.rows.map((row) => {
    const meta = row.expectedMaterialId ? materialMeta.get(row.expectedMaterialId) : undefined
    return meta ? { ...row, expectedMaterialCode: meta.code, expectedMaterialName: meta.name } : row
  })

  return { rowCount: input.rows.length, summary, gate, diffs, rows: hydratedDraft, baselineRows: hydratedBaseline, truthCheck }
}
