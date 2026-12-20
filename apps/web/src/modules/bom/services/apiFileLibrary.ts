// 文件库的开放接口服务（清单第 194 节）：列出、查看、下载与删除这个账号上传的、或按数据范围有权看的文件。
// 清单里只放两类文件（kind 枚举，焊接板子的文件等焊接模块做完后再加新的取值）：
//   bom      BOM 的原始文件（bom-files.file 指向的 stored-files 记录），包括还没有 BOM 引用、只是上传了的自家文件；
//   compare  两个上传文件的对比记录（kind = files）存进对象存储的左右两个文件（compare-sessions.leftFile / rightFile）。
// 转化结果与各类导出文件（sourceType = export）不在这里：它们经任务与导出接口取。
//
// 可见范围（与应用一致，三条路任一满足即能看到；「kind」按调用者看得见的引用算）：
//   1. 这份文件是密钥（账号）可见的某份 BOM 的原始文件——bom-files 的读取范围（scoped('bom.read', { customer })，
//      范围是全部 → 全部；按客户 → 客户清单内；只看本人 → bom-files 没有归属人字段，与应用一致、看不到）；
//   2. 它是密钥（账号）可见的对比记录的左右文件——compare-sessions 的读取范围（compareRecordAccess：
//      全部 → 全部；按客户 → 客户清单内；其余 → 自己建立的记录）；
//   3. 或者它是这个账号自己上传的（stored-files.uploadedBy，sourceType = bom）。
// 看不到的一律按 404 回，不透露存在性。
//
// 删除的规矩与应用一致（stored-files 集合的 requireNoDependents 钩子）：仍被 BOM（bom-files.file）或对比记录
// （compare-sessions.leftFile / rightFile）引用的拒绝（422，原因读得懂），保证追溯；只有不再被引用的才能删。
// 记录删掉之后对象留在存储里，由数据维护的存储对账与孤儿清理回收——应用的后台删除也是这个做法。
// 下载与删除都记审计（下载与关键文件的读取可追溯，PRD §9.4）。
import type { Payload, Where } from 'payload'

import { can, type Actor } from '@/lib/access/policy'
import { getObjectBuffer, isObjectMissingError } from '@/lib/storage/objectStorage'
import { PublicError } from '@/lib/utils/errors'
import { recordAudit } from '@/modules/platform'

const NOT_FOUND = '文件不存在或无权访问。'
// 与应用里 /api/stored-files/[id]/download 的同一句（i18n/apiMessages 已收录六种语言）
const OBJECT_MISSING = '文件的内容已经不在对象存储里了（文件库里的记录还在）。请联系管理员做一次存储对账。'

export const FILE_LIBRARY_MESSAGES = { NOT_FOUND, OBJECT_MISSING } as const

// 文件的种类（枚举，留好扩展位：焊接板子的文件以后加 'weld'）
export const API_FILE_KINDS = ['bom', 'compare'] as const
export type ApiFileKind = (typeof API_FILE_KINDS)[number]

// 一页收集引用时用的内部页大小（引用要收全，分页翻页收）
const REFERENCE_PAGE = 500

type RawStoredFile = {
  id: string
  filename: string
  originalFilename: string
  mimeType?: string | null
  size: number
  sha256: string
  bucket: string
  storageKey: string
  uploadedBy?: unknown
  sourceType?: string | null
  createdAt: string
}

export type ApiFileBomReference = { id: string; versionLabel: string; customerId: string; customerName: string }
export type ApiFileSessionReference = { id: string; title: string; side: 'left' | 'right'; kind: string; status: string }

export type ApiFileView = {
  id: string
  kind: ApiFileKind
  filename: string
  mimeType: string
  size: number
  sha256: string
  customerId: string
  customerName: string
  uploadedAt: string
  // 这份文件是不是调用者自己上传的（可见范围第三条路）
  uploadedBySelf: boolean
  // 引用它的记录（调用者看得见的那些）：哪份 BOM、哪条对比记录（被引用的文件删除接口会拒绝）
  references: { boms: ApiFileBomReference[]; compareSessions: ApiFileSessionReference[] }
  // 引用状态：还有记录引用着（referenced，删除会被拒绝）或已经没有（unreferenced，可以删）
  status: 'referenced' | 'unreferenced'
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value ?? '')
}

