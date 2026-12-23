import type { Payload, Where } from 'payload'
import type { SubstituteSource } from '@autobom/core'

import { getDbPool } from '@/lib/db/pool'
import { PublicError } from '@/lib/utils/errors'
import { ensureSystemLibrary, librarySnapshot } from '@/modules/materials'
import type { MaterialLibrary } from '@/payload-types'

import { applyCustomerPreferencesToPolicy, type CustomerMatchingPreferences } from './matchingPolicy'
import { resolveMatchingProfileForBom, type MatchingProfileView } from './matchingProfiles'
import { ensureDefaultRuleVersion, findCandidatesForRow, findCandidatesWithDiagnostics, loadRuleBundle } from './simpleMatcher'

export type RunMatchingInput = {
  bomFileId: string
  customerId: string
  ruleVersionId?: string
  triggeredBy?: string
  matchMode?: '性能优先' | 'MPN优先'
  customerName?: string
  needGearQuery?: boolean
  // 匹配方案：显式 ID；'default' 强制用系统默认策略；省略时按客户首选方案 → 客户默认 → 全局默认 → 系统默认
  matchingProfileId?: string | null
  // 物料库（清单第 205 节）：这次匹配对着哪个库跑。上传与重跑的入口已经核对过调用人用得了它；
  // 省略（早于物料库的调用）或库已经不在时用系统库
  materialLibraryId?: string | null
}

