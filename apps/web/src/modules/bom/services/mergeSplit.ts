import { createHash } from 'node:crypto'
import { APIError } from 'payload'
import type { Payload, PayloadRequest } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { recordAudit } from '@/modules/platform'
import type { BomFile, BomRow } from '@/payload-types'

// 多文件合并为一份 BOM / 按行非破坏性拆分（平台蓝图 4.4 / N5-03）：
//   合并：选取同一客户下 2..20 份非转化中/非失败的 BOM，按所选顺序复制全部行组成一份新 BOM，
//         每行 normalizedData 保留 _origin（来源 BOM、文件名、行号）以便追溯，sourceBoms 指向全部来源 BOM。
//   拆分：从一份 BOM 中选取 1..N 行复制为一份新 BOM，原 BOM 及其行、候选、人工确认与审批完全不动（只追加、不破坏）。
//   权限：创建新 BOM 并触发匹配，沿用「BOM：上传转化」（bom.import）+ 客户范围约束。

export const MERGE_MAX_SOURCES = 20
export const MERGE_MAX_ROWS = 20000
export const LABEL_MAX = 200
export const NOTES_MAX = 2000

const SIGN_IN_REQUIRED = '请先登录后再操作 BOM 合并或拆分。'
const IMPORT_DENIED = '当前账号没有「BOM：上传转化」权限，不能合并或拆分 BOM。'
const MERGE_MIN_SOURCES = '至少需要选择 2 份不同的 BOM 才能合并。'
const MERGE_TOO_MANY = `一次最多合并 ${MERGE_MAX_SOURCES} 份 BOM。`
const LABEL_REQUIRED = '请填写新 BOM 的版本标识。'
const LABEL_TOO_LONG = `版本标识不能超过 ${LABEL_MAX} 个字符。`
const NOTES_TOO_LONG = `备注不能超过 ${NOTES_MAX} 个字符。`
const BOM_MISSING = '所选 BOM 不存在或无权访问。'
const CUSTOMER_MISMATCH = '只能合并同一客户下的 BOM。'
const SOURCE_NOT_READY = '正在解析、匹配中或失败的 BOM 不能参与合并或拆分。'
const EMPTY_ROWS = '所选 BOM 没有任何可复制的行。'
const TOO_MANY_ROWS = `合并后的总行数不能超过 ${MERGE_MAX_ROWS} 行。`
const SPLIT_ROWS_REQUIRED = '请至少选择 1 行进行拆分。'
const SPLIT_ROW_MISMATCH = '所选行中包含不属于当前 BOM 的记录。'
const PROJECT_INVALID = '所选项目不存在或不属于当前客户。'

export const MERGE_SPLIT_MESSAGES = {
  SIGN_IN_REQUIRED,
  IMPORT_DENIED,
  MERGE_MIN_SOURCES,
  MERGE_TOO_MANY,
  LABEL_REQUIRED,
  LABEL_TOO_LONG,
  NOTES_TOO_LONG,
  BOM_MISSING,
  CUSTOMER_MISMATCH,
  SOURCE_NOT_READY,
  EMPTY_ROWS,
  TOO_MANY_ROWS,
  SPLIT_ROWS_REQUIRED,
  SPLIT_ROW_MISMATCH,
  PROJECT_INVALID,
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const INACTIVE_PARSE_STATUSES = new Set(['uploaded', 'parsing', 'matching', 'failed'])

const validateLabelAndNotes = (labelRaw: unknown, notesRaw: unknown) => {
  const versionLabel = typeof labelRaw === 'string' ? labelRaw.trim() : ''
  if (!versionLabel) throw new APIError(LABEL_REQUIRED, 422)
  if (versionLabel.length > LABEL_MAX) throw new APIError(LABEL_TOO_LONG, 422)
  const notes = typeof notesRaw === 'string' ? notesRaw.trim() : ''
  if (notes.length > NOTES_MAX) throw new APIError(NOTES_TOO_LONG, 422)
  return { versionLabel, notes }
}

const validateProject = async (payload: Payload, projectId: string | null | undefined, customerId: string): Promise<string | undefined> => {
  const clean = typeof projectId === 'string' ? projectId.trim() : ''
  if (!clean) return undefined
  const project = (await payload
    .findByID({ collection: 'projects', id: clean, depth: 0, overrideAccess: true })
    .catch(() => null)) as { id?: string; customer?: unknown } | null
  if (!project || relationId(project.customer) !== customerId) {
    throw new APIError(PROJECT_INVALID, 422)
  }
  return String(project.id)
}

// 分页取完一份 BOM 的全部行（按原行号升序）
const loadAllRowsOfBom = async (payload: Payload, bomFileId: string): Promise<BomRow[]> => {
  const rows: BomRow[] = []
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: bomFileId } },
      sort: 'rowNo',
      limit: 500,
      page,
      depth: 0,
      overrideAccess: true,
    })
    rows.push(...(result.docs as BomRow[]))
    if (!result.hasNextPage) return rows
  }
}

