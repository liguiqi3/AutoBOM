// 对比记录与逐行的取舍（清单第 191 节，蓝图阶段 10 第一轮）。
// 每次做过取舍的对比存成一条对比记录（compare-sessions）：两个版本的换版对比、一份 BOM 的转换前后、两个上传的文件。
// 记录里存两边的输入、当时的汇总与应定的行；逐行的取舍在 compare-decisions 里，只追加不改写——改主意是再记一条。
// 取舍本身不直接写结论：换版与转换两种对比的取舍经复核模块现有的入口写结论（沿用、单行确认、撤销一批），
// 结论的批次号与动作记回取舍上，回得到复核记录；两个上传的文件没有系统里的 BOM，取舍只记录，合并导出时用。
// 记录定稿之后不再改动；重新打开一份记录时，换版与转换按现在的数据重算、套上保存的取舍（行或匹配运行变过时提示），
// 两个文件直接用保存下来的那一份结果。
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'node:path'

import { diffEntryKey, entryNeedsChoice, type BomDiffResult, type DiffChoice } from '@autobom/core'
import type { DataFromCollectionSlug, Payload, Where } from 'payload'

import type { Locale } from '@/i18n/config'
import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { PublicError } from '@/lib/utils/errors'
import { getObjectBuffer, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { recordAudit } from '@/modules/platform'
import { decideRow, undoBatch } from '@/modules/review'

import { canSeeCompareRecord } from '../collections/CompareSessions'
import { createBomCompareWorkbook } from './compareExport'
import { compareFileMeta, createCompareFilesWorkbook, parseCompareFile, type CompareFileMeta, type CompareFileParse } from './fileCompare'
import { compareBomVersions, type BomCompareReport, type VersionReviewSnapshot } from './versionDiff'
import { carryOverVersionReviews, hasCarryReferences, type CarryOverWithReferencesResult, type VersionCarryReferences } from './versionCarry'

export const COMPARE_KINDS = ['version', 'conversion', 'files'] as const
export type CompareKind = (typeof COMPARE_KINDS)[number]
export const COMPARE_STATUSES = ['open', 'finalized'] as const
export type CompareStatus = (typeof COMPARE_STATUSES)[number]
export const COMPARE_DECISION_CHOICES = ['keep', 'accept'] as const
export type CompareDecisionChoice = (typeof COMPARE_DECISION_CHOICES)[number]
export type CompareChoice = CompareDecisionChoice | 'revert'

const SIGN_IN_REQUIRED = '请先登录。'
const READ_DENIED = '当前账号没有「BOM：查看」权限。'
const NOT_FOUND = '对比记录不存在或无权访问。'
const BAD_INPUT = '取舍数据不合法：请刷新页面重试。'
const FINALIZED = '这份对比记录已经定稿，不能再改动。'
const BOM_MISSING = '这份对比记录引用的 BOM 已经不在了，只能查看。'
const UNDECIDED_LEFT = '还有 {n} 处没定，不能定稿。'
const ROW_OPEN_LEFT = '这份 BOM 还有 {n} 行待定，不能定稿。'
const ROW_NOT_DECIDABLE = '这一行不需要取舍。'
const BASE_UNDECIDED = '旧版这一行还没有结论，没有可以沿用的。'
const CARRY_FAILED = '这一行没有沿用成：旧版确认的物料在新版里对不上，或新版这一行已经有了结论；请到复核页处理。'
const TARGET_DECIDED = '新版这一行已经有结论；要按旧版来，先在复核页重新打开。'
const NO_CANDIDATE = '新版这一行没有候选，请到复核页手工绑定物料。'
const NO_CANDIDATE_CONVERSION = '这一行没有候选：保留原厂可以直接取舍，换料请到复核页手工绑定。'
const TIED = '这一行的首选是并列的，请先在复核页挑一只。'
const NOT_CURRENT = '这一处之后已经有了新的取舍，不能撤销这一条。'
const NOT_FILES = '只有两个上传文件的对比记录能导出合并结果。'
const FILE_MISSING = '这份对比记录引用的文件已经不在对象存储里，导出不了。'
// 开放接口的两个缺口（清单第 194 节）：按批撤销时一批里已经没有可撤销的取舍；转换对比的记录没有 Excel 导出
const NOTHING_TO_REVOKE = '这一批里没有可撤销的取舍：批次号不存在，或这一批已经撤销过。'
const CONVERSION_NOT_EXPORTABLE = '转换对比的记录没有 Excel 导出。'
export const COMPARE_SESSION_MESSAGES = {
  SIGN_IN_REQUIRED,
  READ_DENIED,
  NOT_FOUND,
  BAD_INPUT,
  FINALIZED,
  BOM_MISSING,
  UNDECIDED_LEFT,
  ROW_OPEN_LEFT,
  ROW_NOT_DECIDABLE,
  BASE_UNDECIDED,
  CARRY_FAILED,
  TARGET_DECIDED,
  NO_CANDIDATE,
  NO_CANDIDATE_CONVERSION,
  TIED,
  NOT_CURRENT,
  NOT_FILES,
  FILE_MISSING,
  NOTHING_TO_REVOKE,
  CONVERSION_NOT_EXPORTABLE,
} as const

const DECISION_PAGE = 500
const HISTORY_LIMIT = 200
const RECORD_LIMIT = 5000

// ---------- 存在记录里的样子 ----------
type VersionSnapshot = { summary: BomCompareReport['summary']; keys: string[]; baseLabel: string; targetLabel: string }
type ConversionSnapshot = { runId: string; keys: string[]; total: number; label: string }
type FilesSnapshot = { left: CompareFileMeta; right: CompareFileMeta; diff: BomDiffResult; keys: string[] }
type SessionSnapshot = Partial<VersionSnapshot & ConversionSnapshot & FilesSnapshot>

type RawSession = {
  id: string
  title: string
  kind: CompareKind
  status: CompareStatus
  customer: unknown
  baseBom: unknown
  targetBom: unknown
  bomFile: unknown
  leftFile: unknown
  rightFile: unknown
  snapshot: SessionSnapshot | null
  toDecide: number
  decided: number
  createdBy: unknown
  finalizedBy: unknown
  finalizedAt: string | null
  createdAt: string
}

type RawDecision = {
  id: string
  rowKey: string
  rowKind?: string | null
  choice: CompareChoice
  origin?: string | null
  baseRowId?: string | null
  targetRowId?: string | null
  reviewBatchId?: string | null
  reviewAction?: string | null
  reverts: unknown
  comment?: string | null
  createdBy: unknown
  createdAt: string
}

// ---------- 给页面的样子 ----------
export type CompareDecisionView = {
  id: string
  rowKey: string
  rowKind: string
  choice: CompareChoice
  origin: string
  comment: string
  // 这一处取舍写出的复核结论：批次号与动作（没有写结论时为空）
  reviewBatchId: string
  reviewAction: string
  createdByName: string
  createdAt: string
  reverts: string
}

export type CompareSessionView = {
  id: string
  title: string
  kind: CompareKind
  status: CompareStatus
  createdAt: string
  createdByName: string
  finalizedAt: string
  finalizedByName: string
  customerId: string
  customerName: string
  baseBomId: string
  targetBomId: string
  bomFileId: string
  // 当时的汇总数字（换版与两个文件：五类差异；转换：行数）
  summary: Record<string, number>
  // 此刻应定的行（转换对比：此刻待定的行加这份记录里定了的行）
  keys: string[]
  toDecide: number
  decided: number
  // 转换对比：此刻这份 BOM 还待定的行数
  openRows: number
  // 记录建立之后行或匹配运行变过：能看，取舍以现在的数据为准
  stale: boolean
  // 引用的 BOM 已经不在：只能看
  missing: boolean
  canDecide: boolean
  // 每一行最新的一条取舍（键是行标识）
  decisions: Record<string, CompareDecisionView>
  // 全部取舍，新的在前
  history: CompareDecisionView[]
  // 两个上传的文件：保存下来的那一份对比结果
  files: { left: CompareFileMeta; right: CompareFileMeta; diff: BomDiffResult } | null
}

type Live = { keys?: string[]; openRows?: number; runId?: string }
type Effect = { rowKind: string; baseRowId: string; targetRowId: string; reviewBatchId: string; reviewAction: string }

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}
const relationName = (value: unknown, field: string): string => (value && typeof value === 'object' ? String((value as Record<string, unknown>)[field] ?? '') : '')
const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})