// ---------- 纯函数：给调用方的样子 ----------
// kind 的口径（按调用者看得见的引用算）：有 BOM 引用的是 BOM 的原始文件；只有对比记录引用的是对比的上传文件；
// 两者都没有的是自己上传、还没被任何记录引用的原始 BOM 文件（sourceType 只有 'bom' 才进清单）。
// 客户取第一份引用它的 BOM 的客户（对比记录的左右文件不挂客户，为空）
export const storedFileViewOf = (
  file: Pick<RawStoredFile, 'id' | 'filename' | 'originalFilename' | 'mimeType' | 'size' | 'sha256' | 'createdAt'>,
  references: { boms: ApiFileBomReference[]; compareSessions: ApiFileSessionReference[] },
  uploadedBySelf: boolean,
): ApiFileView => {
  const firstBom = references.boms[0]
  return {
    id: String(file.id),
    kind: references.boms.length > 0 ? 'bom' : references.compareSessions.length > 0 ? 'compare' : 'bom',
    filename: String(file.originalFilename || file.filename),
    mimeType: String(file.mimeType || 'application/octet-stream'),
    size: Number(file.size || 0),
    sha256: String(file.sha256 || ''),
    customerId: firstBom?.customerId ?? '',
    customerName: firstBom?.customerName ?? '',
    uploadedAt: file.createdAt ? String(file.createdAt) : '',
    uploadedBySelf,
    references,
    status: references.boms.length > 0 || references.compareSessions.length > 0 ? 'referenced' : 'unreferenced',
  }
}

// ---------- 引用的收集 ----------
// 两处都用 payload.find 带 user、overrideAccess: false：范围之外与不存在一样查不到，判断与应用里集合的读取访问
// 是同一条规则（bom-files 的 scoped('bom.read', { customer })、compare-sessions 的 compareRecordAccess）
const collectVisibleBomReferences = async (
  payload: Payload,
  input: { user: Actor; fileId?: string; customerId?: string },
): Promise<Map<string, ApiFileBomReference[]>> => {
  const byFile = new Map<string, ApiFileBomReference[]>()
  if (!input.user || !can(input.user, 'bom.read')) return byFile
  const conditions: Where[] = []
  if (input.fileId) conditions.push({ file: { equals: input.fileId } })
  if (input.customerId) conditions.push({ customer: { equals: input.customerId } })
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'bom-files',
      where: conditions.length > 0 ? { and: conditions } : undefined,
      sort: '-createdAt',
      limit: REFERENCE_PAGE,
      page,
      depth: 0,
      user: input.user,
      overrideAccess: false,
    })
    for (const doc of result.docs as unknown as Array<Record<string, unknown>>) {
      const fileId = relationId(doc.file)
      if (!fileId) continue
      const list = byFile.get(fileId) ?? []
      list.push({
        id: String(doc.id),
        versionLabel: String(doc.versionLabel ?? ''),
        customerId: relationId(doc.customer),
        customerName: '',
      })
      byFile.set(fileId, list)
    }
    if (!result.hasNextPage) return byFile
  }
}

const collectVisibleSessionReferences = async (
  payload: Payload,
  input: { user: Actor; fileId?: string; customerId?: string },
): Promise<Map<string, ApiFileSessionReference[]>> => {
  const byFile = new Map<string, ApiFileSessionReference[]>()
  if (!input.user || !can(input.user, 'bom.read')) return byFile
  const conditions: Where[] = [{ kind: { equals: 'files' } }]
  if (input.fileId) conditions.push({ or: [{ leftFile: { equals: input.fileId } }, { rightFile: { equals: input.fileId } }] })
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'compare-sessions',
      where: { and: conditions },
      sort: '-createdAt',
      limit: REFERENCE_PAGE,
      page,
      depth: 0,
      user: input.user,
      overrideAccess: false,
    })
    for (const doc of result.docs as unknown as Array<Record<string, unknown>>) {
      const record = (side: 'left' | 'right') => {
        const fileId = relationId(doc[side === 'left' ? 'leftFile' : 'rightFile'])
        if (!fileId) return
        const list = byFile.get(fileId) ?? []
        list.push({ id: String(doc.id), title: String(doc.title ?? ''), side, kind: String(doc.kind ?? 'files'), status: String(doc.status ?? '') })
        byFile.set(fileId, list)
      }
      record('left')
      record('right')
    }
    if (!result.hasNextPage) return byFile
  }
}

// 自己上传的文件：范围受限的账号也能看自己传的（可见范围第三条路），这一步显式查（不依赖 BOM 或对比记录可见）
const collectSelfUploadIds = async (payload: Payload, userId: string): Promise<Set<string>> => {
  const ids = new Set<string>()
  if (!userId) return ids
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'stored-files',
      where: { and: [{ uploadedBy: { equals: userId } }, { sourceType: { equals: 'bom' } }] },
      sort: '-createdAt',
      limit: REFERENCE_PAGE,
      page,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of result.docs) ids.add(String(doc.id))
    if (!result.hasNextPage) return ids
  }
}

