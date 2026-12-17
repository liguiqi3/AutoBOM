import type { Payload, PayloadRequest } from 'payload'
import { APIError } from 'payload'
import type { RowMatchSnapshot } from '@autobom/core'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { readSystemSettings } from '@/lib/settings'
import type { BomFile, RuleVersion, User } from '@/payload-types'
import { compareRowsOnBothVersions, emptyRuleBundle, loadRuleBundle, loadSimulationBomContexts, type SimulationRowInput } from '@/modules/matching'

import { ruleSetFingerprint } from './fingerprint'
import { decidePublishGate, toGateSettings, type GateSimulation, type PublishGateSettings, type PublishGateVerdict } from './gate'
import { insertSimulationRows, storedSideOf, type StoredSide, type StoredSimulationRow } from './rows'

// 发布前仿真的留档与发布门槛（清单第 139 节）。
//   发起（createRuleSimulation）：核对权限与样本，建一条「排队中」的仿真记录，并与入队放进同一个事务；
//   执行（runRuleSimulation，Worker 的 rule-simulation 任务）：整份 BOM 地跑，两边各一遍，结果回填到记录，逐行差异整批写入；
//   判定（evaluatePublishGate）：发布时由集合钩子调用（enforceVersionLifecycle），后台与接口共用。
// 仿真全程只读：只调用匹配器的查询，不建匹配运行、不写候选、不改 BOM 行与已有的结论

// 队列任务名：挂在 matching-queue 上（它就是匹配的计算）。任务编号跟着记录的 ID 走，一份记录只处理一次
export const RULE_SIMULATION_JOB = 'rule-simulation'
// 一次仿真最多比较多少行：开发库里最近的 20 份 BOM（3,290 行）量到每行约 17 毫秒（两个版本各跑一遍），五千行约一分半钟
export const RULE_SIMULATION_MAX_ROWS = 5000
// 一次仿真最多带多少份 BOM（也是系统设置里固定样本清单的上限）
export const RULE_SIMULATION_MAX_BOMS = 20
// 逐行差异最多留多少行（按影响程度排，丢失命中在前）；各类的准确行数记在记录上，不受这个上限影响
export const RULE_SIMULATION_MAX_STORED_DIFFS = 2000
// 拿真值表核对、对不上的行最多留多少行（先列最该看的：期望物料不一致、类别冲突、没有候选）；准确的行数记在汇总里
export const RULE_SIMULATION_MAX_STORED_TRUTH_ROWS = 2000

export type SimulationSample = { bomFileId: string; versionLabel: string; customerName: string; rowCount: number; comparedRows?: number }

type SimulationRecord = {
  id: string
  draftVersion: string | { id: string }
  baselineVersion: string | { id: string } | null
  status: 'queued' | 'running' | 'completed' | 'failed'
  sampleSource: 'preset' | 'latest' | 'custom'
  samples: SimulationSample[] | null
  failureCode?: 'draft_gone' | 'samples_gone' | null
  errorMessage?: string | null
}

export type CreateRuleSimulationInput = {
  draftVersionId: string
  baselineVersionId?: string | null
  // 自选的 BOM；留空时用固定样本清单，没有清单就取最近三份
  bomFileIds?: string[]
  // 操作人；没有（没登录）时拒绝
  user?: Actor | null
}

export type CreatedRuleSimulation = {
  id: string
  status: 'queued'
  sampleSource: SimulationRecord['sampleSource']
  samples: SimulationSample[]
  baselineVersionId: string | null
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in value) return String((value as { id: unknown }).id)
  return String(value)
}
const relationName = (value: unknown) =>
  value && typeof value === 'object' && 'name' in value ? String((value as { name?: unknown }).name || '') : ''

const sampleOf = (bom: BomFile): SimulationSample => ({
  bomFileId: String(bom.id),
  versionLabel: String(bom.versionLabel || bom.id),
  customerName: relationName(bom.customer),
  rowCount: Number(bom.rowCount || 0),
})
const comparable = (bom: BomFile) => bom.parseStatus === 'completed' && Number(bom.rowCount || 0) > 0

