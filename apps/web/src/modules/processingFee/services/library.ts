// 加工费规则库的连库服务：现行版本的读取、草稿的建立与整份替换、统一上调、发布（发布之后不可改，只追加新版本）、
// 加工费代码的登记与人工映射、按 BOM 的 DFM 评审、seed:demo 用的生成库。写入一律 overrideAccess（集合上 create/update/delete
// 已经全部关死），带权限点的核对与带语义的审计在这里做；对外的拒绝原因用中文原文，接口层按语言取词（i18n/apiMessages）。
// 版本口径：draft → active → archived，同一时间只有一个 active（迁移里有「active 只能一行」的部分唯一索引兜底）；
// 已发布的版本不原地改——要改就从它复制一份草稿，改完再发布（旧版本原样留着，可回溯）。
import { applyUplift, generateBaselineFeeList, normalizeFeeCode, STANDARD_UPLIFT_PER_PIECE_CNY, assessDfm, type DfmAssessmentLine, type ProcessingFeeList } from '@autobom/core'
import type { Payload } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { recordAudit } from '@/modules/platform'
import type { ProcessingFeeList as ProcessingFeeListDoc } from '@/payload-types'

import { feeListOfDoc, keysToRegister, mapsOf, publishBlocker, summaryViewOf, validateDraftContent, type DraftContent, type FeeListSummaryView } from './feeModel'

// 服务里抛出的拒绝原因：4xx 的文案写给调用方看（状态与原因写在 services 里，路由只透传）
export class ProcessingFeeError extends Error {
  status: number
  constructor(message: string, status = 422) {
    super(message)
    this.status = status
    this.name = 'ProcessingFeeError'
  }
}

const SLUG = 'processing-fee-lists'
const MAP_SLUG = 'processing-fee-code-maps'

// 操作人给了就要有 fees.manage（seed 之类的系统调用不给操作人，不做这层核对）
const requirePermission = (user: Actor, permission: 'fees.manage') => {
  if (user && !can(user, permission)) throw new ProcessingFeeError(deniedMessage(permission), 403)
}