const assertSignedIn = (user: Actor): void => {
  if (!user) throw new PublicError(SIGN_IN_REQUIRED, 401)
  if (!can(user, 'bom.read')) throw new PublicError(READ_DENIED, 403)
}
// 取舍要有的权限点：两个上传的文件没有系统里的 BOM，与做这次对比是同一个权限点；换版与转换的取舍经复核入口写结论
const decidePermission = (kind: CompareKind): 'bom.import' | 'bom.review' => (kind === 'files' ? 'bom.import' : 'bom.review')
const canDecideKind = (user: Actor, kind: CompareKind): boolean => Boolean(user) && can(user, decidePermission(kind))
const assertCanDecide = (kind: CompareKind, user: Actor): void => {
  assertSignedIn(user)
  const permission = decidePermission(kind)
  if (!can(user, permission)) throw new PublicError(deniedMessage(permission), 403)
}

const collectDecisions = async (payload: Payload, sessionId: string): Promise<RawDecision[]> => {
  const docs: RawDecision[] = []
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'compare-decisions',
      where: { session: { equals: sessionId } },
      sort: '-createdAt',
      limit: DECISION_PAGE,
      page,
      depth: 0,
      overrideAccess: true,
    })
    docs.push(...(result.docs as unknown as RawDecision[]))
    if (!result.hasNextPage) return docs
  }
}

const namesOf = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const names = new Map<string, string>()
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return names
  const result = await payload.find({ collection: 'users', where: { id: { in: unique } }, limit: unique.length, depth: 0, overrideAccess: true })
  for (const doc of result.docs) {
    const record = doc as unknown as Record<string, unknown>
    names.set(String(record.id), String(record.username || record.email || record.id))
  }
  return names
}

// 客户的名字。带权限读取时关系字段只展开当前账号读得到的那一部分（读不到的只剩编号）：没展开的按编号另取一次。
// 记录本身已经鉴过权（客户在自己的数据范围内，或是自己建的），取名字不再受文件库、客户表的读权限影响
const customerNamesOf = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const names = new Map<string, string>()
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return names
  const result = await payload.find({ collection: 'customers', where: { id: { in: unique } }, limit: unique.length, depth: 0, overrideAccess: true })
  for (const doc of result.docs) names.set(String(doc.id), String((doc as unknown as { name?: unknown }).name ?? ''))
  return names
}
const customerNameOf = async (payload: Payload, session: { customer: unknown }): Promise<string> => relationName(session.customer, 'name') || (await customerNamesOf(payload, [relationId(session.customer)])).get(relationId(session.customer)) || ''

const latestRunId = async (payload: Payload, bomFileId: string): Promise<string> => {
  if (!bomFileId) return ''
  const runs = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
  return runs.docs[0] ? String(runs.docs[0].id) : ''
}

// 此刻还待定的行（已匹配、待确认两种状态）
const openRowIds = async (payload: Payload, bomFileId: string): Promise<string[]> => {
  const ids: string[] = []
  if (!bomFileId) return ids
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { equals: bomFileId } }, { currentStatus: { in: ['matched', 'needs_review'] } }] },
      sort: 'rowNo',
      limit: DECISION_PAGE,
      page,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of result.docs) ids.push(String(doc.id))
    if (!result.hasNextPage) return ids
  }
}

// 应定的行里定了多少。open 是此刻还待定的行（转换对比用）：这一行在记录里有取舍、但结论之后被人重新打开了，不算定了
const progressOf = (keys: string[], current: Map<string, CompareDecisionView>, open: ReadonlySet<string> = new Set()): { toDecide: number; decided: number } => {
  let decided = 0
  for (const key of keys) {
    if (open.has(key)) continue
    const decision = current.get(key)
    if (decision && decision.choice !== 'revert') decided += 1
  }
  return { toDecide: keys.length, decided }
}

const toDecisionView = (raw: RawDecision, names: Map<string, string>): CompareDecisionView => {
  const actor = relationId(raw.createdBy)
  return {
    id: String(raw.id),
    rowKey: String(raw.rowKey ?? ''),
    rowKind: String(raw.rowKind ?? ''),
    choice: raw.choice,
    origin: String(raw.origin ?? 'manual'),
    comment: String(raw.comment ?? ''),
    reviewBatchId: String(raw.reviewBatchId ?? ''),
    reviewAction: String(raw.reviewAction ?? ''),
    createdByName: names.get(actor) || actor,
    createdAt: raw.createdAt ? String(raw.createdAt) : '',
    reverts: relationId(raw.reverts),
  }
}