// 在同一事务内顺序写入复制的行（避免单事务共享连接上并发查询触发 pg 警告）
const copyRowsLocked = async (
  payload: Payload,
  req: PayloadRequest,
  targetBomId: string,
  customerId: string,
  items: Array<{ sourceBomId: string; sourceLabel: string; row: BomRow }>,
) => {
  // 行上引用的子 BOM 跟着复制过去；合并时被引用的那一份也是来源之一的话不带走——它的行已经原样复制进来，再引用就重复算了
  const sourceIds = new Set(items.map((item) => item.sourceBomId))
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    const rowNo = i + 1
    const src = item.row
    const subBomId = relationId(src.subBom)
    const normalized = {
      ...asRecord(src.normalizedData),
      _origin: {
        bomFileId: item.sourceBomId,
        bomLabel: item.sourceLabel,
        rowId: src.id,
        rowNo: src.rowNo,
      },
    }
    await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: targetBomId,
        customer: customerId,
        rowNo,
        rawData: asRecord(src.rawData),
        customerPartNumber: src.customerPartNumber ?? undefined,
        manufacturerPN: src.manufacturerPN ?? undefined,
        description: src.description ?? undefined,
        refdes: src.refdes ?? undefined,
        qty: src.qty ?? undefined,
        packageRaw: src.packageRaw ?? undefined,
        layer: src.layer ?? undefined,
        normalizedData: normalized,
        parseErrors: src.parseErrors ?? undefined,
        subBom: subBomId && !sourceIds.has(subBomId) ? subBomId : undefined,
        currentStatus: 'parsed',
      },
      overrideAccess: true,
      req,
    })
  }
}

export type MergeBomsInput = {
  sourceBomIds: string[]
  versionLabel: string
  projectId?: string | null
  notes?: string
  runMatching?: boolean
  // 导出语言：重跑完成后自动刷新转化结果文件时用；没有时是中文
  locale?: string
  user: Actor | null
}

export type MergeBomsResult = {
  bomFileId: string
  versionLabel: string
  customerId: string
  rowCount: number
  sourceBomIds: string[]
  matchingQueued: boolean
}