const loadDoc = async (payload: Payload, id: string) => {
  const doc = await payload.findByID({ collection: SLUG, id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!doc) throw new ProcessingFeeError('加工费规则库的版本不存在。', 404)
  return doc
}

const loadDraft = async (payload: Payload, id: string) => {
  const doc = await loadDoc(payload, id)
  if (doc.status !== 'draft') throw new ProcessingFeeError('只有草稿可以修改；发布之后不可改，要从它改就先复制一份新草稿。')
  return doc
}

// 现行版本：status 是 active 的那一份（最多一份，服务与部分唯一索引都保证）。没有时是空——
// 调用方按「没有规则库」处理（报价里没有加工费这一项，不是错误）
export const getActiveFeeList = async (payload: Payload): Promise<{ id: string; list: ProcessingFeeList } | null> => {
  const found = await payload.find({ collection: SLUG, where: { status: { equals: 'active' } }, limit: 1, depth: 0, overrideAccess: true })
  const doc = found.docs[0]
  if (!doc) return null
  const list = feeListOfDoc(doc)
  return list ? { id: String(doc.id), list } : null
}

// 现行版本连同人工映射一起取（报价解析用，一次读齐）：maps 是「键 → 规则 id」，空串是人工确认对不上；
// 只登记过、没有人映射过的键不在这张表里（它们的行 mappedBy 为空，见 feeModel.mapsOf）
export const loadFeeResolutionContext = async (payload: Payload): Promise<{ listId: string | null; list: ProcessingFeeList | null; maps: Record<string, string> }> => {
  const active = await getActiveFeeList(payload)
  if (!active) return { listId: null, list: null, maps: {} }
  const rows = await payload.find({ collection: MAP_SLUG, limit: 10000, depth: 0, overrideAccess: true, sort: 'feeCodeKey' })
  return { listId: active.id, list: active.list, maps: mapsOf(rows.docs as never[]) }
}

export const getFeeListById = async (payload: Payload, id: string): Promise<{ id: string; list: ProcessingFeeList }> => {
  const doc = await loadDoc(payload, id)
  const list = feeListOfDoc(doc)
  if (!list) throw new ProcessingFeeError('这份记录缺版本号，不能当规则版本用。')
  return { id: String(doc.id), list }
}

// 全部版本（列表页）：按创建时间倒序，带条数与上调的几个数
export const listFeeLists = async (payload: Payload): Promise<FeeListSummaryView[]> => {
  const found = await payload.find({ collection: SLUG, sort: '-createdAt', limit: 200, depth: 1, overrideAccess: true })
  return found.docs.map((doc) => summaryViewOf(doc as unknown as Record<string, unknown> & { id: unknown }))
}

// 一条草稿版本号：在「来源版本 +draft<N>」里找第一个没用到的（同一次复制的第几份草稿）
const nextDraftVersion = async (payload: Payload, baseVersion: string): Promise<string> => {
  const base = baseVersion.replace(/\+draft\d+$/, '')
  for (let n = 1; ; n += 1) {
    const candidate = `${base}+draft${n}`
    const found = await payload.find({ collection: SLUG, where: { version: { equals: candidate } }, limit: 1, depth: 0, overrideAccess: true })
    if (!found.docs[0]) return candidate
  }
}

// 从现行版本（from: 'active'）或指定版本整份复制一份新草稿：基线、检查项、出处、上调与说明原样带过去，
// createdFrom 记着从哪一份复制的。发布之后不可改，改动都从复制出的草稿上做
export const createDraftFrom = async (
  payload: Payload,
  input: { from: 'active' | string; user: Actor; version?: string; note?: string },
): Promise<{ id: string; version: string }> => {
  requirePermission(input.user, 'fees.manage')
  const source = input.from === 'active' ? await getActiveFeeList(payload) : await getFeeListById(payload, input.from)
  if (!source) throw new ProcessingFeeError('还没有现行版本，没有可复制的规则。先用 seed:demo 或在后台建一份并发布。')
  const sourceDoc = await loadDoc(payload, source.id)
  const version = (input.version ?? '').trim() || (await nextDraftVersion(payload, source.list.version))
  const existing = await payload.find({ collection: SLUG, where: { version: { equals: version } }, limit: 1, depth: 0, overrideAccess: true })
  if (existing.docs[0]) throw new ProcessingFeeError(`版本号「${version}」已经用过了。`)
  const doc = await payload.create({
    collection: SLUG,
    data: {
      version,
      status: 'draft',
      note: input.note ?? sourceDoc.note ?? '',
      source: sourceDoc.source ?? 'manual',
      sources: sourceDoc.sources ?? [],
      baseFees: sourceDoc.baseFees ?? [],
      dfmChecks: sourceDoc.dfmChecks ?? [],
      uplift: sourceDoc.uplift ?? null,
      createdFrom: source.id,
    },
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'processingFee',
    action: 'fee_draft_create',
    targetType: SLUG,
    targetId: String(doc.id),
    afterData: { version, from: source.list.version, baseFees: source.list.baseFees.length, dfmChecks: source.list.dfmChecks.length },
    meta: { source: 'processing-fee-service' },
  })
  return { id: String(doc.id), version }
}

// 整份替换草稿的内容（基线、检查项、出处、上调与说明；不做逐条增删——规则库按版本存整份）
export const replaceDraftContent = async (
  payload: Payload,
  input: { id: string; content: DraftContent; user: Actor },
): Promise<{ id: string }> => {
  requirePermission(input.user, 'fees.manage')
  await loadDraft(payload, input.id)
  const problems = validateDraftContent(input.content)
  if (problems.length > 0) throw new ProcessingFeeError(problems.join(''))
  // 整份替换（字段已过 validateDraftContent；类型上按集合文档的更新形状交）
  await payload.update({ collection: SLUG, id: input.id, data: input.content as unknown as Partial<ProcessingFeeListDoc>, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'processingFee',
    action: 'fee_draft_replace',
    targetType: SLUG,
    targetId: input.id,
    afterData: { baseFees: Array.isArray(input.content.baseFees) ? input.content.baseFees.length : 0, dfmChecks: Array.isArray(input.content.dfmChecks) ? input.content.dfmChecks.length : 0 },
    meta: { source: 'processing-fee-service' },
  })
  return { id: input.id }
}

// 统一上调：草稿上叠一个单件上调（核心包的 applyUplift，不改入参——原基线在 createdFrom 的那一版里还有）。
// 原因必填：为什么上调要进版本说明
export const applyUniformUplift = async (
  payload: Payload,
  input: { id: string; perPieceCNY: number; reason: string; user: Actor },
): Promise<{ id: string; upliftPerPieceCNY: number }> => {
  requirePermission(input.user, 'fees.manage')
  const doc = await loadDraft(payload, input.id)
  const list = feeListOfDoc(doc)
  if (!list) throw new ProcessingFeeError('这份记录缺版本号，不能当规则版本用。')
  const perPieceCNY = input.perPieceCNY
  if (typeof perPieceCNY !== 'number' || !Number.isFinite(perPieceCNY) || perPieceCNY < 0) throw new ProcessingFeeError('上调金额要是 0 或正数（元/件）。')
  const reason = (input.reason ?? '').trim()
  if (!reason) throw new ProcessingFeeError('上调要写明原因。')
  const next = applyUplift(list, perPieceCNY, reason)
  await payload.update({ collection: SLUG, id: input.id, data: { uplift: next.uplift ?? null, note: next.note }, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'processingFee',
    action: 'fee_uplift',
    targetType: SLUG,
    targetId: input.id,
    afterData: { perPieceCNY, reason },
    meta: { source: 'processing-fee-service' },
  })
  return { id: input.id, upliftPerPieceCNY: perPieceCNY }
}

// 发布：草稿才能发布；至少一条基线（publishBlocker 的门槛）；发布之后内容不可改（集合上 update 已关死，服务也只认草稿）。
// 原来的现行版本归档——「同一时间只有一个 active」在这里保证，迁移里的部分唯一索引是第二道
export const publishFeeList = async (payload: Payload, input: { id: string; user: Actor }): Promise<{ id: string; version: string; archived: string | null }> => {
  requirePermission(input.user, 'fees.manage')
  const doc = await loadDoc(payload, input.id)
  if (doc.status !== 'draft') throw new ProcessingFeeError('只有草稿版本的规则库可以发布。')
  const list = feeListOfDoc(doc)
  const blocker = publishBlocker(list)
  if (blocker) throw new ProcessingFeeError(blocker)
  const previous = await getActiveFeeList(payload)
  const userId = String(input.user?.id ?? '')
  await runInTransaction(payload, async (req) => {
    if (previous && previous.id !== input.id) {
      await payload.update({ collection: SLUG, id: previous.id, data: { status: 'archived' }, req, overrideAccess: true })
    }
    await payload.update({ collection: SLUG, id: input.id, data: { status: 'active', publishedAt: new Date().toISOString(), publishedBy: userId || null }, req, overrideAccess: true })
  })
  await recordAudit(payload, {
    actor: userId,
    module: 'processingFee',
    action: 'fee_publish',
    targetType: SLUG,
    targetId: input.id,
    afterData: { version: list!.version, archived: previous && previous.id !== input.id ? previous.list.version : null, baseFees: list!.baseFees.length, upliftPerPieceCNY: list!.uplift?.perPieceCNY ?? null },
    meta: { source: 'processing-fee-service' },
  })
  return { id: input.id, version: list!.version, archived: previous && previous.id !== input.id ? previous.list.version : null }
}

// 登记见过的加工费代码（幂等）：归一成键，已经在库里的不动，缺的建一行（ruleId 空、没有 mappedAt——还没有人决定）。
// 返回这次新建了哪些键，给页面提示用
export const registerKnownFeeCodes = async (payload: Payload, input: { keys: readonly unknown[]; user?: Actor }): Promise<{ registered: string[]; skipped: number }> => {
  // 操作人给了就要有 fees.manage（与上面其它写路径同一层核对；seed 之类的系统调用不给操作人，不做这层核对）
  if (input.user) requirePermission(input.user, 'fees.manage')
  const existing = await payload.find({ collection: MAP_SLUG, limit: 10000, depth: 0, overrideAccess: true, sort: 'feeCodeKey' })
  const knownKeys = existing.docs.map((doc) => String((doc as { feeCodeKey?: unknown }).feeCodeKey ?? ''))
  const plan = keysToRegister(input.keys, knownKeys)
  const skipped = input.keys.length - plan.length
  if (plan.length === 0) return { registered: [], skipped }
  for (const key of plan) {
    await payload.create({ collection: MAP_SLUG, data: { feeCodeKey: key, ruleId: '', note: '' }, overrideAccess: true })
  }
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'processingFee',
    action: 'fee_codes_register',
    targetType: MAP_SLUG,
    targetId: plan.join(',').slice(0, 500),
    afterData: { registered: plan.length, skipped },
    meta: { source: 'processing-fee-service' },
  })
  return { registered: plan, skipped }
}