// 一份记录给页面的样子。live 是此刻重新算出来的应定的行与待定行数（两个文件没有：用保存的那一份）
const buildView = async (payload: Payload, session: RawSession, user: Actor, live: Live = {}): Promise<CompareSessionView> => {
  const rawDecisions = await collectDecisions(payload, String(session.id))
  const names = await namesOf(payload, [relationId(session.createdBy), relationId(session.finalizedBy), ...rawDecisions.map((item) => relationId(item.createdBy))])
  const history = rawDecisions.map((item) => toDecisionView(item, names)).slice(0, HISTORY_LIMIT)
  const current = new Map<string, CompareDecisionView>()
  for (const decision of history) if (!current.has(decision.rowKey)) current.set(decision.rowKey, decision)

  const snapshot = asRecord(session.snapshot)
  const savedKeys = Array.isArray(snapshot.keys) ? (snapshot.keys as string[]) : []
  // 转换对比的应定的行是「此刻待定的」加「这份记录里定了的」：定了的行不再是待定，光看此刻待定的行进度永远是零
  const recordedKeys = [...current.entries()].filter(([, decision]) => decision.choice !== 'revert').map(([key]) => key)
  const openKeys = new Set(session.kind === 'conversion' ? (live.keys ?? []) : [])
  const keys = live.keys ? (session.kind === 'conversion' ? [...new Set([...live.keys, ...recordedKeys])] : live.keys) : savedKeys
  const { decided } = progressOf(keys, current, openKeys)
  const summary: Record<string, number> = {}
  for (const [key, value] of Object.entries(asRecord(snapshot.summary))) if (typeof value === 'number') summary[key] = value
  if (typeof snapshot.total === 'number') summary.total = snapshot.total

  const bomFileId = session.kind === 'conversion' ? relationId(session.bomFile) : ''
  const missing =
    session.kind === 'version' ? !relationId(session.baseBom) || !relationId(session.targetBom) : session.kind === 'conversion' ? !bomFileId : false
  let stale = false
  if (session.kind === 'version' && live.keys) stale = live.keys.length !== savedKeys.length || live.keys.some((key, index) => key !== savedKeys[index])
  if (session.kind === 'conversion' && typeof snapshot.runId === 'string' && live.runId !== undefined) stale = snapshot.runId !== live.runId

  const files =
    session.kind === 'files' && snapshot.left && snapshot.right && snapshot.diff
      ? { left: snapshot.left as unknown as CompareFileMeta, right: snapshot.right as unknown as CompareFileMeta, diff: snapshot.diff as unknown as BomDiffResult }
      : null

  return {
    id: String(session.id),
    title: session.title,
    kind: session.kind,
    status: session.status,
    createdAt: session.createdAt ? String(session.createdAt) : '',
    createdByName: names.get(relationId(session.createdBy)) || relationId(session.createdBy),
    finalizedAt: session.finalizedAt ? String(session.finalizedAt) : '',
    finalizedByName: names.get(relationId(session.finalizedBy)) || relationId(session.finalizedBy),
    customerId: relationId(session.customer),
    customerName: await customerNameOf(payload, session),
    baseBomId: relationId(session.baseBom),
    targetBomId: relationId(session.targetBom),
    bomFileId,
    summary,
    keys,
    toDecide: keys.length,
    decided,
    openRows: live.openRows ?? 0,
    stale,
    missing,
    canDecide: session.status === 'open' && !missing && canDecideKind(user, session.kind),
    decisions: Object.fromEntries(current),
    history,
    files,
  }
}

const loadSession = async (payload: Payload, sessionId: string, user: Actor): Promise<RawSession> => {
  assertSignedIn(user)
  const id = String(sessionId || '').trim()
  if (!id) throw new PublicError(NOT_FOUND, 404)
  // 授权在这一步完成：显式 overrideAccess: false，范围之外与不存在一律 404
  const doc = await payload.findByID({ collection: 'compare-sessions', id, user, depth: 1, overrideAccess: false }).catch(() => null)
  if (!doc || !canSeeCompareRecord(user, doc as unknown as RawSession)) throw new PublicError(NOT_FOUND, 404)
  return doc as unknown as RawSession
}

const assertOpen = (session: RawSession): void => {
  if (session.status !== 'open') throw new PublicError(FINALIZED, 422)
  const missing =
    session.kind === 'version' ? !relationId(session.baseBom) || !relationId(session.targetBom) : session.kind === 'conversion' ? !relationId(session.bomFile) : false
  if (missing) throw new PublicError(BOM_MISSING, 422)
}

const findOpenSession = async (payload: Payload, where: Where, user: Actor): Promise<RawSession | null> => {
  const result = await payload.find({ collection: 'compare-sessions', where, user, overrideAccess: false, sort: '-createdAt', limit: 1, depth: 1 })
  return (result.docs[0] as unknown as RawSession | undefined) ?? null
}

const createSession = async (payload: Payload, data: Partial<DataFromCollectionSlug<'compare-sessions'>>, user: Actor): Promise<RawSession> => {
  const created = await payload.create({
    collection: 'compare-sessions',
    data: { ...data, status: 'open', createdBy: String(user?.id ?? '') } as DataFromCollectionSlug<'compare-sessions'>,
    user,
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: String(user?.id ?? ''),
    module: 'bom',
    action: 'compare_session_create',
    targetType: 'compare-sessions',
    targetId: String(created.id),
    afterData: { kind: data.kind, title: data.title, toDecide: data.toDecide ?? 0 },
  })
  return created as unknown as RawSession
}

// 写一条取舍。只追加：这里只有 create
const appendDecision = async (
  payload: Payload,
  session: RawSession,
  input: Effect & { rowKey: string; choice: CompareChoice; origin: 'manual' | 'carry' | 'batch'; reverts?: string; comment?: string },
  user: Actor,
): Promise<RawDecision> => {
  const created = await payload.create({
    collection: 'compare-decisions',
    data: {
      session: String(session.id),
      rowKey: input.rowKey ?? '',
      rowKind: input.rowKind,
      choice: input.choice,
      origin: input.origin,
      baseRowId: input.baseRowId || undefined,
      targetRowId: input.targetRowId || undefined,
      reviewBatchId: input.reviewBatchId || undefined,
      reviewAction: input.reviewAction || undefined,
      reverts: input.reverts || undefined,
      comment: input.comment || undefined,
      customer: relationId(session.customer) || undefined,
      createdBy: String(user?.id ?? ''),
    },
    user,
    overrideAccess: true,
  })
  return created as unknown as RawDecision
}

// 取舍之后：按此刻应定的行重算一遍，记录上的计数（列表页用）跟着改，再把这份记录回给页面。
// 调用方手上已经有此刻应定的行时传进来，省得把两份 BOM 再对比一遍（取舍不改差异，写结论之前算出来的仍然有效）
const settle = async (payload: Payload, session: RawSession, user: Actor, live?: Live): Promise<CompareSessionView> => {
  const view = await buildView(payload, session, user, live ?? (await liveOf(payload, session, user)))
  await payload.update({ collection: 'compare-sessions', id: String(session.id), data: { toDecide: view.toDecide, decided: view.decided }, overrideAccess: true })
  return view
}

// ---------- 换版对比：两个版本 ----------
const versionKeys = (report: BomCompareReport): string[] => report.rows.filter((row) => entryNeedsChoice(row)).map(diffEntryKey)

