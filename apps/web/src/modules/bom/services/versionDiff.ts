import { APIError } from 'payload'
import type { Payload, Where } from 'payload'
import {
  diffBomVersions,
  type BomDiffEntry,
  type BomDiffFieldName,
  type BomDiffKind,
  type BomDiffRowInput,
  type BomDiffSummary,
  type BomFieldChange,
} from '@autobom/core'

import { can, type Actor } from '@/lib/access/policy'

// BOM 换版对比只读查询服务（蓝图 4.4、阶段 5 N5-02）：
// 对比同一客户下的两份 BOM（基准旧版 vs 目标新版），结合两边最新运行的人工复核结论，
// 标出「新增 / 删除 / 变更 / 位号移动 / 未变化」与可安全沿用结论的未变化行

const SIGN_IN_REQUIRED = '请先登录后再进行 BOM 换版对比。'
const READ_DENIED = '当前账号没有「BOM：查看」权限。'
const BOM_NOT_FOUND = '所选 BOM 不存在或不在当前账号客户范围内。'
const SAME_BOM = '基准版本与目标版本不能是同一份 BOM。'
const CUSTOMER_MISMATCH = '只能对同一客户下的 BOM 进行换版对比。'

const DECIDED_STATUSES = new Set(['confirmed', 'rejected', 'ignored'])

export type BomVersionRef = {
  id: string
  versionLabel: string
  customerId: string
  customerName: string
  projectId: string
  projectName: string
  parseStatus: string
  rowCount: number
  createdAt: string
}

export type VersionReviewSnapshot = {
  action: 'confirm_candidate' | 'manual_bind' | 'reject_all' | 'mark_pending' | 'ignore_row' | 'reopen'
  selectedMaterialId: string
  selectedMaterialCode: string
  selectedMaterialName: string
  comment: string
  reviewedAt: string
}

export type BomCompareRow = {
  kind: BomDiffKind
  base: (BomDiffRowInput & { currentStatus: string; review: VersionReviewSnapshot | null }) | null
  target: (BomDiffRowInput & { currentStatus: string; review: VersionReviewSnapshot | null }) | null
  changes: BomFieldChange[]
  addedRefdes: string[]
  removedRefdes: string[]
  // 是否可直接沿用旧版人工结论：未变化行、旧版有非 reopen 结论、且新版该行尚未做人工结论
  canCarryOver: boolean
  // 位号移动且旧版有结论、新版待处理（用户显式勾选「含位号移动行」时可一并沿用）
  canCarryOverIfMoved: boolean
}

export type BomCompareReport = {
  base: BomVersionRef
  target: BomVersionRef
  summary: BomDiffSummary & {
    carryEligibleUnchanged: number
    carryEligibleMoved: number
  }
  rows: BomCompareRow[]
}

export type ComparableBomOption = {
  id: string
  versionLabel: string
  customerId: string
  customerName: string
  projectId: string
  projectName: string
  parseStatus: string
  rowCount: number
  createdAt: string
  sameProject: boolean
}

export type { BomDiffFieldName, BomDiffKind, BomFieldChange }

type RawDoc = Record<string, unknown>

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const relationName = (value: unknown): string =>
  value && typeof value === 'object' ? String((value as { name?: unknown }).name ?? '') : ''

const toRef = (doc: RawDoc): BomVersionRef => ({
  id: String(doc.id),
  versionLabel: String(doc.versionLabel ?? ''),
  customerId: relationId(doc.customer),
  customerName: relationName(doc.customer),
  projectId: relationId(doc.project),
  projectName: String(doc.projectName ?? ''),
  parseStatus: String(doc.parseStatus ?? ''),
  rowCount: Number(doc.rowCount ?? 0),
  createdAt: doc.createdAt ? String(doc.createdAt) : '',
})

const collectAll = async <T>(
  payload: Payload,
  collection: 'bom-rows' | 'bom-row-reviews',
  where: Where,
  sort: string,
): Promise<T[]> => {
  const docs: T[] = []
  for (let page = 1; ; page += 1) {
    const res = await payload.find({ collection, where, sort, limit: 500, page, depth: 0, overrideAccess: true })
    docs.push(...(res.docs as unknown as T[]))
    if (!res.hasNextPage) return docs
  }
}