export type RunMatchingResult = {
  matchingRunId: string
  rowCount: number
  matchedRows: number
  pendingRows: number
  // 沿用了此前人工结论的行数（候选结果未变化的行）
  carriedReviews: number
  // 首选是替代料的行数（参数、档位、描述关键词、料号模糊找到的候选）
  substituteRows: number
  candidatesByRow: Map<string, Awaited<ReturnType<typeof findCandidatesForRow>>>
  // 本次运行用的匹配方案（null = 系统默认策略）
  matchingProfile: MatchingProfileView | null
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

type ReviewAction = 'confirm_candidate' | 'manual_bind' | 'reject_all' | 'mark_pending' | 'ignore_row' | 'reopen'
type ReviewStatus = 'confirmed' | 'rejected' | 'needs_review' | 'ignored'

type PreviousReview = {
  id: string
  bomRow: unknown
  action: ReviewAction
  comment?: string | null
  reviewedBy: unknown
  selectedMaterial: unknown
}

// 分页取完某次运行的全部文档
const collectAll = async <T>(payload: Payload, collection: 'bom-rows' | 'bom-row-reviews' | 'matching-candidates', where: Where, sort: string) => {
  const docs: T[] = []
  let page = 1
  for (;;) {
    const result = await payload.find({ collection, where, sort, limit: 500, page, depth: 0, overrideAccess: true })
    docs.push(...(result.docs as T[]))
    if (!result.hasNextPage) return docs
    page += 1
  }
}

// 上一次运行的人工结论：每行取最近一次确认，以及该行当时的候选物料序列（按名次）
const loadPreviousDecisions = async (payload: Payload, bomFileId: string) => {
  // 基准取最近一次成功完成的运行，而不是最近一次运行：中途失败的重跑只带着一部分沿用记录，
  // 拿它当基准会让失败点之后的行在下一轮重跑里丢掉人工结论
  const latestOf = (where: Where) =>
    payload.find({ collection: 'matching-runs', where, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
  const completed = await latestOf({ and: [{ bomFile: { equals: bomFileId } }, { status: { equals: 'completed' } }] })
  const run = completed.docs[0] || (await latestOf({ bomFile: { equals: bomFileId } })).docs[0]
  if (!run) return null
  const [reviews, candidates] = await Promise.all([
    collectAll<PreviousReview>(payload, 'bom-row-reviews', { matchingRun: { equals: run.id } }, '-reviewedAt'),
    collectAll<{ bomRow: unknown; material: unknown }>(payload, 'matching-candidates', { matchingRun: { equals: run.id } }, 'rank'),
  ])
  const latestReviewByRow = new Map<string, PreviousReview>()
  for (const review of reviews) {
    const rowId = relationId(review.bomRow)
    if (rowId && !latestReviewByRow.has(rowId)) latestReviewByRow.set(rowId, review)
  }
  const materialsByRow = new Map<string, string[]>()
  for (const candidate of candidates) {
    const rowId = relationId(candidate.bomRow)
    if (!rowId) continue
    const list = materialsByRow.get(rowId) || []
    list.push(relationId(candidate.material))
    materialsByRow.set(rowId, list)
  }
  return { latestReviewByRow, materialsByRow }
}

// 候选物料序列是否未变化。两轮都没有候选同样算未变化：
// 手工绑定、忽略这类结论不依赖候选，重跑后必须沿用（PRD §13.3）
const sameCandidateMaterials = (previous: string[] | undefined, next: string[]) => {
  const before = previous || []
  return before.length === next.length && before.every((material, index) => material === next[index])
}

// 确认结论对应的行状态（与人工确认的结论一致）。重新打开（阶段 3-3）不是结论：没有对应的行状态，
// 重跑后不沿用，行按本轮的候选结果回到待处理
const statusByAction: Record<ReviewAction, ReviewStatus | undefined> = {
  confirm_candidate: 'confirmed',
  manual_bind: 'confirmed',
  reject_all: 'rejected',
  mark_pending: 'needs_review',
  ignore_row: 'ignored',
  reopen: undefined,
}

// 一次匹配实际采用的策略：客户的匹配方案（首选 → 客户默认 → 全局默认 → 系统默认）叠加客户偏好（替代料策略、优选制造商）。
// 匹配方案在运行开始前解析一次，策略快照记进运行统计（可追溯、可复现）。
// 真实的匹配运行与发布前仿真共用这一个入口：仿真跑出来的，就是发布之后对同一份 BOM 真实匹配会得到的
export const resolveEffectivePolicy = async (payload: Payload, customerId: string, matchingProfileId?: string | null) => {
  const [matchingProfile, customerDoc] = await Promise.all([
    resolveMatchingProfileForBom(payload, { customerId, profileId: matchingProfileId }),
    payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null),
  ])
  const rawCustomer = customerDoc as { substitutePolicy?: unknown; preferredManufacturers?: Array<{ value?: string }> | null } | null
  const customerPreferences: CustomerMatchingPreferences | null = rawCustomer
    ? {
        substitutePolicy:
          rawCustomer.substitutePolicy === 'strict_pn' || rawCustomer.substitutePolicy === 'require_approval' || rawCustomer.substitutePolicy === 'allow'
            ? rawCustomer.substitutePolicy
            : 'allow',
        preferredManufacturers: Array.isArray(rawCustomer.preferredManufacturers)
          ? rawCustomer.preferredManufacturers.map((item) => String(item?.value ?? '').trim()).filter(Boolean)
          : [],
      }
    : null
  const effectivePolicy = applyCustomerPreferencesToPolicy(matchingProfile?.policy, customerPreferences)
  return { matchingProfile, customerPreferences, effectivePolicy }
}

// 这次运行对着哪个物料库：给了就按它取；库已经不在（被删）时退回系统库并记一条日志，不让匹配任务因此失败
export const resolveRunLibrary = async (payload: Payload, libraryId?: string | null): Promise<MaterialLibrary> => {
  const id = relationId(libraryId)
  if (!id) return ensureSystemLibrary(payload)
  const library = (await payload.findByID({ collection: 'material-libraries', id, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as MaterialLibrary | null
  if (library) return library
  console.warn(JSON.stringify({ level: 'warn', message: 'matching run: material library missing, falling back to the system library', libraryId: id }))
  return ensureSystemLibrary(payload)
}

// 对一个 BOM 文件执行完整匹配：新建 matching-run（追加历史）→ 逐行生成候选 → 回写行状态与统计
// 导入 Worker 与重跑匹配队列共用此入口，保证两条链路行为一致
export const runMatchingForBomFile = async (payload: Payload, input: RunMatchingInput): Promise<RunMatchingResult> => {
  const ruleVersion = input.ruleVersionId
    ? await payload.findByID({ collection: 'rule-versions', id: input.ruleVersionId, overrideAccess: true })
    : await ensureDefaultRuleVersion(payload, input.triggeredBy)
  // 这一条是写给调用方看的原因（经路由按 422 回）；导入 Worker 与重跑匹配的队列任务照旧按 error.message 记失败原因
  if (ruleVersion.status !== 'published') throw new PublicError('匹配只能使用已发布的规则版本。', 422)

  const { matchingProfile, customerPreferences, effectivePolicy } = await resolveEffectivePolicy(payload, input.customerId, input.matchingProfileId)
  // 物料库：这次匹配只在这个库里找候选。候选、复核结论记的物料都属于它
  // 没指定时沿用 BOM 上记的库（上传时选的；合并、拆分出来的 BOM 从来源 BOM 带过来），都没有就是系统库
  const bomLibraryId = relationId(
    (await payload.findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null))?.materialLibrary,
  )
  const materialLibrary = await resolveRunLibrary(payload, input.materialLibraryId || bomLibraryId || null)
  const materialLibrarySnapshot = librarySnapshot(materialLibrary)

  // 重跑前先读取上一次运行的人工结论（新运行一旦写入就会成为“上一次”）
  const previous = await loadPreviousDecisions(payload, input.bomFileId).catch(() => null)

  const matchingRun = await payload.create({
    collection: 'matching-runs',
    data: {
      bomFile: input.bomFileId,
      customer: input.customerId,
      ruleVersion: ruleVersion.id,
      // 与规则版本同一类留痕：这次匹配对着哪个物料库（名字与修订号另记在 stats 里，库被删或改名之后也查得到）
      materialLibrary: String(materialLibrary.id),
      status: 'running',
      startedAt: new Date().toISOString(),
      triggeredBy: input.triggeredBy,
      // 方案快照：之后方案或客户偏好被改或删除，这次运行用的是什么仍然查得到
      stats: {
        matchingProfileId: matchingProfile?.id ?? null,
        matchingProfileName: matchingProfile?.name ?? null,
        matchingPolicy: effectivePolicy ?? null,
        customerPreferences,
        materialLibrary: materialLibrarySnapshot,
      },
    },
    overrideAccess: true,
  })

  try {
    await payload.update({
      collection: 'bom-files',
      id: input.bomFileId,
      data: { parseStatus: 'matching' },
      overrideAccess: true,
    })

    // 规则包（分类规则 + 封装别名库）按本次运行的规则版本加载一次（P1-01）
    const ruleBundle = await loadRuleBundle(payload, ruleVersion.id)
    // 真值记录按客户一次预取（避免逐行 like 查询；P2-04 后续）
    const truthRecords = input.customerName
      ? (
          await payload.find({
            collection: 'truth-records',
            where: { inputSignature: { like: `${input.customerName}|%` } },
            limit: 1000,
            overrideAccess: true,
          })
        ).docs
      : undefined

    const rows = await collectAll<{ id: string; manufacturerPN?: string | null; packageRaw?: string | null; refdes?: string | null; description?: string | null; normalizedData?: unknown }>(
      payload,
      'bom-rows',
      { bomFile: { equals: input.bomFileId } },
      'rowNo',
    )

    let matchedRows = 0
    let pendingRows = 0
    let carriedReviews = 0
    // 首选是替代料的行数与各替代来源的行数（客户偏好「替代料策略」在复核台与运行摘要里用）
    let substituteRows = 0
    const substituteSourceCounts: Record<SubstituteSource, number> = { pn_fuzzy: 0, param_match: 0, gear: 0, descriptor: 0 }
    const confidenceCounts = { high: 0, medium: 0, low: 0 }
    const unmatchedReasonCounts: Record<string, number> = {}
    // 首选并列的行数（与别的规格不同的候选同分）：复核台的「并列」视图按行上的标记筛，这里的数进运行摘要
    let tiedRows = 0
    const rowDiagnosticsMap: Record<string, { topConfidence: string | null; unmatchedReason: string | null; substituteSource: SubstituteSource | null; topTied: boolean }> = {}
    const candidatesByRow = new Map<string, Awaited<ReturnType<typeof findCandidatesForRow>>>()
    const matchedRowIds: string[] = []
    const pendingRowIds: string[] = []
    // 沿用结论的行：按原结论回写状态，并把新运行中对应的候选标记为已确认/已驳回
    const statusByCarriedRow = new Map<string, ReviewStatus>()
    const confirmedCandidateIds: string[] = []
    const rejectedRowCandidateIds: string[] = []
    const reviewedAt = new Date().toISOString()
    const startedAt = Date.now()
    console.log(
      JSON.stringify({ level: 'info', message: 'matching run started', bomFileId: input.bomFileId, matchingRunId: matchingRun.id, rowCount: rows.length, ruleVersionId: ruleVersion.id }),
    )

    for (const row of rows) {
      const outcome = await findCandidatesWithDiagnostics(payload, row, {
        matchMode: input.matchMode || '性能优先',
        customerName: input.customerName,
        rules: ruleBundle,
        needGearQuery: input.needGearQuery,
        truthRecords,
        policy: effectivePolicy,
        libraries: [String(materialLibrary.id)],
      })
      const candidates = outcome.candidates
      candidatesByRow.set(row.id, candidates)
      rowDiagnosticsMap[row.id] = { topConfidence: outcome.topConfidence, unmatchedReason: outcome.unmatchedReason, substituteSource: outcome.substituteSource, topTied: outcome.topTied }
      if (outcome.topConfidence) confidenceCounts[outcome.topConfidence] += 1
      if (outcome.topTied) tiedRows += 1
      if (outcome.substituteSource) {
        substituteRows += 1
        substituteSourceCounts[outcome.substituteSource] += 1
      }
      if (outcome.unmatchedReason) {
        unmatchedReasonCounts[outcome.unmatchedReason] = (unmatchedReasonCounts[outcome.unmatchedReason] || 0) + 1
      }
      if (candidates.length > 0) {
        matchedRows += 1
        matchedRowIds.push(row.id)
      } else {
        pendingRows += 1
        pendingRowIds.push(row.id)
      }

      const createdCandidateIds: string[] = []
      for (const candidate of candidates) {
        const created = await payload.create({
          collection: 'matching-candidates',
          data: {
            matchingRun: matchingRun.id,
            bomRow: row.id,
            customer: input.customerId,
            ...candidate,
          },
          overrideAccess: true,
        })
        createdCandidateIds.push(created.id)
      }

      // 沿用人工结论：该行上一轮有人工结论，且本轮候选物料序列与上一轮完全一致（含两轮都为空）
      const decision = previous?.latestReviewByRow.get(row.id)
      if (decision && sameCandidateMaterials(previous?.materialsByRow.get(row.id), candidates.map((candidate) => candidate.material))) {
        const selectedMaterialId = relationId(decision.selectedMaterial)
        // reviewedBy 为必填：沿用原确认人；极端情况下取不到时记为触发本次重跑的人
        const reviewerId = relationId(decision.reviewedBy) || input.triggeredBy || ''
        const selectedIndex = candidates.findIndex((candidate) => candidate.material === selectedMaterialId)
        const selectedCandidateId = decision.action === 'confirm_candidate' && selectedIndex >= 0 ? createdCandidateIds[selectedIndex] : ''
        const newStatus = statusByAction[decision.action]
        if (newStatus) {
          await payload.create({
            collection: 'bom-row-reviews',
            data: {
              bomRow: row.id,
              matchingRun: matchingRun.id,
              customer: input.customerId,
              ...(selectedCandidateId ? { selectedCandidate: selectedCandidateId } : {}),
              ...(selectedMaterialId ? { selectedMaterial: selectedMaterialId } : {}),
              action: decision.action,
              comment: decision.comment || '',
              reviewedBy: reviewerId,
              reviewedAt,
            },
            // 这是系统沿用原结论，不是新的人工动作：原确认落库时已入审计，这里不再逐行记「创建」
            context: { skipAudit: true },
            overrideAccess: true,
          })
          carriedReviews += 1
          statusByCarriedRow.set(row.id, newStatus)
          if (selectedCandidateId) confirmedCandidateIds.push(selectedCandidateId)
          if (decision.action === 'reject_all') rejectedRowCandidateIds.push(...createdCandidateIds)
        }
      }
    }

    if (confirmedCandidateIds.length > 0) {
      await payload.update({
        collection: 'matching-candidates',
        data: { reviewStatus: 'confirmed', isSelected: true },
        where: { id: { in: confirmedCandidateIds } },
        overrideAccess: true,
      })
    }
    if (rejectedRowCandidateIds.length > 0) {
      await payload.update({
        collection: 'matching-candidates',
        data: { reviewStatus: 'rejected', isSelected: false },
        where: { id: { in: rejectedRowCandidateIds } },
        overrideAccess: true,
      })
    }

    // 行状态批量回写：有候选/无候选各一次 update；沿用结论的行按结论单独回写（不覆盖人工结果）
    const plainMatched = matchedRowIds.filter((id) => !statusByCarriedRow.has(id))
    const plainPending = pendingRowIds.filter((id) => !statusByCarriedRow.has(id))
    if (plainMatched.length > 0) {
      await payload.update({ collection: 'bom-rows', data: { currentStatus: 'matched' }, where: { id: { in: plainMatched } }, overrideAccess: true })
    }
    if (plainPending.length > 0) {
      await payload.update({ collection: 'bom-rows', data: { currentStatus: 'needs_review' }, where: { id: { in: plainPending } }, overrideAccess: true })
    }
    const byStatus = new Map<ReviewStatus, string[]>()
    for (const [rowId, status] of statusByCarriedRow) byStatus.set(status, [...(byStatus.get(status) || []), rowId])
    for (const [status, ids] of byStatus) {
      await payload.update({ collection: 'bom-rows', data: { currentStatus: status }, where: { id: { in: ids } }, overrideAccess: true })
    }

    // 一次批量把每行的置信分级、未匹配原因与「首选是不是替代料」写入 normalized_data.matchingDiagnostics（不覆盖原有解析字段）
    if (Object.keys(rowDiagnosticsMap).length > 0) {
      await getDbPool()
        .query(
          `UPDATE bom_rows AS br
              SET normalized_data = COALESCE(br.normalized_data, '{}'::jsonb) || jsonb_build_object('matchingDiagnostics', d.value)
             FROM jsonb_each($1::jsonb) AS d(key, value)
            WHERE br.id = d.key::uuid`,
          [JSON.stringify(rowDiagnosticsMap)],
        )
        .catch(() => undefined)
    }

    console.log(
      JSON.stringify({ level: 'info', message: 'matching run finished', bomFileId: input.bomFileId, matchingRunId: matchingRun.id, matchedRows, pendingRows, carriedReviews, substituteRows, durationMs: Date.now() - startedAt }),
    )

    const finishedAt = new Date()
    const durationMs = finishedAt.getTime() - new Date(matchingRun.createdAt).getTime()

    await payload.update({
      collection: 'matching-runs',
      id: matchingRun.id,
      data: {
        status: 'completed',
        finishedAt: finishedAt.toISOString(),
        durationMs,
        stats: {
          rowCount: rows.length,
          matchedRows,
          pendingRows,
          carriedReviews,
          successRate: rows.length > 0 ? matchedRows / rows.length : 0,
          confidenceCounts,
          unmatchedReasonCounts,
          tiedRows,
          substituteRows,
          substituteSourceCounts,
          // 方案与客户偏好快照要留着：这里的 stats 是整体覆盖写
          matchingProfileId: matchingProfile?.id ?? null,
          matchingProfileName: matchingProfile?.name ?? null,
          matchingPolicy: effectivePolicy ?? null,
          customerPreferences,
          // 物料库快照同上：这里的 stats 是整体覆盖写
          materialLibrary: materialLibrarySnapshot,
        },
      },
      overrideAccess: true,
    })

    // 这次明确选了库（重跑时换了库，或早于物料库的 BOM 第一次重跑）：记到 BOM 上，之后重跑默认沿用它
    if (input.materialLibraryId && String(materialLibrary.id) !== bomLibraryId) {
      await payload.update({ collection: 'bom-files', id: input.bomFileId, data: { materialLibrary: String(materialLibrary.id) }, overrideAccess: true }).catch(() => undefined)
    }

    return {
      matchingRunId: matchingRun.id,
      rowCount: rows.length,
      matchedRows,
      pendingRows,
      carriedReviews,
      substituteRows,
      candidatesByRow,
      matchingProfile,
    }
  } catch (error) {
    // 失败回写：运行置 failed 并记录错误信息，随后向上抛出由调用方决定任务状态
    const message = error instanceof Error ? error.message : String(error)
    await payload
      .update({
        collection: 'matching-runs',
        id: matchingRun.id,
        data: {
          status: 'failed',
          finishedAt: new Date().toISOString(),
          errorMessage: message,
        },
        overrideAccess: true,
      })
      .catch(() => undefined)
    throw error
  }
}

export const resolveCustomerName = async (payload: Payload, customerId: string): Promise<string> => {
  const customer = await payload
    .findByID({ collection: 'customers', id: customerId, overrideAccess: true })
    .catch(() => null)
  return customer?.name || relationId(customerId) || customerId
}