// 打开一对版本的对比记录。create 为 false 时只找现成的（同一对版本进行中的那一条），没有就回 null——看对比不建记录；
// create 为 true 时没有就新建
export const openVersionSession = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; user: Actor; create: boolean },
): Promise<{ session: CompareSessionView | null; report: BomCompareReport }> => {
  assertSignedIn(input.user)
  // 建记录就是开始取舍：要有这种对比取舍的权限点
  if (input.create) assertCanDecide('version', input.user)
  const baseBomId = String(input.baseBomId || '').trim()
  const targetBomId = String(input.targetBomId || '').trim()
  const report = await compareBomVersions(payload, { baseBomId, targetBomId, user: input.user })
  const keys = versionKeys(report)
  let session = await findOpenSession(
    payload,
    { and: [{ kind: { equals: 'version' } }, { status: { equals: 'open' } }, { baseBom: { equals: baseBomId } }, { targetBom: { equals: targetBomId } }] },
    input.user,
  )
  if (!session && input.create) {
    session = await createSession(
      payload,
      {
        kind: 'version',
        title: `${report.base.versionLabel} → ${report.target.versionLabel}`,
        customer: report.base.customerId || undefined,
        baseBom: baseBomId,
        targetBom: targetBomId,
        snapshot: { summary: report.summary, keys, baseLabel: report.base.versionLabel, targetLabel: report.target.versionLabel },
        toDecide: keys.length,
        decided: 0,
      },
      input.user,
    )
  }
  return { session: session ? await buildView(payload, session, input.user, { keys }) : null, report }
}

// ---------- 转换对比：一份 BOM 的转换前后 ----------
export const openConversionSession = async (payload: Payload, input: { bomFileId: string; user: Actor; create: boolean }): Promise<CompareSessionView | null> => {
  assertSignedIn(input.user)
  if (input.create) assertCanDecide('conversion', input.user)
  const bomFileId = String(input.bomFileId || '').trim()
  if (!bomFileId) throw new PublicError(NOT_FOUND, 404)
  // 授权在这一步完成：客户范围之外的 BOM 由 bom-files 的访问控制拦下
  const bom = (await payload
    .findByID({ collection: 'bom-files', id: bomFileId, depth: 1, user: input.user, overrideAccess: false })
    .catch(() => null)) as unknown as { versionLabel?: string | null; customer?: unknown; rowCount?: number | null } | null
  if (!bom) throw new PublicError(NOT_FOUND, 404)
  const keys = await openRowIds(payload, bomFileId)
  const runId = await latestRunId(payload, bomFileId)
  let session = await findOpenSession(payload, { and: [{ kind: { equals: 'conversion' } }, { status: { equals: 'open' } }, { bomFile: { equals: bomFileId } }] }, input.user)
  if (!session && input.create) {
    const snapshot: ConversionSnapshot = { runId, keys, total: Number(bom.rowCount ?? 0), label: String(bom.versionLabel || '') }
    session = await createSession(
      payload,
      { kind: 'conversion', title: snapshot.label || bomFileId, customer: relationId(bom.customer) || undefined, bomFile: bomFileId, snapshot, toDecide: keys.length, decided: 0 },
      input.user,
    )
  }
  return session ? buildView(payload, session, input.user, { keys, openRows: keys.length, runId }) : null
}

// ---------- 两个上传的文件 ----------
export const createFilesSession = async (
  payload: Payload,
  input: { left: CompareFileParse & { buffer: Buffer }; right: CompareFileParse & { buffer: Buffer }; diff: BomDiffResult; user: Actor },
): Promise<CompareSessionView> => {
  const { user } = input
  assertCanDecide('files', user)
  // 两个文件进对象存储并登记到文件库：以后打开这份记录、导出合并结果都从这里取
  const store = async (file: CompareFileParse & { buffer: Buffer }) => {
    const stored = await putObject({ type: 'bom', originalFilename: file.fileName, buffer: file.buffer, contentType: 'application/octet-stream' })
    const record = await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: file.fileName,
      mimeType: 'application/octet-stream',
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: user?.id ? String(user.id) : undefined,
      sourceType: 'bom',
    })
    return String(record.id)
  }
  const [leftFile, rightFile] = await Promise.all([store(input.left), store(input.right)])
  const keys = input.diff.entries.filter(entryNeedsChoice).map(diffEntryKey)
  const snapshot: FilesSnapshot = { left: compareFileMeta(input.left), right: compareFileMeta(input.right), diff: input.diff, keys }
  const session = await createSession(
    payload,
    { kind: 'files', title: `${input.left.fileName} ↔ ${input.right.fileName}`, leftFile, rightFile, snapshot, toDecide: keys.length, decided: 0 },
    user,
  )
  return buildView(payload, session, user)
}

// ---------- 读 ----------
// 此刻重新算出来的应定的行：换版对比是差异里要人定的那些，转换对比是这份 BOM 还待定的行（连同当前的匹配运行）。
// 引用的 BOM 已经不在、或记录是两个上传的文件时回空的——那两种直接用保存下来的那一份
const liveOf = async (payload: Payload, session: RawSession, user: Actor): Promise<Live> => {
  if (session.kind === 'version') {
    const baseBomId = relationId(session.baseBom)
    const targetBomId = relationId(session.targetBom)
    if (!baseBomId || !targetBomId) return {}
    const report = await compareBomVersions(payload, { baseBomId, targetBomId, user })
    return { keys: versionKeys(report) }
  }
  if (session.kind === 'conversion') {
    const bomFileId = relationId(session.bomFile)
    if (!bomFileId) return {}
    const [keys, runId] = await Promise.all([openRowIds(payload, bomFileId), latestRunId(payload, bomFileId)])
    return { keys, openRows: keys.length, runId }
  }
  return {}
}

// 重新打开一份记录：换版与转换按现在的数据重算、套上保存的取舍；两个文件用保存下来的那一份结果
export const getCompareSession = async (payload: Payload, input: { sessionId: string; user: Actor }): Promise<CompareSessionView> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  return buildView(payload, session, input.user, await liveOf(payload, session, input.user))
}

export type CompareSessionListItem = Pick<
  CompareSessionView,
  'id' | 'title' | 'kind' | 'status' | 'createdAt' | 'createdByName' | 'finalizedAt' | 'toDecide' | 'decided' | 'customerId' | 'customerName' | 'baseBomId' | 'targetBomId' | 'bomFileId'
>