type RawBomRow = {
  id: string
  rowNo: number
  refdes?: string | null
  customerPartNumber?: string | null
  manufacturerPN?: string | null
  description?: string | null
  packageRaw?: string | null
  qty?: number | null
  layer?: string | null
  currentStatus?: string | null
}

type RawReviewRow = {
  id: string
  bomRow: unknown
  action: VersionReviewSnapshot['action']
  selectedMaterial?: unknown
  comment?: string | null
  reviewedAt?: string | null
}

const loadBomRowsAndReviews = async (payload: Payload, bomFileId: string) => {
  const [rows, latestRuns] = await Promise.all([
    collectAll<RawBomRow>(payload, 'bom-rows', { bomFile: { equals: bomFileId } }, 'rowNo'),
    payload.find({
      collection: 'matching-runs',
      where: { bomFile: { equals: bomFileId } },
      sort: '-createdAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    }),
  ])
  const runId = latestRuns.docs[0]?.id ? String(latestRuns.docs[0].id) : ''
  const reviews = runId
    ? await collectAll<RawReviewRow>(payload, 'bom-row-reviews', { matchingRun: { equals: runId } }, '-reviewedAt')
    : []

  const latestByRow = new Map<string, RawReviewRow>()
  const materialIds = new Set<string>()
  for (const review of reviews) {
    const rowId = relationId(review.bomRow)
    if (!rowId || latestByRow.has(rowId)) continue
    latestByRow.set(rowId, review)
    const matId = relationId(review.selectedMaterial)
    if (matId) materialIds.add(matId)
  }

  const materialMap = new Map<string, { code: string; name: string }>()
  if (materialIds.size > 0) {
    const matRes = await payload.find({
      collection: 'materials',
      where: { id: { in: [...materialIds] } },
      limit: materialIds.size,
      depth: 0,
      overrideAccess: true,
    })
    for (const mat of matRes.docs) {
      materialMap.set(String(mat.id), {
        code: String(mat.materialCode ?? ''),
        name: String(mat.normalizedName ?? ''),
      })
    }
  }

  const rowMeta = new Map<string, { currentStatus: string; review: VersionReviewSnapshot | null }>()
  const diffInputs: BomDiffRowInput[] = rows.map((row) => {
    const rev = latestByRow.get(String(row.id))
    const matId = rev ? relationId(rev.selectedMaterial) : ''
    const matInfo = matId ? materialMap.get(matId) : undefined
    const review: VersionReviewSnapshot | null = rev
      ? {
          action: rev.action,
          selectedMaterialId: matId,
          selectedMaterialCode: matInfo?.code ?? '',
          selectedMaterialName: matInfo?.name ?? '',
          comment: String(rev.comment ?? ''),
          reviewedAt: rev.reviewedAt ? String(rev.reviewedAt) : '',
        }
      : null
    rowMeta.set(String(row.id), { currentStatus: String(row.currentStatus ?? 'unprocessed'), review })
    return {
      rowId: String(row.id),
      rowNo: Number(row.rowNo ?? 0),
      refdes: row.refdes ?? '',
      customerPartNumber: row.customerPartNumber ?? '',
      manufacturerPN: row.manufacturerPN ?? '',
      description: row.description ?? '',
      packageRaw: row.packageRaw ?? '',
      qty: typeof row.qty === 'number' ? row.qty : null,
      layer: row.layer ?? '',
    }
  })

  return { diffInputs, rowMeta }
}

const isCarryableReview = (review: VersionReviewSnapshot | null): boolean =>
  Boolean(review && review.action !== 'reopen')

export const compareBomVersions = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; user: Actor },
): Promise<BomCompareReport> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(input.user, 'bom.read')) throw new APIError(READ_DENIED, 403)
  const baseId = input.baseBomId.trim()
  const targetId = input.targetBomId.trim()
  if (!baseId || !targetId) throw new APIError('请同时指定基准版本与目标版本。', 422)
  if (baseId === targetId) throw new APIError(SAME_BOM, 422)

  // 严格按当前账号访问控制读取两份 BOM：范围外与不存在一律 404
  const [baseDoc, targetDoc] = await Promise.all([
    payload.findByID({ collection: 'bom-files', id: baseId, depth: 1, user: input.user, overrideAccess: false }).catch(() => null),
    payload.findByID({ collection: 'bom-files', id: targetId, depth: 1, user: input.user, overrideAccess: false }).catch(() => null),
  ])
  if (!baseDoc || !targetDoc) throw new APIError(BOM_NOT_FOUND, 404)

  const baseRef = toRef(baseDoc as unknown as RawDoc)
  const targetRef = toRef(targetDoc as unknown as RawDoc)
  if (baseRef.customerId !== targetRef.customerId) throw new APIError(CUSTOMER_MISMATCH, 422)

  const [baseData, targetData] = await Promise.all([
    loadBomRowsAndReviews(payload, baseId),
    loadBomRowsAndReviews(payload, targetId),
  ])

  const diff = diffBomVersions(baseData.diffInputs, targetData.diffInputs)
  let carryEligibleUnchanged = 0
  let carryEligibleMoved = 0

  const rows: BomCompareRow[] = diff.entries.map((entry: BomDiffEntry) => {
    const baseMeta = entry.base ? baseData.rowMeta.get(entry.base.rowId) : undefined
    const targetMeta = entry.target ? targetData.rowMeta.get(entry.target.rowId) : undefined
    const targetOpen = Boolean(entry.target && targetMeta && !DECIDED_STATUSES.has(targetMeta.currentStatus))
    const baseHasDecision = Boolean(baseMeta && isCarryableReview(baseMeta.review))
    const canCarryOver = entry.kind === 'unchanged' && baseHasDecision && targetOpen
    const canCarryOverIfMoved = entry.kind === 'refdes_moved' && baseHasDecision && targetOpen
    if (canCarryOver) carryEligibleUnchanged += 1
    if (canCarryOverIfMoved) carryEligibleMoved += 1

    return {
      kind: entry.kind,
      base: entry.base && baseMeta ? { ...entry.base, ...baseMeta } : null,
      target: entry.target && targetMeta ? { ...entry.target, ...targetMeta } : null,
      changes: entry.changes,
      addedRefdes: entry.addedRefdes,
      removedRefdes: entry.removedRefdes,
      canCarryOver,
      canCarryOverIfMoved,
    }
  })

  return {
    base: baseRef,
    target: targetRef,
    summary: { ...diff.summary, carryEligibleUnchanged, carryEligibleMoved },
    rows,
  }
}