// 客户的名字。带权限读取时关系字段只展开当前账号读得到的那一部分，名字统一按编号另取一次（compareSessions 服务同款做法）：
// 记录本身已经鉴过权，取名字不再受客户表的读权限影响
const resolveCustomerNames = async (payload: Payload, refs: Map<string, ApiFileBomReference[]>): Promise<void> => {
  const ids = [...new Set([...refs.values()].flat().map((item) => item.customerId).filter(Boolean))]
  if (ids.length === 0) return
  const result = await payload.find({ collection: 'customers', where: { id: { in: ids } }, limit: ids.length, depth: 0, overrideAccess: true })
  const names = new Map<string, string>()
  for (const doc of result.docs as unknown as Array<Record<string, unknown>>) names.set(String(doc.id), String(doc.name ?? ''))
  for (const list of refs.values()) for (const item of list) item.customerName = names.get(item.customerId) ?? ''
}

// 单份文件的引用（按调用者的范围）；可见 = 自己上传的，或两个方向至少有一处引用
const referencesOfOne = async (payload: Payload, fileId: string, user: Actor) => {
  const [boms, sessions] = await Promise.all([
    collectVisibleBomReferences(payload, { user, fileId }),
    collectVisibleSessionReferences(payload, { user, fileId }),
  ])
  return { boms: boms.get(fileId) ?? [], compareSessions: sessions.get(fileId) ?? [] }
}