export const COMPARE_SESSIONS_PAGE_SIZE = 20
// 开放接口的列表接口可以自己定每页多少条（页面固定 20）
export const COMPARE_SESSIONS_MAX_PAGE_SIZE = 100
export const listCompareSessions = async (
  payload: Payload,
  input: { user: Actor; page?: number; kind?: string; status?: string; limit?: number; baseBomId?: string; targetBomId?: string },
): Promise<{ docs: CompareSessionListItem[]; page: number; totalPages: number; totalDocs: number; kind: string; status: string; limit: number }> => {
  assertSignedIn(input.user)
  const kind = (COMPARE_KINDS as readonly string[]).includes(input.kind || '') ? String(input.kind) : ''
  const status = (COMPARE_STATUSES as readonly string[]).includes(input.status || '') ? String(input.status) : ''
  // 按哪一对版本筛（开放接口用）：给了就只列这一对版本的记录，定稿的也在内
  const baseBomId = String(input.baseBomId || '').trim()
  const targetBomId = String(input.targetBomId || '').trim()
  const asked = Math.floor(Number(input.limit))
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(COMPARE_SESSIONS_MAX_PAGE_SIZE, Math.max(1, asked)) : COMPARE_SESSIONS_PAGE_SIZE
  const conditions: Where[] = []
  if (kind) conditions.push({ kind: { equals: kind } })
  if (status) conditions.push({ status: { equals: status } })
  if (baseBomId) conditions.push({ baseBom: { equals: baseBomId } })
  if (targetBomId) conditions.push({ targetBom: { equals: targetBomId } })
  const where: Where | undefined = conditions.length === 0 ? undefined : conditions.length === 1 ? conditions[0] : { and: conditions }
  const result = await payload.find({
    collection: 'compare-sessions',
    where,
    user: input.user,
    overrideAccess: false,
    sort: '-createdAt',
    limit,
    page: Math.max(1, input.page || 1),
    depth: 1,
  })
  const docs = result.docs as unknown as RawSession[]
  const names = await namesOf(payload, docs.map((item) => relationId(item.createdBy)))
  const customerNames = await customerNamesOf(
    payload,
    docs.map((item) => relationId(item.customer)),
  )
  return {
    docs: docs.map((item) => ({
      id: String(item.id),
      title: item.title,
      kind: item.kind,
      status: item.status,
      createdAt: item.createdAt ? String(item.createdAt) : '',
      createdByName: names.get(relationId(item.createdBy)) || relationId(item.createdBy),
      finalizedAt: item.finalizedAt ? String(item.finalizedAt) : '',
      toDecide: Number(item.toDecide ?? 0),
      decided: Number(item.decided ?? 0),
      customerId: relationId(item.customer),
      customerName: relationName(item.customer, 'name') || customerNames.get(relationId(item.customer)) || '',
      baseBomId: relationId(item.baseBom),
      targetBomId: relationId(item.targetBom),
      bomFileId: relationId(item.bomFile),
    })),
    page: result.page ?? 1,
    totalPages: result.totalPages,
    totalDocs: result.totalDocs,
    kind,
    status,
    limit,
  }
}

// 保存下来的取舍换成核心包合并用的写法：保留原始 = base（左侧 / 旧的那一行），确认更改 = target（右侧 / 新的那一行）
export const mergeChoicesOf = (session: Pick<CompareSessionView, 'decisions'>): Record<string, DiffChoice> => {
  const choices: Record<string, DiffChoice> = {}
  for (const [key, decision] of Object.entries(session.decisions)) {
    if (decision.choice === 'keep') choices[key] = 'base'
    else if (decision.choice === 'accept') choices[key] = 'target'
  }
  return choices
}

// ---------- 取舍 ----------
const hasDecision = (review: VersionReviewSnapshot | null | undefined): boolean => Boolean(review && review.action !== 'reopen')

// 这一行最近一次运行里排第一的候选（选中的那只，没有就用名次最靠前的）；首选并列时回 tied
const topCandidate = async (payload: Payload, rowId: string, runId: string): Promise<{ candidateId: string; tied: boolean }> => {
  if (!runId) return { candidateId: '', tied: false }
  const [candidates, row] = await Promise.all([
    payload.find({
      collection: 'matching-candidates',
      where: { and: [{ bomRow: { equals: rowId } }, { matchingRun: { equals: runId } }] },
      sort: 'rank',
      limit: 50,
      depth: 0,
      overrideAccess: true,
    }),
    payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true }).catch(() => null),
  ])
  const docs = candidates.docs as unknown as Array<Record<string, unknown>>
  const top = docs.find((item) => item.isSelected) ?? docs[0]
  const diagnostics = asRecord(asRecord(asRecord(row).normalizedData).matchingDiagnostics)
  return { candidateId: top ? String(top.id) : '', tied: diagnostics.topTied === true }
}

// 换版对比里一处差异的取舍落到新版那一行上：
//   确认更改   新版这一行就按新的来：有结论了只记一笔；没有就确认它排第一的候选（并列的、没有候选的请人到复核页处理）；被删除的行只记一笔
//   保留原始   旧版怎么定、新版这一行就怎么定：沿用旧版这一行的结论（位号移动与变更的行）；新增的行等于新版里不要它（忽略）；被删除的行只记一笔
// 回写的取舍与此刻应定的行（这一行在差异里的位置就是按它找到的）
const decideVersionRow = async (
  payload: Payload,
  session: RawSession,
  input: { rowKey: string; choice: CompareDecisionChoice; candidateId?: string; comment?: string; user: Actor },
): Promise<{ effect: Effect; keys: string[]; references?: VersionCarryReferences }> => {
  const baseBomId = relationId(session.baseBom)
  const targetBomId = relationId(session.targetBom)
  const report = await compareBomVersions(payload, { baseBomId, targetBomId, user: input.user })
  const keys = versionKeys(report)
  const row = report.rows.find((item) => diffEntryKey(item) === input.rowKey)
  if (!row || row.kind === 'unchanged') throw new PublicError(ROW_NOT_DECIDABLE, 422)
  const baseRowId = row.base?.rowId ?? ''
  const targetRowId = row.target?.rowId ?? ''
  const none: Effect = { rowKind: row.kind, baseRowId, targetRowId, reviewBatchId: '', reviewAction: '' }
  if (row.kind === 'removed') return { effect: none, keys }
  // 新版这一行此刻的结论（最近一条；没有、或最后一条是重新打开时为空）
  const action = hasDecision(row.target?.review) ? row.target?.review?.action : ''
  if (input.choice === 'accept') {
    // 已经按新版定了（确认了候选或手工绑定了物料）只记一笔；被忽略、被驳回或标成待处理的行照样确认——后点的为准，结论只追加
    if (action === 'confirm_candidate' || action === 'manual_bind') return { effect: { ...none, reviewAction: action }, keys }
    const top = input.candidateId ? { candidateId: input.candidateId, tied: false } : await topCandidate(payload, targetRowId, await latestRunId(payload, targetBomId))
    if (!top.candidateId) throw new PublicError(NO_CANDIDATE, 422)
    if (top.tied) throw new PublicError(TIED, 422)
    const result = await decideRow(payload, { rowId: targetRowId, user: input.user, decision: { action: 'confirm_candidate', candidateId: top.candidateId, comment: input.comment } })
    return { effect: { ...none, reviewBatchId: result.batchId, reviewAction: 'confirm_candidate' }, keys }
  }
  if (row.kind === 'added') {
    // 新版里不要这一行：按忽略处理（已经忽略过的只记一笔）
    if (action === 'ignore_row') return { effect: { ...none, reviewAction: action }, keys }
    const result = await decideRow(payload, { rowId: targetRowId, user: input.user, decision: { action: 'ignore_row', comment: input.comment } })
    return { effect: { ...none, reviewBatchId: result.batchId, reviewAction: 'ignore_row' }, keys }
  }
  if (!hasDecision(row.base?.review)) throw new PublicError(BASE_UNDECIDED, 422)
  if (hasDecision(row.target?.review)) throw new PublicError(TARGET_DECIDED, 422)
  // 只沿用这一行：差异类型是变更或位号移动（整批沿用只认未变化的行）
  // 这一行在旧版上引用的子 BOM 一起带过来（清单第 192 节）；带不过去只记在结果里，不算这一处取舍失败
  const result = await carryOverVersionReviews(payload, { baseBomId, targetBomId, user: input.user, rowIds: [targetRowId], includeRefdesMoved: true, kinds: [row.kind] })
  // 走到这里前置条件都查过了，没沿用成只可能是旧版确认的物料在新版的候选里对不上（见沿用服务），或刚被别人定了
  if (result.carriedCount === 0) throw new PublicError(CARRY_FAILED, 422)
  // 带得怎么样（真带了、有没带过去的、或出了意外）才回给页面提一句；没什么可带的就不提
  const references = hasCarryReferences(result.subBomReferences) ? result.subBomReferences : undefined
  return { effect: { ...none, reviewBatchId: result.batchId, reviewAction: row.base?.review?.action ?? '' }, keys, references }
}