// 设一条人工映射：键 → 规则 id（空串 = 人工确认对不上）。key 先归一；ruleId 非空时要在现行版本的基线里存在
// （没有现行版本时不核——映射先记着，等有版本了再按它取费）。已经有的行覆盖规则与备注，映射人与时间记最新的
export const setFeeCodeMap = async (
  payload: Payload,
  input: { key: string; ruleId: string; note?: string; user: Actor },
): Promise<{ id: string; key: string }> => {
  requirePermission(input.user, 'fees.manage')
  const key = normalizeFeeCode(input.key)
  if (!key) throw new ProcessingFeeError('加工费代码不能是空的。')
  const ruleId = (input.ruleId ?? '').trim()
  if (ruleId) {
    const active = await getActiveFeeList(payload)
    if (active && !active.list.baseFees.some((rule) => rule.id === ruleId)) {
      throw new ProcessingFeeError(`现行版本里没有 id 为「${ruleId}」的基线规则，映射不上去。`)
    }
  }
  const userId = String(input.user?.id ?? '')
  const existing = await payload.find({ collection: MAP_SLUG, where: { feeCodeKey: { equals: key } }, limit: 1, depth: 0, overrideAccess: true })
  const data = { feeCodeKey: key, ruleId, note: input.note ?? '', mappedBy: userId || null, mappedAt: new Date().toISOString() }
  const doc = existing.docs[0]
    ? await payload.update({ collection: MAP_SLUG, id: String(existing.docs[0].id), data, overrideAccess: true })
    : await payload.create({ collection: MAP_SLUG, data, overrideAccess: true })
  await recordAudit(payload, {
    actor: userId,
    module: 'processingFee',
    action: 'fee_map_set',
    targetType: MAP_SLUG,
    targetId: String(doc.id),
    afterData: { key, ruleId, previousRuleId: existing.docs[0] ? String((existing.docs[0] as { ruleId?: unknown }).ruleId ?? '') : null },
    meta: { source: 'processing-fee-service' },
  })
  return { id: String(doc.id), key }
}