const loadStoredFile = async (payload: Payload, fileId: string): Promise<RawStoredFile> => {
  const id = String(fileId || '').trim()
  if (!id) throw new PublicError(NOT_FOUND, 404)
  const doc = (await payload
    .findByID({ collection: 'stored-files', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as RawStoredFile | null
  if (!doc) throw new PublicError(NOT_FOUND, 404)
  return doc
}

// ---------- 读 ----------
export const getStoredFileForApi = async (
  payload: Payload,
  input: { fileId: string; user: Actor },
): Promise<ApiFileView> => {
  const file = await loadStoredFile(payload, input.fileId)
  const uploadedBySelf = relationId(file.uploadedBy) === String(input.user?.id ?? '')
  const references = await referencesOfOne(payload, String(file.id), input.user)
  // 可见范围的三条路：自己的上传、可见 BOM 的原始文件、可见对比记录的左右文件。都不是按不存在回
  if (!uploadedBySelf && references.boms.length === 0 && references.compareSessions.length === 0) {
    throw new PublicError(NOT_FOUND, 404)
  }
  await resolveCustomerNames(payload, new Map([[String(file.id), references.boms]]))
  return storedFileViewOf(file, references, uploadedBySelf)
}

// 单份文件的原件（下载用）：先按同一条可见范围判，再从对象存储取回内容。对象已经不在（记录还在）时回 404 与说明
export const downloadStoredFileForApi = async (
  payload: Payload,
  input: { fileId: string; user: Actor },
): Promise<{ buffer: Buffer; contentType: string; filename: string }> => {
  const file = await loadStoredFile(payload, input.fileId)
  const uploadedBySelf = relationId(file.uploadedBy) === String(input.user?.id ?? '')
  const references = await referencesOfOne(payload, String(file.id), input.user)
  if (!uploadedBySelf && references.boms.length === 0 && references.compareSessions.length === 0) {
    throw new PublicError(NOT_FOUND, 404)
  }
  let buffer: Buffer
  try {
    buffer = await getObjectBuffer(file.bucket, file.storageKey)
  } catch (error) {
    if (isObjectMissingError(error)) throw new PublicError(OBJECT_MISSING, 404)
    throw error
  }
  await recordAudit(payload, {
    actor: input.user?.id ? String(input.user.id) : null,
    module: 'export',
    action: 'download_file',
    targetType: 'stored-files',
    targetId: String(file.id),
    afterData: { filename: file.originalFilename || file.filename, sourceType: file.sourceType ?? null },
  })
  return { buffer, contentType: file.mimeType || 'application/octet-stream', filename: file.originalFilename || file.filename }
}

// ---------- 列表 ----------
// kind 与 customerId 先折进「可见编号的集合」再查库，分页（totalDocs / totalPages）因此是准的：
//   kind=bom      BOM 引用的编号 ∪ 自己上传但没有任何对比记录引用的编号（同时被 BOM 与对比记录引用的算 bom）；
//   kind=compare  只有对比记录引用的编号（排除同时被 BOM 引用的）；
//   customerId    只留这个客户的 BOM 引用的编号（对比记录的左右文件不挂客户，自然被筛掉）。
export type ApiFileListInput = {
  user: Actor
  kind?: string
  customerId?: string
  from?: string
  to?: string
  q?: string
  page?: number
  limit?: number
}

export const listStoredFilesForApi = async (
  payload: Payload,
  input: ApiFileListInput,
): Promise<{ data: ApiFileView[]; page: number; limit: number; totalDocs: number; totalPages: number }> => {
  const user = input.user
  if (!user) throw new PublicError(NOT_FOUND, 404)
  const customerId = String(input.customerId || '').trim()
  const wantedKind = (API_FILE_KINDS as readonly string[]).includes(input.kind || '') ? (input.kind as ApiFileKind) : ''
  const [boms, sessions, selfIds] = await Promise.all([
    collectVisibleBomReferences(payload, { user, customerId }),
    collectVisibleSessionReferences(payload, { user }),
    collectSelfUploadIds(payload, String(user.id ?? '')),
  ])
  const bomIds = new Set(boms.keys())
  const sessionIds = new Set(sessions.keys())
  // 按种类与客户折好可见编号：空集合直接回空页，不再打数据库
  let ids: Set<string>
  if (customerId) ids = bomIds
  else if (wantedKind === 'bom') ids = new Set([...bomIds, ...[...selfIds].filter((id) => !sessionIds.has(id))])
  else if (wantedKind === 'compare') ids = new Set([...sessionIds].filter((id) => !bomIds.has(id)))
  else ids = new Set([...bomIds, ...sessionIds, ...selfIds])
  if (ids.size === 0) return { data: [], page: 1, limit: 20, totalDocs: 0, totalPages: 1 }

  const conditions: Where[] = [{ id: { in: [...ids] } }]
  const q = String(input.q || '').trim()
  if (q) conditions.push({ or: [{ originalFilename: { contains: q } }, { filename: { contains: q } }] })
  const from = String(input.from || '').trim()
  if (from) conditions.push({ createdAt: { greater_than_equal: from } })
  const to = String(input.to || '').trim()
  if (to) conditions.push({ createdAt: { less_than_equal: to } })
  const asked = Math.floor(Number(input.limit))
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(100, Math.max(1, asked)) : 20
  const page = Math.max(1, Math.floor(Number(input.page)) || 1)
  const result = await payload.find({
    collection: 'stored-files',
    where: { and: conditions },
    sort: '-createdAt',
    limit,
    page,
    depth: 0,
    overrideAccess: true,
  })
  await resolveCustomerNames(payload, boms)
  const docs = result.docs as unknown as RawStoredFile[]
  const data = docs.map((doc) => {
    const fileId = String(doc.id)
    return storedFileViewOf(doc, { boms: boms.get(fileId) ?? [], compareSessions: sessions.get(fileId) ?? [] }, selfIds.has(fileId))
  })
  return { data, page: result.page ?? page, limit: result.limit ?? limit, totalDocs: result.totalDocs, totalPages: result.totalPages }
}

// ---------- 删 ----------
// 删除的规矩与应用一致：真正的拒绝在 stored-files 的 requireNoDependents 钩子里（仍被 BOM 或对比记录引用 → 422，
// 原因按请求语言取词），这里只做可见范围（404）与审计。对象留给数据维护的存储对账回收（与后台删除一致）
export const deleteStoredFileForApi = async (
  payload: Payload,
  input: { fileId: string; user: Actor },
): Promise<{ id: string; filename: string }> => {
  const file = await loadStoredFile(payload, input.fileId)
  const uploadedBySelf = relationId(file.uploadedBy) === String(input.user?.id ?? '')
  const references = await referencesOfOne(payload, String(file.id), input.user)
  if (!uploadedBySelf && references.boms.length === 0 && references.compareSessions.length === 0) {
    throw new PublicError(NOT_FOUND, 404)
  }
  await payload.delete({ collection: 'stored-files', id: String(file.id), overrideAccess: true })
  await recordAudit(payload, {
    actor: input.user?.id ? String(input.user.id) : null,
    module: 'system',
    action: 'delete_stored_file',
    targetType: 'stored-files',
    targetId: String(file.id),
    afterData: {
      filename: file.originalFilename || file.filename,
      sha256: file.sha256,
      size: Number(file.size || 0),
      sourceType: file.sourceType ?? null,
    },
  })
  return { id: String(file.id), filename: file.originalFilename || file.filename }
}