// 转换对比里一行的取舍：确认更改 = 确认候选（替代），保留原始 = 驳回全部候选（保留原厂）。
// 行上已经有同向的结论时只记一笔；已经有反向的结论时照样写——后点的为准，结论只追加（与这个页面直接走复核接口时一样）
const decideConversionRow = async (
  payload: Payload,
  session: RawSession,
  input: { rowKey: string; choice: CompareDecisionChoice; candidateId?: string; comment?: string; user: Actor },
): Promise<Effect> => {
  const bomFileId = relationId(session.bomFile)
  const rowId = input.rowKey
  const row = (await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as { bomFile?: unknown; currentStatus?: unknown } | null
  if (!row || relationId(row.bomFile) !== bomFileId) throw new PublicError(ROW_NOT_DECIDABLE, 422)
  const currentStatus = String(row.currentStatus ?? '')
  const none: Effect = { rowKind: 'pending', baseRowId: '', targetRowId: rowId, reviewBatchId: '', reviewAction: '' }
  if (currentStatus === 'confirmed' && input.choice === 'accept') return none
  if (currentStatus === 'rejected' && input.choice === 'keep') return { ...none, reviewAction: 'reject_all' }
  const runId = await latestRunId(payload, bomFileId)
  const top = input.candidateId ? { candidateId: input.candidateId, tied: false } : await topCandidate(payload, rowId, runId)
  if (input.choice === 'accept') {
    if (!top.candidateId) throw new PublicError(NO_CANDIDATE_CONVERSION, 422)
    if (top.tied) throw new PublicError(TIED, 422)
    const result = await decideRow(payload, { rowId, user: input.user, decision: { action: 'confirm_candidate', candidateId: top.candidateId, comment: input.comment } })
    return { ...none, reviewBatchId: result.batchId, reviewAction: 'confirm_candidate' }
  }
  const result = await decideRow(payload, { rowId, user: input.user, decision: { action: 'reject_all', comment: input.comment } })
  return { ...none, rowKind: top.candidateId ? 'pending' : 'unmatched', reviewBatchId: result.batchId, reviewAction: 'reject_all' }
}

// 一处取舍之后回给页面的记录。换版对比的「保留原始」是沿用旧版这一行的结论：旧版这一行引用的子 BOM 也一起带过来，
// 带得怎么样（真带了、有没带过去的、或出了意外）放在 subBomReferences 里；没有可带的就没有这一项
export type DecideCompareRowResult = CompareSessionView & { subBomReferences?: VersionCarryReferences }

export const decideCompareRow = async (
  payload: Payload,
  input: { sessionId: string; rowKey: string; choice: CompareDecisionChoice; candidateId?: string; comment?: string; user: Actor },
): Promise<DecideCompareRowResult> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const rowKey = String(input.rowKey || '').trim()
  if (!rowKey) throw new PublicError(BAD_INPUT, 422)
  const detail = { rowKey, choice: input.choice, candidateId: String(input.candidateId || '').trim() || undefined, comment: String(input.comment || '').trim().slice(0, 1000), user: input.user }
  let effect: Effect
  // 换版对比找这一行时已经把两份 BOM 对比过了：此刻应定的行顺手带下来，回给页面时不再重算
  let live: Live | undefined
  let references: VersionCarryReferences | undefined
  if (session.kind === 'version') {
    const outcome = await decideVersionRow(payload, session, detail)
    effect = outcome.effect
    live = { keys: outcome.keys }
    references = outcome.references
  } else if (session.kind === 'conversion') effect = await decideConversionRow(payload, session, detail)
  else {
    const entries = (asRecord(session.snapshot).diff as unknown as { entries?: BomDiffResult['entries'] } | undefined)?.entries ?? []
    const entry = entries.find((item) => diffEntryKey(item) === rowKey)
    if (!entry || !entryNeedsChoice(entry)) throw new PublicError(ROW_NOT_DECIDABLE, 422)
    effect = { rowKind: entry.kind, baseRowId: entry.base?.rowId ?? '', targetRowId: entry.target?.rowId ?? '', reviewBatchId: '', reviewAction: '' }
  }
  const recorded = effect
  const created = await appendDecision(payload, session, { ...recorded, rowKey, choice: input.choice, origin: 'manual', comment: detail.comment }, input.user)
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'review',
    action: 'compare_decide',
    targetType: 'compare-sessions',
    targetId: String(session.id),
    afterData: { rowKey, rowKind: recorded.rowKind, choice: input.choice, reviewBatchId: recorded.reviewBatchId, reviewAction: recorded.reviewAction, decisionId: String(created.id) },
  })
  const view = await settle(payload, session, input.user, live)
  return references ? { ...view, subBomReferences: references } : view
}

// 只记录、不写结论的一批取舍：整批沿用之后补记（沿用服务已经把结论写好）、转换页的批量处理、两个文件里「其余全部按一侧处理」。
// rowKeys：换版对比传新版行的标识（差异的键），转换对比传 BOM 行，两个文件传差异的键
export const recordCompareDecisions = async (
  payload: Payload,
  input: { sessionId: string; rowKeys: string[]; choice: CompareDecisionChoice; origin: 'carry' | 'batch'; reviewBatchId?: string; reviewAction?: string; comment?: string; user: Actor },
): Promise<CompareSessionView> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const keys = [...new Set((input.rowKeys || []).map((item) => String(item || '').trim()).filter(Boolean))].slice(0, RECORD_LIMIT)
  if (keys.length === 0) throw new PublicError(BAD_INPUT, 422)
  const entries = (asRecord(session.snapshot).diff as unknown as { entries?: BomDiffResult['entries'] } | undefined)?.entries ?? []
  const needsChoice = new Set(entries.filter(entryNeedsChoice).map(diffEntryKey))
  let written = 0
  for (const rowKey of keys) {
    if (session.kind === 'files' && !needsChoice.has(rowKey)) continue
    const entry = session.kind === 'files' ? entries.find((item) => diffEntryKey(item) === rowKey) : undefined
    await appendDecision(
      payload,
      session,
      {
        rowKey,
        rowKind: entry?.kind ?? (session.kind === 'conversion' ? 'pending' : 'unchanged'),
        baseRowId: entry?.base?.rowId ?? '',
        targetRowId: session.kind === 'files' ? (entry?.target?.rowId ?? '') : rowKey,
        reviewBatchId: input.reviewBatchId ?? '',
        reviewAction: input.reviewAction ?? '',
        choice: input.choice,
        origin: input.origin,
        comment: input.comment,
      },
      input.user,
    )
    written += 1
  }
  // 结论本身由沿用服务或批量处理写过审计；这里记的是「补记进对比记录」这一笔，一行一条取舍太多，整批记一条
  if (written > 0) {
    await recordAudit(payload, {
      actor: String(input.user?.id ?? ''),
      module: 'review',
      action: 'compare_decide',
      targetType: 'compare-sessions',
      targetId: String(session.id),
      afterData: { choice: input.choice, origin: input.origin, reviewBatchId: input.reviewBatchId ?? '', rows: written },
    })
  }
  return settle(payload, session, input.user)
}