// 代码映射的列表（映射页）：键、规则、备注、谁在什么时候映射的；按规则筛选时只给映射到那一条的
export const listFeeCodeMaps = async (payload: Payload, filter: { ruleId?: string } = {}) => {
  const where = filter.ruleId !== undefined ? { ruleId: { equals: filter.ruleId } } : undefined
  const found = await payload.find({ collection: MAP_SLUG, where, sort: 'feeCodeKey', limit: 10000, depth: 1, overrideAccess: true })
  return found.docs.map((doc) => {
    const mapper = doc.mappedBy as { username?: string | null; email?: string | null } | null | undefined
    return {
      id: String(doc.id),
      feeCodeKey: String(doc.feeCodeKey ?? ''),
      ruleId: String(doc.ruleId ?? ''),
      note: String(doc.note ?? ''),
      mappedByName: mapper ? mapper.username || mapper.email || '' : '',
      mappedAt: doc.mappedAt ? new Date(doc.mappedAt).toISOString() : null,
    }
  })
}

// 一份 BOM 的可制造性评审：取现行版本调核心包的 assessDfm（按一次生产算，不落在物料上）。
// 没有现行版本时是空——报价里没有「可制造性调整」这一项
export const assessBomDfm = async (payload: Payload, lines: readonly DfmAssessmentLine[]) => {
  const active = await getActiveFeeList(payload)
  if (!active) return null
  return assessDfm(active.list, lines)
}