// 列出可用于对比的 BOM：若给了 anchorBomId，优先排同项目再排同客户（按创建时间倒序）；否则列出范围内最近 BOM
export const listComparableBoms = async (
  payload: Payload,
  user: Actor,
  options: { anchorBomId?: string; customerId?: string } = {},
): Promise<ComparableBomOption[]> => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(user, 'bom.read')) throw new APIError(READ_DENIED, 403)

  let customerId = options.customerId?.trim() || ''
  let anchorProjectId = ''
  if (options.anchorBomId?.trim()) {
    const anchor = (await payload
      .findByID({ collection: 'bom-files', id: options.anchorBomId.trim(), depth: 0, user, overrideAccess: false })
      .catch(() => null)) as unknown as RawDoc | null
    if (anchor) {
      customerId = relationId(anchor.customer)
      anchorProjectId = relationId(anchor.project)
    }
  }

  const where: Where | undefined = customerId ? { customer: { equals: customerId } } : undefined
  const res = await payload.find({
    collection: 'bom-files',
    user,
    overrideAccess: false,
    where,
    sort: '-createdAt',
    limit: 100,
    depth: 1,
  })
  const items: ComparableBomOption[] = (res.docs as unknown as RawDoc[]).map((doc) => {
    const ref = toRef(doc)
    return {
      ...ref,
      sameProject: Boolean(anchorProjectId && ref.projectId === anchorProjectId),
    }
  })
  if (anchorProjectId) {
    items.sort((a, b) => Number(b.sameProject) - Number(a.sameProject) || b.createdAt.localeCompare(a.createdAt))
  }
  return items
}

export const BOM_COMPARE_MESSAGES = {
  SIGN_IN_REQUIRED,
  READ_DENIED,
  BOM_NOT_FOUND,
  SAME_BOM,
  CUSTOMER_MISMATCH,
} as const