// 撤销一处取舍：追加一条「撤销」，指向被撤销的那一条。逐行取舍写出的结论只属于这一行时，把这一行的结论重新打开；
// 整批沿用与批量处理补记的取舍，撤销只撤记录、不动结论（那批里还有别的行，要改到复核页去改）
export const revertCompareDecision = async (payload: Payload, input: { sessionId: string; decisionId: string; user: Actor }): Promise<CompareSessionView> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const decisionId = String(input.decisionId || '').trim()
  const live = await liveOf(payload, session, input.user)
  const view = await buildView(payload, session, input.user, live)
  const target = view.history.find((item) => item.id === decisionId)
  if (!target || target.choice === 'revert') throw new PublicError(NOT_FOUND, 404)
  if (view.decisions[target.rowKey]?.id !== decisionId) throw new PublicError(NOT_CURRENT, 422)
  if (session.kind !== 'files' && target.origin === 'manual') {
    // 这一行此刻的结论如果是本记录里逐行取舍写出来的，一起重新打开。只记一笔的取舍（同向再点了一次）自己没有批次号：
    // 按这一行最近一条写出了同向结论的取舍去找。之后别人动过这一行，批次号就对不上，重新打开会跳过它，只撤记录
    const source = target.reviewBatchId ? target : view.history.find((item) => item.rowKey === target.rowKey && item.choice === target.choice && item.reviewBatchId)
    if (source) {
      await undoBatch(payload, {
        bomFileId: session.kind === 'version' ? relationId(session.targetBom) : relationId(session.bomFile),
        user: input.user,
        batchId: source.reviewBatchId,
      })
    }
  }
  await appendDecision(
    payload,
    session,
    { rowKey: target.rowKey, rowKind: target.rowKind, baseRowId: '', targetRowId: '', reviewBatchId: '', reviewAction: '', choice: 'revert', origin: 'manual', reverts: decisionId },
    input.user,
  )
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'review',
    action: 'compare_revert',
    targetType: 'compare-sessions',
    targetId: String(session.id),
    afterData: { rowKey: target.rowKey, reverts: decisionId },
  })
  return settle(payload, session, input.user, live)
}

// 纯函数：一个复核批次里此刻还能撤销的取舍——挂在那个批次上、仍是各自一行最新的取舍、本身不是撤销。
// 页面的「撤销这一批」与开放接口的按批撤销用的是同一个判断
export const revocableBatchTargetsOf = (current: CompareDecisionView[], reviewBatchId: string): CompareDecisionView[] =>
  current.filter((item) => item.reviewBatchId === reviewBatchId && item.choice !== 'revert')

// 撤销一批只记录的取舍（转换页「撤销这一批」之后）：给记录里挂在这一个复核批次上、仍是各自一行最新的取舍各追加一条「撤销」。
// 不动结论——调用方已经把那一批重新打开了
export const revertCompareBatch = async (payload: Payload, input: { sessionId: string; reviewBatchId: string; user: Actor }): Promise<CompareSessionView> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const reviewBatchId = String(input.reviewBatchId || '').trim()
  if (!reviewBatchId) throw new PublicError(BAD_INPUT, 422)
  const live = await liveOf(payload, session, input.user)
  const view = await buildView(payload, session, input.user, live)
  const targets = revocableBatchTargetsOf(Object.values(view.decisions), reviewBatchId)
  for (const target of targets) {
    await appendDecision(
      payload,
      session,
      { rowKey: target.rowKey, rowKind: target.rowKind, baseRowId: '', targetRowId: '', reviewBatchId: '', reviewAction: '', choice: 'revert', origin: 'manual', reverts: target.id },
      input.user,
    )
  }
  if (targets.length > 0) {
    await recordAudit(payload, {
      actor: String(input.user?.id ?? ''),
      module: 'review',
      action: 'compare_revert',
      targetType: 'compare-sessions',
      targetId: String(session.id),
      afterData: { reviewBatchId, rows: targets.length },
    })
  }
  return settle(payload, session, input.user, live)
}

// 开放接口的按批撤销（清单第 194 节）：与 revertCompareBatch 同一个语义——只追加撤销记录、不改历史、不动结论
// （整批沿用与批量处理写出的结论由调用方先在复核页重新打开）。另回撤销了几处；一批里没有可撤销的取舍时回 422，
// 不让调用方拿到一个什么都没发生的 200
export const revokeCompareBatchForApi = async (
  payload: Payload,
  input: { sessionId: string; reviewBatchId: string; user: Actor },
): Promise<{ session: CompareSessionView; revokedCount: number }> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const reviewBatchId = String(input.reviewBatchId || '').trim()
  if (!reviewBatchId) throw new PublicError(BAD_INPUT, 422)
  const live = await liveOf(payload, session, input.user)
  const view = await buildView(payload, session, input.user, live)
  const targets = revocableBatchTargetsOf(Object.values(view.decisions), reviewBatchId)
  if (targets.length === 0) throw new PublicError(NOTHING_TO_REVOKE, 422)
  for (const target of targets) {
    await appendDecision(
      payload,
      session,
      { rowKey: target.rowKey, rowKind: target.rowKind, baseRowId: '', targetRowId: '', reviewBatchId: '', reviewAction: '', choice: 'revert', origin: 'manual', reverts: target.id },
      input.user,
    )
  }
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'review',
    action: 'compare_revert',
    targetType: 'compare-sessions',
    targetId: String(session.id),
    afterData: { reviewBatchId, rows: targets.length, via: 'api' },
  })
  return { session: await settle(payload, session, input.user, live), revokedCount: targets.length }
}

// 开放接口的对比记录 Excel 导出（清单第 194 节），照应用里已有的导出服务、不另造口径：
//   换版对比    「差异汇总 / 物料汇总 / 逐行差异」那份工作簿（createBomCompareWorkbook，按现在的数据现算）；
//   两个文件    保存下来的左右文件按保存的取舍合并（exportFilesSession，还有没定的差异时 422）；
//   转换对比    没有 Excel 导出（逐行结果在记录里；转化结果文件走 GET /api/v1/boms/{id}/export），回 422。
// 页面的换版导出走导出队列由 Worker 生成文件；开放接口在请求里现算现回（数据范围照调用者算）
export const exportCompareSessionForApi = async (
  payload: Payload,
  input: { sessionId: string; user: Actor; locale: Locale },
): Promise<
  | { kind: 'version'; buffer: Buffer; filename: string; baseBomId: string; targetBomId: string; customerName: string }
  | { kind: 'files'; buffer: Buffer; filename: string; sessionId: string; leftName: string; rightName: string; leftRows: number; rightRows: number; differences: number }
> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  if (session.kind === 'conversion') throw new PublicError(CONVERSION_NOT_EXPORTABLE, 422)
  if (session.kind === 'files') {
    const exported = await exportFilesSession(payload, { sessionId: String(session.id), user: input.user, locale: input.locale })
    return {
      kind: 'files',
      buffer: exported.buffer,
      filename: exported.filename,
      sessionId: String(session.id),
      leftName: exported.leftName,
      rightName: exported.rightName,
      leftRows: exported.leftRows,
      rightRows: exported.rightRows,
      differences: exported.differences,
    }
  }
  const report = await compareBomVersions(payload, { baseBomId: relationId(session.baseBom), targetBomId: relationId(session.targetBom), user: input.user })
  const workbook = await createBomCompareWorkbook({ report, customerName: report.base.customerName, locale: input.locale })
  return { kind: 'version', buffer: workbook.buffer, filename: workbook.filename, baseBomId: report.base.id, targetBomId: report.target.id, customerName: report.base.customerName }
}

// 定稿：应定的都定了（转换对比看这份 BOM 此刻还有没有待定的行）才成；定稿之后这份记录不再改动
export const finalizeCompareSession = async (payload: Payload, input: { sessionId: string; user: Actor }): Promise<CompareSessionView> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  assertCanDecide(session.kind, input.user)
  assertOpen(session)
  const live = await liveOf(payload, session, input.user)
  const view = await buildView(payload, session, input.user, live)
  if (session.kind === 'conversion') {
    if (view.openRows > 0) throw new PublicError(ROW_OPEN_LEFT.replace('{n}', String(view.openRows)), 422)
  } else if (view.decided < view.toDecide) {
    throw new PublicError(UNDECIDED_LEFT.replace('{n}', String(view.toDecide - view.decided)), 422)
  }
  const updated = await payload.update({
    collection: 'compare-sessions',
    id: String(session.id),
    data: { status: 'finalized', finalizedAt: new Date().toISOString(), finalizedBy: String(input.user?.id ?? ''), toDecide: view.toDecide, decided: view.decided },
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'bom',
    action: 'compare_finalize',
    targetType: 'compare-sessions',
    targetId: String(session.id),
    afterData: { kind: session.kind, toDecide: view.toDecide, decided: view.decided },
  })
  // 定稿只改了状态，应定的行没变：回给页面的那一份按更新后的记录出，不再重算
  return buildView(payload, updated as unknown as RawSession, input.user, live)
}

// 整批沿用旧版的结论，并把沿用的行记进这一对版本的对比记录（清单第 192 节，开放接口用）。
// 页面是分三步做的（先建记录、沿用、再补记），这里一次做完：沿用之后才建记录，沿用没成就不会留下一条空记录；
// 记录建不成或补记不上不影响已经沿用好的结论，这时 session 是 null
export const carryOverWithRecord = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; includeRefdesMoved?: boolean; user: Actor },
): Promise<{ carryOver: CarryOverWithReferencesResult; session: CompareSessionView | null }> => {
  // 登录、权限点与客户范围的守卫在复核模块的沿用服务里（401 / 403 / 404）
  const carryOver = await carryOverVersionReviews(payload, {
    baseBomId: input.baseBomId,
    targetBomId: input.targetBomId,
    includeRefdesMoved: input.includeRefdesMoved,
    user: input.user,
  })
  const record = await openVersionSession(payload, { baseBomId: input.baseBomId, targetBomId: input.targetBomId, user: input.user, create: true }).catch(() => null)
  if (!record?.session) return { carryOver, session: null }
  const created: CompareSessionView = record.session
  if (carryOver.carriedRowIds.length === 0) return { carryOver, session: created }
  // 与页面补记的一样：保留原始、整批沿用之后补记，带着这一次沿用的批次号
  const session = await recordCompareDecisions(payload, {
    sessionId: String(created.id),
    rowKeys: carryOver.carriedRowIds,
    choice: 'keep',
    origin: 'carry',
    reviewBatchId: carryOver.batchId,
    user: input.user,
  }).catch(() => created)
  return { carryOver, session }
}

// 两个上传文件的对比记录导出合并结果：从对象存储取回两个文件，按保存下来的取舍合并
export const exportFilesSession = async (
  payload: Payload,
  input: { sessionId: string; user: Actor; locale: Locale },
): Promise<{ buffer: Buffer; filename: string; leftName: string; rightName: string; leftRows: number; rightRows: number; differences: number }> => {
  const session = await loadSession(payload, input.sessionId, input.user)
  if (session.kind !== 'files') throw new PublicError(NOT_FILES, 422)
  assertCanDecide('files', input.user)
  const view = await getCompareSession(payload, { sessionId: String(session.id), user: input.user })
  // 文件库记录按编号另取：带权限读取时关系只展开读得到的那一部分（文件库的读权限与这里无关），拿不到存储位置就导不出
  const stored = async (value: unknown) => {
    const id = relationId(value)
    if (!id) return null
    const record = (await payload.findByID({ collection: 'stored-files', id, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as Record<string, unknown> | null
    return record?.storageKey ? { bucket: String(record.bucket ?? ''), storageKey: String(record.storageKey), originalFilename: String(record.originalFilename ?? '') } : null
  }
  const [left, right] = await Promise.all([stored(session.leftFile), stored(session.rightFile)])
  if (!left || !right || !view.files) throw new PublicError(FILE_MISSING, 422)
  let tempDir = ''
  try {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-compare-session-'))
    const parse = async (file: { bucket: string; storageKey: string; originalFilename: string }, side: 'left' | 'right') => {
      const buffer = await getObjectBuffer(file.bucket, file.storageKey).catch(() => null)
      if (!buffer) throw new PublicError(FILE_MISSING, 422)
      const target = path.join(tempDir, `${side}-${path.basename(file.originalFilename).replace(/[^\w.\-]/g, '_') || 'bom.xlsx'}`)
      await writeFile(target, buffer)
      return parseCompareFile(target, side, file.originalFilename)
    }
    const [parsedLeft, parsedRight] = await Promise.all([parse(left, 'left'), parse(right, 'right')])
    const { buffer, filename } = await createCompareFilesWorkbook({
      left: parsedLeft,
      right: parsedRight,
      diff: view.files.diff,
      choices: mergeChoicesOf(view),
      locale: input.locale,
    })
    const summary = view.files.diff.summary
    return {
      buffer,
      filename,
      leftName: left.originalFilename,
      rightName: right.originalFilename,
      leftRows: parsedLeft.rowCount,
      rightRows: parsedRight.rowCount,
      differences: summary.changed + summary.refdesMoved + summary.added + summary.removed,
    }
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