// seed:demo 用的生成库（幂等）：库里没有现行版本时，建两份——
//   generated-1              开发生成的基线，直接建成 archived（留着看基线原貌、拆总成本用）
//   generated-1-uplift-0.30  基线 + 每件 0.30 元（STANDARD_UPLIFT_PER_PIECE_CNY，维护人 2026-12-19 的「统一上调 0.3 元」），发布成现行
// 版本说明里写明是生成的、上调的来历。库里已经有现行版本时什么都不做（演示库重跑不重建）
export const seedGeneratedLibrary = async (payload: Payload): Promise<{ created: boolean; activeId: string | null; activeVersion: string | null }> => {
  const active = await getActiveFeeList(payload)
  if (active) return { created: false, activeId: active.id, activeVersion: active.list.version }

  const baseline = generateBaselineFeeList()
  const baselineVersion = baseline.version
  let baselineDoc = (await payload.find({ collection: SLUG, where: { version: { equals: baselineVersion } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
  // 直接建成归档：它没有被发布过（是生成的第一版原样留着），publishedAt/publishedBy 留空
  if (!baselineDoc) {
    baselineDoc = await payload.create({
      collection: SLUG,
      data: {
        version: baseline.version,
        status: 'archived',
        note: baseline.note,
        source: baseline.source,
        sources: baseline.sources,
        baseFees: baseline.baseFees,
        dfmChecks: baseline.dfmChecks,
        uplift: null,
      },
      overrideAccess: true,
    })
  }

  const upliftedVersion = `${baselineVersion}-uplift-${STANDARD_UPLIFT_PER_PIECE_CNY.toFixed(2)}`
  let upliftedDoc = (await payload.find({ collection: SLUG, where: { version: { equals: upliftedVersion } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
  if (!upliftedDoc) {
    // 上调叠在基线上（applyUplift 不改入参）；说明里写明是生成的第一版加 0.3 元、为什么
    const uplifted = applyUplift(baseline, STANDARD_UPLIFT_PER_PIECE_CNY, '统一上调：现行加工费 = 生成的基线 + 每件 0.3 元（维护人 2026-12-19 的口径；金额是开发按小批量贴片加工定的量级，不是真实报价）')
    upliftedDoc = await payload.create({
      collection: SLUG,
      data: {
        version: upliftedVersion,
        status: 'draft',
        note: uplifted.note,
        source: uplifted.source,
        sources: uplifted.sources,
        baseFees: uplifted.baseFees,
        dfmChecks: uplifted.dfmChecks,
        uplift: uplifted.uplift ?? null,
        createdFrom: String(baselineDoc.id),
      },
      overrideAccess: true,
    })
  }
  // 发布成现行（系统的调用，不带操作人）：publishFeeList 会把别的 active 归档（这里没有）、核对基线门槛
  const published = await publishFeeList(payload, { id: String(upliftedDoc.id), user: null })
  return { created: true, activeId: published.id, activeVersion: published.version }
}