// 此刻运行采用的版本：最新已发布的那一个（匹配运行与导入取的也是它）。excludeId 用来排除正在发布的那份草稿。
// 调用方在数据库事务里时带上 req：版本从事务里读
export const activePublishedVersionId = async (payload: Payload, excludeId?: string, req?: PayloadRequest): Promise<string | null> => {
  const found = await payload.find({
    collection: 'rule-versions',
    where: { and: [{ status: { equals: 'published' } }, ...(excludeId ? [{ id: { not_equals: excludeId } }] : [])] },
    sort: '-publishedAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  return found.docs[0] ? String(found.docs[0].id) : null
}

// 发起一次仿真：建记录并入队，结果等 Worker 跑完回填。
// 仿真记录与差异里有样本 BOM 的行与物料，样本清单又是跨客户的，所以发起与看记录用的是能发布规则的权限点
export const createRuleSimulation = async (payload: Payload, input: CreateRuleSimulationInput): Promise<CreatedRuleSimulation> => {
  const user = input.user ?? null
  if (!user) throw new APIError('请先登录后再执行仿真。', 401)
  if (!can(user, 'rules.publish')) throw new APIError(deniedMessage('rules.publish'), 403)

  const draftDoc = (await payload
    .findByID({ collection: 'rule-versions', id: input.draftVersionId, depth: 0, overrideAccess: true })
    .catch(() => null)) as RuleVersion | null
  if (!draftDoc) throw new APIError('目标规则版本不存在。', 404)
  if (draftDoc.status !== 'draft') throw new APIError('只有草稿版本可以仿真。', 422)

  // 基线：显式指定优先，否则取此刻运行采用的版本
  let baselineVersionId: string | null = null
  if (input.baselineVersionId) {
    const baseline = await payload.findByID({ collection: 'rule-versions', id: input.baselineVersionId, depth: 0, overrideAccess: true }).catch(() => null)
    if (!baseline) throw new APIError('对比基线规则版本不存在。', 404)
    baselineVersionId = String(baseline.id)
  } else {
    baselineVersionId = await activePublishedVersionId(payload, String(draftDoc.id))
  }

  const settings = await readSystemSettings(payload, { fresh: true })
  const requested = [...new Set((input.bomFileIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (requested.length > RULE_SIMULATION_MAX_BOMS) throw new APIError(`一次最多选 ${RULE_SIMULATION_MAX_BOMS} 份 BOM。`, 422)

  let sampleSource: SimulationRecord['sampleSource']
  let samples: SimulationSample[]
  if (requested.length > 0) {
    sampleSource = 'custom'
    samples = []
    // 逐份按当前用户查：不存在与无权访问同样回 404，不泄露它的存在
    for (const bomFileId of requested) {
      const bom = (await payload
        .findByID({ collection: 'bom-files', id: bomFileId, depth: 1, user, overrideAccess: false })
        .catch(() => null)) as BomFile | null
      if (!bom) throw new APIError('指定的对比 BOM 不存在或无权访问。', 404)
      samples.push(sampleOf(bom))
    }
  } else if (settings.ruleSimulationSampleBomIds.length > 0) {
    sampleSource = 'preset'
    // 固定清单由管理员在系统设置里定，本来就是跨客户的样本：按系统身份读，不按发起人的客户范围收窄。
    // 顺序照清单；已经删掉、还没解析完或没有行的跳过
    const found = await payload.find({
      collection: 'bom-files',
      where: { id: { in: settings.ruleSimulationSampleBomIds } },
      limit: RULE_SIMULATION_MAX_BOMS,
      depth: 1,
      overrideAccess: true,
    })
    const byId = new Map(found.docs.map((doc) => [String(doc.id), doc as BomFile]))
    samples = settings.ruleSimulationSampleBomIds.flatMap((id) => {
      const bom = byId.get(id)
      return bom && comparable(bom) ? [sampleOf(bom)] : []
    })
    if (samples.length === 0) throw new APIError('固定样本清单里的 BOM 都不可用（不存在或没有解析完成）。', 422)
  } else {
    sampleSource = 'latest'
    const found = await payload.find({ collection: 'bom-files', where: { parseStatus: { equals: 'completed' } }, sort: '-createdAt', limit: 20, depth: 1, user, overrideAccess: false })
    samples = (found.docs as BomFile[]).filter(comparable).slice(0, 3).map(sampleOf)
    if (samples.length === 0) throw new APIError('没有可比较的 BOM：还没有解析完成的 BOM。', 422)
  }

  const draftVersionId = String(draftDoc.id)
  const fingerprint = await ruleSetFingerprint(payload, draftVersionId)
  let simulationId = ''
  // 记录与「入队」在同一个事务里：事务回滚时外箱记录一并撤销，Redis 里不会出现没有记录的任务
  const outboxId = await runInTransaction(payload, async (req) => {
    const created = await payload.create({
      collection: 'rule-simulations',
      data: { draftVersion: draftVersionId, baselineVersion: baselineVersionId, status: 'queued', sampleSource, samples, rulesFingerprint: fingerprint, requestedBy: String(user.id) },
      user: user as unknown as User,
      overrideAccess: true,
      req,
    })
    simulationId = String(created.id)
    return enqueueInTransaction(payload, req, {
      queue: 'matching-queue',
      jobName: RULE_SIMULATION_JOB,
      jobId: `${RULE_SIMULATION_JOB}-${simulationId}`,
      data: { simulationId },
      // 不自动重试：失败的原因记在记录上，要重来就再发起一次
      options: { attempts: 1 },
    })
  })
  await flushOutboxById(outboxId)

  return { id: simulationId, status: 'queued', sampleSource, samples, baselineVersionId }
}

// 分页取完一份 BOM 的行（到上限为止）。行带着原始数据与归一化结果，一批五百行
const loadRowsUpTo = async (payload: Payload, bomFileId: string, limit: number): Promise<{ rows: SimulationRowInput['row'][]; total: number }> => {
  const rows: SimulationRowInput['row'][] = []
  let total = 0
  for (let page = 1; rows.length < limit; page += 1) {
    const found = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: bomFileId } },
      sort: 'rowNo',
      limit: Math.min(500, limit - rows.length),
      page,
      depth: 0,
      overrideAccess: true,
    })
    total = found.totalDocs
    rows.push(...(found.docs as SimulationRowInput['row'][]))
    if (!found.hasNextPage) break
  }
  return { rows, total }
}

// 百分数，保留四位小数：门槛按它算差值，取舍只在万分之一位
const percent = (rate: number) => Math.round(rate * 1_000_000) / 10_000

// 仿真没能跑下去的已知原因：记录上记一个代码（界面按语言取词），错误信息里是同一个词。
// 不写成一句中文：错误信息会原样显示给各种语言的操作人
class SimulationAbort extends Error {
  constructor(readonly code: 'draft_gone' | 'samples_gone') {
    super(code)
  }
}
const failureCodeOf = (error: unknown): 'draft_gone' | 'samples_gone' | undefined => {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'draft_gone' || code === 'samples_gone' ? code : undefined
}
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

// 把还没结束的仿真（排队中或运行中）置为失败，原因记在记录上；已经结束的记录不动。返回有没有改。
// 两处调用：runRuleSimulation 自己失败时；Worker 收到队列的失败事件时兜底——
// Worker 在跑的途中崩溃，任务被队列判为中断，没有这一步记录会一直停在「运行中」
export const failUnfinishedRuleSimulation = async (payload: Payload, simulationId: string, error: unknown): Promise<boolean> => {
  const found = await payload.find({
    collection: 'rule-simulations',
    where: { and: [{ id: { equals: simulationId } }, { status: { in: ['queued', 'running'] } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs.length === 0) return false
  await payload.update({
    collection: 'rule-simulations',
    id: simulationId,
    data: { status: 'failed', finishedAt: new Date().toISOString(), errorMessage: messageOf(error), failureCode: failureCodeOf(error) ?? null },
    overrideAccess: true,
  })
  return true
}

const computeSimulation = async (payload: Payload, record: SimulationRecord, startedAt: Date) => {
  const draftId = relationId(record.draftVersion)
  const draft = await payload.findByID({ collection: 'rule-versions', id: draftId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!draft || draft.status !== 'draft') throw new SimulationAbort('draft_gone')
  const baselineId = relationId(record.baselineVersion) || null
  const fingerprint = await ruleSetFingerprint(payload, draftId)
  const settings = await readSystemSettings(payload, { fresh: true })

  const sampleIds = (record.samples ?? []).map((sample) => sample.bomFileId)
  const contexts = await loadSimulationBomContexts(payload, sampleIds)
  if (contexts.length === 0) throw new SimulationAbort('samples_gone')

  const rows: SimulationRowInput[] = []
  const comparedByBom = new Map<string, number>()
  let truncated = false
  for (const context of contexts) {
    if (rows.length >= RULE_SIMULATION_MAX_ROWS) {
      truncated = true
      continue
    }
    const loaded = await loadRowsUpTo(payload, context.bomFileId, RULE_SIMULATION_MAX_ROWS - rows.length)
    if (loaded.total > loaded.rows.length) truncated = true
    comparedByBom.set(context.bomFileId, loaded.rows.length)
    for (const row of loaded.rows) rows.push({ row, context })
  }

  const [draftBundle, baselineBundle] = await Promise.all([
    loadRuleBundle(payload, draftId),
    baselineId ? loadRuleBundle(payload, baselineId) : Promise.resolve(emptyRuleBundle()),
  ])
  const report = await compareRowsOnBothVersions(payload, { rows, draftBundle, baselineBundle, maxRateDrop: toGateSettings(settings).maxRateDrop })

  // 逐行差异整批写入（最多留最严重的一批）；每行记着它来自哪份 BOM，行号能点回 BOM 详情的那一行
  const bomByRow = new Map(rows.map((item) => [String(item.row.id), item.context.bomFileId]))
  const stored: StoredSimulationRow[] = report.diffs.slice(0, RULE_SIMULATION_MAX_STORED_DIFFS).map((diff) => ({
    bomFileId: bomByRow.get(diff.rowId) ?? null,
    bomRowId: diff.rowId,
    rowNo: diff.rowNo,
    refdes: diff.refdes,
    description: diff.description,
    kind: diff.kind,
    scoreDelta: diff.scoreDelta,
    baseline: storedSideOf(diff.baseline),
    candidate: storedSideOf(diff.candidate),
  }))

  // 拿真值表核对、对不上的行与差异行写在同一张表里（差异类型是「与真值表对不上」）：每行记着命中的真值记录说了什么、
  // 两边的结果各在哪一点上对不上。一行可以同时是差异行与真值行（两条记录，差异类型不同）
  const baselineByRow = new Map(report.baselineRows.map((snap) => [snap.rowId, snap]))
  const candidateByRow = new Map(report.rows.map((snap) => [snap.rowId, snap]))
  const sideOf = (snap: RowMatchSnapshot | undefined): StoredSide =>
    snap ? storedSideOf(snap) : { topMaterialId: null, topScore: null, topSource: null, topConfidence: null, unmatchedReason: null, candidateCount: 0 }
  const truthStored: StoredSimulationRow[] = report.truthCheck.rows.slice(0, RULE_SIMULATION_MAX_STORED_TRUTH_ROWS).map((row) => ({
    bomFileId: bomByRow.get(row.rowId) ?? null,
    bomRowId: row.rowId,
    rowNo: row.rowNo,
    refdes: row.refdes,
    description: row.description,
    kind: 'truth_mismatch',
    scoreDelta: null,
    baseline: { ...sideOf(baselineByRow.get(row.rowId)), truthKind: row.sides.baseline.kind, truthUncertain: row.sides.baseline.uncertain },
    candidate: { ...sideOf(candidateByRow.get(row.rowId)), truthKind: row.sides.candidate.kind, truthUncertain: row.sides.candidate.uncertain },
    truth: {
      category: row.truthCategory,
      expectedMaterial: row.expectedMaterialId ? { id: row.expectedMaterialId, code: row.expectedMaterialCode ?? '', name: row.expectedMaterialName ?? '' } : null,
    },
  }))
  await insertSimulationRows(String(record.id), [...stored, ...truthStored])

  // 真值核对的汇总留在记录上；逐行的明细在表里，这里只记总行数与留档的行数
  const { summary } = report
  const { rows: _truthRows, ...truthSummary } = report.truthCheck
  return {
    status: 'completed' as const,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    samples: (record.samples ?? []).map((sample) => ({ ...sample, comparedRows: comparedByBom.get(sample.bomFileId) ?? 0 })),
    rowCount: report.rowCount,
    truncated,
    rulesFingerprint: fingerprint,
    baselineRate: percent(summary.baselineRate),
    candidateRate: percent(summary.candidateRate),
    rateDelta: percent(summary.rateDelta),
    lostCount: summary.lost,
    changedCount: summary.changed,
    maxRateDrop: settings.ruleSimulationMaxRateDrop,
    gatePassed: report.gate.passed,
    summary: {
      ...summary,
      diffRows: report.diffs.length,
      storedRows: stored.length,
      truthCheck: {
        ...truthSummary,
        total: report.truthCheck.rows.length,
        storedRows: truthStored.length,
      },
    },
  }
}

// 跑一份排队中的仿真：置为运行中 → 计算 → 回填结果。失败时原因记在记录上，再原样抛出让队列任务记为失败。
// 只处理还在排队的记录：中继与即时派发撞上、或有人重放同一条任务时，不会把跑完的结果再算一遍
export const runRuleSimulation = async (payload: Payload, simulationId: string): Promise<'completed' | 'skipped'> => {
  const record = (await payload
    .findByID({ collection: 'rule-simulations', id: simulationId, depth: 0, overrideAccess: true })
    .catch(() => null)) as SimulationRecord | null
  if (!record || record.status !== 'queued') return 'skipped'
  const startedAt = new Date()
  // 「开始跑」这一步不记审计：留档要的是发起与结果
  await payload.update({
    collection: 'rule-simulations',
    id: simulationId,
    data: { status: 'running', startedAt: startedAt.toISOString() },
    overrideAccess: true,
    context: { skipAudit: true },
  })
  try {
    const result = await computeSimulation(payload, record, startedAt)
    await payload.update({ collection: 'rule-simulations', id: simulationId, data: result, overrideAccess: true })
    return 'completed'
  } catch (error) {
    // 记录被删掉时上面这一步什么都不改；回写本身失败也不掩盖原来的错误
    await failUnfinishedRuleSimulation(payload, simulationId, error).catch(() => undefined)
    throw error
  }
}

const toGateSimulation = (doc: Record<string, unknown>): GateSimulation => ({
  id: String(doc.id),
  sampleSource: String(doc.sampleSource ?? ''),
  rulesFingerprint: String(doc.rulesFingerprint ?? ''),
  baselineVersionId: relationId(doc.baselineVersion) || null,
  rowCount: Number(doc.rowCount ?? 0),
  baselineRate: Number(doc.baselineRate ?? 0) / 100,
  candidateRate: Number(doc.candidateRate ?? 0) / 100,
  lostCount: Number(doc.lostCount ?? 0),
  changedCount: Number(doc.changedCount ?? 0),
})

export type PublishGateEvaluation = {
  settings: PublishGateSettings
  fingerprint: string
  activeVersionId: string | null
  // 算数的那一份：最新的一次已完成仿真；设了固定样本清单时只认用清单做的那一类
  simulation: GateSimulation | null
  verdict: PublishGateVerdict
}

// 发布时算门槛。集合钩子里带着 req 调用（发布在事务里）：设置、规则指纹、运行采用的版本与仿真记录都从事务里读——
// 用例因此可以在事务里改设置、发布、再整体回滚，不影响同时在跑的别的用例
export const evaluatePublishGate = async (payload: Payload, versionId: string, req?: PayloadRequest): Promise<PublishGateEvaluation> => {
  const settings = toGateSettings(await readSystemSettings(payload, { fresh: true, req }))
  if (!settings.enabled) return { settings, fingerprint: '', activeVersionId: null, simulation: null, verdict: { ok: true, simulationId: null } }
  const usePreset = settings.presetBomIds.length > 0
  // 三次读取排着队来，不同时发起：带 req 时它们落在同一个数据库连接上
  const fingerprint = await ruleSetFingerprint(payload, versionId, req)
  const activeVersionId = await activePublishedVersionId(payload, versionId, req)
  const found = await payload.find({
    collection: 'rule-simulations',
    where: { and: [{ draftVersion: { equals: versionId } }, { status: { equals: 'completed' } }, ...(usePreset ? [{ sampleSource: { equals: 'preset' } }] : [])] },
    sort: '-createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  const simulations = (found.docs as unknown as Record<string, unknown>[]).map(toGateSimulation)
  return {
    settings,
    fingerprint,
    activeVersionId,
    simulation: simulations[0] ?? null,
    verdict: decidePublishGate({ settings, fingerprint, activeVersionId, simulations }),
  }
}
// 一份草稿最近一次已完成的仿真，给规则版本页的生命周期条显示用：数字都是记录上的，另算两个「还算不算数」
export type LatestSimulationView = {
  id: string
  sampleSource: string
  rowCount: number
  // 百分数
  baselineRate: number
  candidateRate: number
  rateDelta: number
  lostCount: number
  changedCount: number
  // 留档的逐行差异行数（新增命中、分值变化的行也在里面）：大于零时给出逐行差异的入口
  storedRows: number
  gatePassed: boolean
  maxRateDrop: number
  createdAt: string
  requestedByName: string
  // 仿真之后草稿的规则改过
  stale: boolean
  // 仿真比的基线已不是此刻运行采用的版本
  baselineStale: boolean
}

export const describeLatestSimulation = async (payload: Payload, versionId: string): Promise<LatestSimulationView | null> => {
  const found = await payload.find({
    collection: 'rule-simulations',
    where: { and: [{ draftVersion: { equals: versionId } }, { status: { equals: 'completed' } }] },
    sort: '-createdAt',
    limit: 1,
    depth: 1,
    overrideAccess: true,
  })
  const doc = found.docs[0] as unknown as (Record<string, unknown> & { createdAt: string; requestedBy?: unknown }) | undefined
  if (!doc) return null
  const [fingerprint, activeVersionId] = await Promise.all([ruleSetFingerprint(payload, versionId), activePublishedVersionId(payload, versionId)])
  const requester = (doc.requestedBy && typeof doc.requestedBy === 'object' ? doc.requestedBy : {}) as { name?: string; username?: string; email?: string }
  const summary = (doc.summary && typeof doc.summary === 'object' ? doc.summary : {}) as { storedRows?: unknown }
  return {
    id: String(doc.id),
    sampleSource: String(doc.sampleSource ?? ''),
    rowCount: Number(doc.rowCount ?? 0),
    baselineRate: Number(doc.baselineRate ?? 0),
    candidateRate: Number(doc.candidateRate ?? 0),
    rateDelta: Number(doc.rateDelta ?? 0),
    lostCount: Number(doc.lostCount ?? 0),
    changedCount: Number(doc.changedCount ?? 0),
    storedRows: typeof summary.storedRows === 'number' ? summary.storedRows : 0,
    gatePassed: Boolean(doc.gatePassed),
    maxRateDrop: Number(doc.maxRateDrop ?? 0),
    createdAt: doc.createdAt,
    requestedByName: requester.name || requester.username || requester.email || '',
    stale: String(doc.rulesFingerprint ?? '') !== fingerprint,
    baselineStale: (relationId(doc.baselineVersion) || null) !== activeVersionId,
  }
}

// 草稿版本被删掉时，它的仿真记录与逐行差异一并删掉（记录只对这份草稿有意义）。在调用方的事务里逐份按 ID 删，每份留下一条删除审计
export const deleteSimulationsOfDraft = async (payload: Payload, versionId: string, req?: PayloadRequest): Promise<number> => {
  let removed = 0
  for (;;) {
    // 删掉一批之后后面的记录会往前挪：始终取第一批，直到没有为止
    const found = await payload.find({ collection: 'rule-simulations', where: { draftVersion: { equals: versionId } }, limit: 200, depth: 0, overrideAccess: true, req })
    if (found.docs.length === 0) return removed
    for (const doc of found.docs) {
      await payload.delete({ collection: 'rule-simulations', id: doc.id, overrideAccess: true, overrideLock: true, req })
      removed += 1
    }
  }
}