export const mergeBomFiles = async (payload: Payload, input: MergeBomsInput): Promise<MergeBomsResult> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const actorId = String(input.user.id ?? '')
  if (!actorId || !can(input.user, 'bom.import')) throw new APIError(IMPORT_DENIED, 403)

  const sourceBomIds = [...new Set((input.sourceBomIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (sourceBomIds.length < 2) throw new APIError(MERGE_MIN_SOURCES, 422)
  if (sourceBomIds.length > MERGE_MAX_SOURCES) throw new APIError(MERGE_TOO_MANY, 422)
  const { versionLabel, notes } = validateLabelAndNotes(input.versionLabel, input.notes)

  // 按访问控制读取每一份来源 BOM（范围外与不存在一律 404）
  const sources: BomFile[] = []
  for (const id of sourceBomIds) {
    const doc = (await payload
      .findByID({ collection: 'bom-files', id, depth: 0, user: input.user, overrideAccess: false })
      .catch(() => null)) as BomFile | null
    if (!doc) throw new APIError(BOM_MISSING, 404)
    sources.push(doc)
  }

  const customerId = relationId(sources[0].customer)
  if (!canAccessCustomer(input.user, customerId)) throw new APIError(BOM_MISSING, 404)
  for (const src of sources) {
    if (relationId(src.customer) !== customerId) throw new APIError(CUSTOMER_MISMATCH, 422)
    if (INACTIVE_PARSE_STATUSES.has(src.parseStatus)) throw new APIError(SOURCE_NOT_READY, 422)
  }

  const primaryFileId = relationId(sources[0].file)
  const projectId = await validateProject(payload, input.projectId, customerId)

  const copied: Array<{ sourceBomId: string; sourceLabel: string; row: BomRow }> = []
  for (const src of sources) {
    const rows = await loadAllRowsOfBom(payload, src.id)
    for (const row of rows) {
      copied.push({ sourceBomId: src.id, sourceLabel: src.versionLabel, row })
    }
  }
  if (copied.length === 0) throw new APIError(EMPTY_ROWS, 422)
  if (copied.length > MERGE_MAX_ROWS) throw new APIError(TOO_MANY_ROWS, 422)

  const hash = createHash('sha256').update(`merge:${sourceBomIds.join(',')}:${Date.now()}`).digest('hex')
  const created = await runInTransaction(payload, async (req) => {
    const bom = (await payload.create({
      collection: 'bom-files',
      data: {
        file: primaryFileId,
        customer: customerId,
        versionLabel,
        source: 'bom-merge',
        derivationKind: 'merge',
        sourceBoms: sourceBomIds,
        // 物料库跟着来源 BOM（合并的几份是同一个客户的，用的是同一个库；早于物料库的 BOM 没有这一项）
        ...(relationId(sources[0].materialLibrary) ? { materialLibrary: relationId(sources[0].materialLibrary) } : {}),
        hash,
        parseStatus: 'parsed',
        rowCount: copied.length,
        uploadedBy: actorId,
        notes: notes || undefined,
        project: projectId,
      },
      overrideAccess: true,
      req,
    })) as BomFile
    await copyRowsLocked(payload, req, bom.id, customerId, copied)
    let queuedOutboxId = ''
    if (input.runMatching !== false) {
      queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'matching-queue',
        jobName: 'rerun-matching',
        jobId: `merge-matching-${bom.id}-${Date.now()}`,
        data: {
          bomFileId: bom.id,
          customerId,
          triggeredBy: actorId,
          matchMode: '性能优先',
          locale: input.locale,
        },
      })
    }
    return { bom, outboxId: queuedOutboxId }
  })

  await recordAudit(payload, {
    actor: actorId,
    module: 'bom',
    action: 'merge_boms',
    targetType: 'bom-files',
    targetId: created.bom.id,
    afterData: { sourceBomIds, rowCount: copied.length, versionLabel, customerId },
  })

  const matchingQueued = Boolean(created.outboxId)
  if (created.outboxId) await flushOutboxById(created.outboxId)

  return {
    bomFileId: created.bom.id,
    versionLabel,
    customerId,
    rowCount: copied.length,
    sourceBomIds,
    matchingQueued,
  }
}

export type SplitBomInput = {
  sourceBomId: string
  rowIds: string[]
  versionLabel: string
  projectId?: string | null
  notes?: string
  runMatching?: boolean
  // 导出语言：重跑完成后自动刷新转化结果文件时用；没有时是中文
  locale?: string
  user: Actor | null
}

export type SplitBomResult = {
  bomFileId: string
  versionLabel: string
  customerId: string
  rowCount: number
  sourceBomId: string
  matchingQueued: boolean
}

export const splitBomFile = async (payload: Payload, input: SplitBomInput): Promise<SplitBomResult> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const actorId = String(input.user.id ?? '')
  if (!actorId || !can(input.user, 'bom.import')) throw new APIError(IMPORT_DENIED, 403)

  const rowIds = [...new Set((input.rowIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (rowIds.length === 0) throw new APIError(SPLIT_ROWS_REQUIRED, 422)
  if (rowIds.length > MERGE_MAX_ROWS) throw new APIError(TOO_MANY_ROWS, 422)
  const { versionLabel, notes } = validateLabelAndNotes(input.versionLabel, input.notes)

  const source = (await payload
    .findByID({ collection: 'bom-files', id: input.sourceBomId, depth: 0, user: input.user, overrideAccess: false })
    .catch(() => null)) as BomFile | null
  if (!source) throw new APIError(BOM_MISSING, 404)

  const customerId = relationId(source.customer)
  if (!canAccessCustomer(input.user, customerId)) throw new APIError(BOM_MISSING, 404)
  if (INACTIVE_PARSE_STATUSES.has(source.parseStatus)) throw new APIError(SOURCE_NOT_READY, 422)

  // 拉取所选行并核对全部归属当前 BOM（保持原行号升序）
  const selectedSet = new Set(rowIds)
  const allRows = await loadAllRowsOfBom(payload, source.id)
  const matchedRows = allRows.filter((row) => selectedSet.has(row.id))
  if (matchedRows.length !== selectedSet.size) throw new APIError(SPLIT_ROW_MISMATCH, 422)

  const defaultProjectId = input.projectId === undefined ? relationId(source.project) || undefined : input.projectId
  const projectId = await validateProject(payload, defaultProjectId, customerId)

  const hash = createHash('sha256').update(`split:${source.id}:${matchedRows.map((r) => r.id).join(',')}:${Date.now()}`).digest('hex')
  const created = await runInTransaction(payload, async (req) => {
    const bom = (await payload.create({
      collection: 'bom-files',
      data: {
        file: relationId(source.file),
        customer: customerId,
        versionLabel,
        source: 'bom-split',
        derivationKind: 'split',
        sourceBoms: [source.id],
        // 物料库跟着来源 BOM
        ...(relationId(source.materialLibrary) ? { materialLibrary: relationId(source.materialLibrary) } : {}),
        hash,
        parseStatus: 'parsed',
        rowCount: matchedRows.length,
        uploadedBy: actorId,
        notes: notes || undefined,
        project: projectId,
      },
      overrideAccess: true,
      req,
    })) as BomFile
    await copyRowsLocked(
      payload,
      req,
      bom.id,
      customerId,
      matchedRows.map((row) => ({ sourceBomId: source.id, sourceLabel: source.versionLabel, row })),
    )
    let queuedOutboxId = ''
    if (input.runMatching !== false) {
      queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'matching-queue',
        jobName: 'rerun-matching',
        jobId: `split-matching-${bom.id}-${Date.now()}`,
        data: {
          bomFileId: bom.id,
          customerId,
          triggeredBy: actorId,
          matchMode: '性能优先',
          locale: input.locale,
        },
      })
    }
    return { bom, outboxId: queuedOutboxId }
  })

  await recordAudit(payload, {
    actor: actorId,
    module: 'bom',
    action: 'split_bom',
    targetType: 'bom-files',
    targetId: created.bom.id,
    afterData: { sourceBomId: source.id, rowCount: matchedRows.length, rowIds: matchedRows.map((r) => r.id), versionLabel, customerId },
  })

  const matchingQueued = Boolean(created.outboxId)
  if (created.outboxId) await flushOutboxById(created.outboxId)

  return {
    bomFileId: created.bom.id,
    versionLabel,
    customerId,
    rowCount: matchedRows.length,
    sourceBomId: source.id,
    matchingQueued,
  }
}
