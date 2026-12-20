import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import { can, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { PublicError } from '@/lib/utils/errors'
import { getObjectBuffer, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { recordAudit } from '@/modules/platform'
import type { StoredFile } from '@/payload-types'

import { canSeeBoard } from '../collections/SolderBoards'
import { SOLDER_MAX_FILE_BYTES, SOLDER_MAX_REFS, SOLDER_PAGE_SIZE, oversizeLimitMessage, refsLimitMessage } from './limits'
import { buildBoardPcbdata, extractIbomPageData, parseBomFile, parseOutlineFile, parsePlacementFiles, PCBDATA_FORMAT_VERSION, type BuiltBoardData, type SolderPcbData } from './parse'
import { boardRowsFromPcbdata, refsOfPcbdata, type SolderBoardRow } from './rows'

// 上传的把守口径在 services/limits.ts；这里按原名字再导出，路由与页面照常从入口取
// （客户端组件目前用不到这些常量，client.ts 没有导出；哪天要用再从 client.ts 补）
export { SOLDER_MAX_FILE_BYTES, SOLDER_MAX_REFS, SOLDER_PAGE_SIZE, oversizeLimitMessage, refsLimitMessage }

export type UploadFileInput = { buffer: Buffer; fileName: string; mimeType: string }

export type CreateBoardInput = {
  user: Actor
  title?: string
  customerId?: string
  placementFiles: UploadFileInput[]
  bomFile?: UploadFileInput
  outlineFile?: UploadFileInput
  ibomFile?: UploadFileInput
}

export type BoardListItem = {
  id: string
  title: string
  source: string
  createdAt: string
  customerId: string
  customerName: string
  components: number
  top: number
  bottom: number
  groups: number
  createdBy: string
}

export type SolderBoardDetail = {
  id: string
  title: string
  source: string
  createdAt: string
  customerId: string
  customerName: string
  stats: { components: number; top: number; bottom: number; groups: number; withPads: number }
  bbox: { minx: number; miny: number; maxx: number; maxy: number }
  // 左表的 BOM 行（值、封装、位号、数量、面）：从 pcbdata 还原，不含 pcbdata 本体
  rows: SolderBoardRow[]
  refs: string[]
  doneRefs: string[]
  warnings: string[]
}

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

// 判权限并返回收窄过的账号（调用处之后要用 user.id）
const requireUploadUser = (user: Actor): NonNullable<Actor> => {
  if (!user) throw new PublicError('请先登录后再使用 BOM焊接。', 401)
  if (!can(user, 'solder.upload')) throw new PublicError(deniedMessage('solder.upload'), 403)
  return user
}

const requireReadUser = (user: Actor): NonNullable<Actor> => {
  if (!user) throw new PublicError('请先登录后再使用 BOM焊接。', 401)
  if (!can(user, 'solder.read')) throw new PublicError(deniedMessage('solder.read'), 403)
  return user
}

type RawBoard = {
  id: string
  title: string
  source: string
  createdAt?: string
  customer?: unknown
  componentCount?: number
  topCount?: number
  bottomCount?: number
  groupCount?: number
  bboxMinX: number
  bboxMinY: number
  bboxMaxX: number
  bboxMaxY: number
  pcbdataFile?: unknown
  warnings?: unknown
  createdBy?: unknown
}

// 统一取板子：先按服务自己的权限判断（路由薄，权限点在服务里判），
// 再按 canSeeBoard 做归属判断（与集合的 boardRecordAccess 是同一条规则；overrideAccess 的读取不经过集合访问控制）。
// 嵌入令牌的签发（services/embed.ts）也走这一个入口，口径与详情、视图数据同一条
export const boardOf = async (payload: Payload, inputUser: Actor, boardId: string): Promise<{ board: RawBoard; user: NonNullable<Actor> }> => {
  const user = requireReadUser(inputUser)
  const record = await payload.findByID({ collection: 'solder-boards', id: boardId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!record || !canSeeBoard(user, record)) throw new PublicError('焊接板不存在或无权访问。', 404)
  return { board: record as unknown as RawBoard, user }
}

// 登记一份文件：进对象存储 + stored-files 一条记录。sourceType 用 StoredFiles 里现成的取值
// （'bom' = 上传的原始数据文件，'export' = 我们生成的 pcbdata JSON）：给焊接加专属取值要动 conversion 模块的
// StoredFiles 集合，那不在这一路的改动范围里，登记口径先记在这条注释里
const storeFile = async (payload: Payload, user: NonNullable<Actor>, file: UploadFileInput, kind: 'bom' | 'export'): Promise<StoredFile> => {
  const stored = await putObject({ type: kind, originalFilename: file.fileName, buffer: file.buffer, contentType: file.mimeType || 'application/octet-stream' })
  return ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: file.fileName,
    mimeType: file.mimeType || 'application/octet-stream',
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: user.id !== undefined ? String(user.id) : undefined,
    sourceType: kind,
  })
}

const storedFileOf = async (payload: Payload, pointer: unknown): Promise<StoredFile | null> => {
  const id = relationId(pointer)
  if (!id) return null
  return (await payload.findByID({ collection: 'stored-files', id, depth: 0, overrideAccess: true }).catch(() => null)) as StoredFile | null
}

// 读板子的 pcbdata（对象存储里的 JSON）。对象被回收时给读得懂的提示
const loadPcbdataOfRecord = async (payload: Payload, record: RawBoard): Promise<SolderPcbData> => {
  const stored = await storedFileOf(payload, record.pcbdataFile)
  if (!stored) throw new PublicError('这块板子的 pcbdata 文件已经不在存储里，请重新上传。', 404, { code: 'solder_pcbdata_missing' })
  const buffer = await getObjectBuffer(stored.bucket, stored.storageKey)
  return JSON.parse(buffer.toString('utf8')) as SolderPcbData
}

// ibom 网页来的板子：统计从 pcbdata 现算（口径与 buildPcbdata 一致：跳过的位号不计；fallbackBbox 无法从
// 现成的 pcbdata 反推，按 0 记）
const statsOfPcbdata = (pcbdata: SolderPcbData) => {
  const skipped = new Set(pcbdata.bom?.skipped ?? [])
  let top = 0
  let bottom = 0
  let withPads = 0
  for (const [index, footprint] of (pcbdata.footprints ?? []).entries()) {
    if (skipped.has(index)) continue
    if (footprint.layer === 'B') bottom += 1
    else top += 1
    if (((footprint.pads as unknown[] | undefined) ?? []).length > 0) withPads += 1
  }
  const groups = (pcbdata.bom?.both ?? []).filter((group) => group.some(([, id]) => !skipped.has(id))).length
  return { components: (pcbdata.footprints ?? []).length - skipped.size, top, bottom, groups, withPads, fallbackBbox: 0 }
}

// ── 重复上传的识别 ──
// 焊接板按「导入物」的口径对齐 AGENTS 的规矩：同一份文件哈希不产生脏的重复业务数据——同一账号
// 对同一组原始文件（按内容 sha256，与文件名、上传日期无关）再传一次时不再建新板，409 点名已有的板子。
// 只查这个账号名下的板子：别人的板子看不看得见是数据范围的事，不能凭一次上传去探别人的内容。
// 查法：文件库按内容哈希有记录（别的模块传过同一内容也算）→ 找引用过其中任一条的本账号板子 →
// 把候选板子的原始文件哈希集合与这次的逐一比，集合完全相同才算重复（多传一份板框的不算）。
const sha256Of = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex')

const findDuplicateBoard = async (payload: Payload, userId: string, files: UploadFileInput[]): Promise<{ id: string; title: string } | null> => {
  const hashes = [...new Set(files.map((file) => sha256Of(file.buffer)))]
  if (hashes.length === 0) return null
  const stored = await payload.find({
    collection: 'stored-files',
    where: { sha256: { in: hashes } },
    limit: 1000,
    overrideAccess: true,
  })
  const storedIds = stored.docs.map((doc) => String(doc.id))
  if (storedIds.length === 0) return null
  const candidates = await payload.find({
    collection: 'solder-boards',
    where: { and: [{ createdBy: { equals: userId } }, { inputFiles: { in: storedIds } }] },
    // 截断到 20：同一账号名下命中同内容哈希的板子超过 20 块时，排在后面的候选不再比对、
    // 会照常建新板——现实规模碰不到，真超了也只是多一块新板，不动任何已有记录
    limit: 20,
    depth: 0,
    overrideAccess: true,
  })
  for (const candidate of candidates.docs as unknown as Array<{ id: unknown; title: string; inputFiles?: unknown }>) {
    // 文件库按内容去重：同一份内容在板子里被引用两次时 inputFiles 会有重复的指针，先去重再比个数
    const candidateFileIds = [...new Set((Array.isArray(candidate.inputFiles) ? candidate.inputFiles : [])
      .map((item) => (typeof item === 'object' && item !== null ? String((item as { id?: unknown }).id ?? '') : String(item)))
      .filter((id) => id !== ''))]
    if (candidateFileIds.length !== hashes.length) continue
    const candidateHashes = new Set<string>()
    for (const fileId of candidateFileIds) {
      const record = (await payload.findByID({ collection: 'stored-files', id: fileId, depth: 0, overrideAccess: true }).catch(() => null)) as StoredFile | null
      if (!record?.sha256) break
      candidateHashes.add(record.sha256)
    }
    if (candidateHashes.size === hashes.length && hashes.every((hash) => candidateHashes.has(hash))) {
      return { id: String(candidate.id), title: candidate.title }
    }
  }
  return null
}

// 建板：解析 → 查重 → 存原始文件 → 建 pcbdata → 存 pcbdata → 建记录。权限与校验都在服务里判（路由保持薄）
export const createBoard = async (payload: Payload, input: CreateBoardInput): Promise<{ id: string }> => {
  const user = requireUploadUser(input.user)
  const warnings: string[] = []
  let source: 'pick-place+bom' | 'pick-place' | 'ibom'
  let pcbdata: SolderPcbData
  let stats: BuiltBoardData['stats']
  let fallbackTitle = ''

  if (input.ibomFile) {
    // 别人导出的 ibom 网页：只经 extractIbomPage 取数据，页面永远是我们自己的模板（见 viewerTemplate.ts 的安全边界）
    const extracted = extractIbomPageData(input.ibomFile)
    pcbdata = extracted.pcbdata
    stats = statsOfPcbdata(pcbdata)
    source = 'ibom'
    fallbackTitle = String(pcbdata.metadata?.title || '').trim()
  } else {
    if (input.placementFiles.length === 0) {
      throw new PublicError('请上传贴装坐标文件（顶面，可选底面），或直接上传 InteractiveHtmlBom 导出的网页。', 422)
    }
    const placements = await parsePlacementFiles(input.placementFiles.map((file) => ({ buffer: file.buffer, fileName: file.fileName })))
    if (placements.placements.length === 0) throw new PublicError('贴装坐标里没有读到任何位号。', 422)
    if (placements.placements.length > SOLDER_MAX_REFS) {
      throw new PublicError(refsLimitMessage(), 413)
    }
    let bomRows
    let outline
    if (input.bomFile) {
      const bom = await parseBomFile({ buffer: input.bomFile.buffer, fileName: input.bomFile.fileName })
      // 只传了表头（或数据行都没有可用位号）的 BOM 解析出零行：按没有 BOM 处理，不逐个位号报
      // 「BOM 里没有」；文件本身仍在这块板子的原始文件里，可追溯
      if (bom.rows.length === 0) {
        warnings.push('BOM 表里没有读到数据行，按没有 BOM 处理；BOM 文件仍保留在这块板子的原始文件里。')
      } else {
        bomRows = bom.rows
        warnings.push(...bom.warnings)
      }
    }
    if (input.outlineFile) {
      const outlineResult = await parseOutlineFile({ buffer: input.outlineFile.buffer, fileName: input.outlineFile.fileName })
      outline = outlineResult.drawings
      warnings.push(...outlineResult.warnings)
    }
    const built = await buildBoardPcbdata({
      placements: placements.placements,
      bomRows,
      outline,
      title: input.title?.trim() || '',
    })
    pcbdata = built.pcbdata
    stats = built.stats
    // 来源按 BOM 是否真的供出了数据行记：零行的 BOM 没参与分组，不记「贴装坐标 + BOM 表」
    source = bomRows !== undefined ? 'pick-place+bom' : 'pick-place'
    fallbackTitle = input.placementFiles[0]?.fileName.replace(/\.[A-Za-z0-9]+$/, '') ?? ''
    warnings.push(...placements.warnings, ...built.warnings)
    // 封装名认不出尺寸码的元器件在板上按 2 × 2 mm 的占位框画出（buildPcbdata 的兜底）：把数量也列进提示
    if (built.stats.fallbackBbox > 0) {
      warnings.push(`${built.stats.fallbackBbox} 个元器件的封装名认不出尺寸码，板上按 2 × 2 mm 的占位框画出。`)
    }
  }

  // 重复上传的识别在碰存储之前：拒绝时不留下没人引用的文件库记录
  const duplicate = await findDuplicateBoard(
    payload,
    String(user.id),
    [...input.placementFiles, input.bomFile, input.outlineFile, input.ibomFile].filter((item): item is UploadFileInput => Boolean(item)),
  )
  if (duplicate) {
    throw new PublicError(
      `已经有一块内容相同的焊接板「${duplicate.title}」，同一份文件不再重复建板：请打开已有的板子继续，或先删除它再重新上传。`,
      409,
    )
  }

  // 校验通过之后才碰存储：解析失败时不留下没人引用的文件
  const storedInputs: StoredFile[] = []
  for (const file of [...input.placementFiles, input.bomFile, input.outlineFile, input.ibomFile].filter((item): item is UploadFileInput => Boolean(item))) {
    storedInputs.push(await storeFile(payload, user, file, 'bom'))
  }
  const pcbdataBuffer = Buffer.from(JSON.stringify(pcbdata), 'utf8')
  const pcbdataStored = await storeFile(payload, user, { buffer: pcbdataBuffer, fileName: `pcbdata-${Date.now()}.json`, mimeType: 'application/json' }, 'export')

  const title = input.title?.trim() || fallbackTitle || '未命名焊接板'
  const record = await payload.create({
    collection: 'solder-boards',
    data: {
      title,
      source,
      customer: input.customerId?.trim() || null,
      componentCount: stats.components,
      topCount: stats.top,
      bottomCount: stats.bottom,
      groupCount: stats.groups,
      bboxMinX: pcbdata.edges_bbox.minx,
      bboxMinY: pcbdata.edges_bbox.miny,
      bboxMaxX: pcbdata.edges_bbox.maxx,
      bboxMaxY: pcbdata.edges_bbox.maxy,
      pcbdataFile: pcbdataStored.id,
      inputFiles: storedInputs.map((file) => file.id),
      formatVersion: PCBDATA_FORMAT_VERSION,
      warnings,
      createdBy: String(user.id),
    },
    overrideAccess: true,
  })
  // 审计失败不挡建板（recordAudit 不带 req 时自己吞错；这里再兜一层）
  await recordAudit(payload, {
    actor: String(user.id),
    module: 'solder',
    action: 'solder_board_create',
    targetType: 'solder-boards',
    targetId: String(record.id),
    afterData: { title, source, components: stats.components },
  }).catch(() => undefined)
  return { id: String(record.id) }
}

// 客户名清单（列表与详情里显示客户名）
const customerNamesOf = async (payload: Payload, ids: string[]): Promise<Map<string, string>> => {
  const names = new Map<string, string>()
  for (const id of new Set(ids.filter(Boolean))) {
    const customer = (await payload.findByID({ collection: 'customers', id, depth: 0, overrideAccess: true }).catch(() => null)) as { name?: string } | null
    if (customer?.name) names.set(id, customer.name)
  }
  return names
}

const toListItem = (record: RawBoard, customerName: string): BoardListItem => ({
  id: String(record.id),
  title: record.title,
  source: record.source,
  createdAt: record.createdAt ? String(record.createdAt) : '',
  customerId: relationId(record.customer),
  customerName,
  components: Number(record.componentCount ?? 0),
  top: Number(record.topCount ?? 0),
  bottom: Number(record.bottomCount ?? 0),
  groups: Number(record.groupCount ?? 0),
  createdBy: relationId(record.createdBy),
})

// 列表：按集合的访问控制（数据范围）查，分页；不回 pcbdata。
// 开放接口多两个可选参数：q 按标题包含匹配，limit 每页条数（上限 100）——不给就是页面用的口径
export const listBoards = async (payload: Payload, input: { user: Actor; page?: number; limit?: number; q?: string }): Promise<{ docs: BoardListItem[]; page: number; totalPages: number; totalDocs: number }> => {
  const user = requireReadUser(input.user)
  const page = Math.max(1, Math.floor(Number(input.page) || 1))
  const limit = Math.min(100, Math.max(1, Math.floor(Number(input.limit) || SOLDER_PAGE_SIZE)))
  const title = typeof input.q === 'string' ? input.q.trim() : ''
  const result = await payload.find({
    collection: 'solder-boards',
    user,
    overrideAccess: false,
    sort: '-createdAt',
    where: title ? { title: { like: title } } : undefined,
    limit,
    page,
    depth: 1,
  })
  const records = result.docs as unknown as RawBoard[]
  const names = await customerNamesOf(payload, records.map((record) => relationId(record.customer)))
  return {
    docs: records.map((record) => toListItem(record, names.get(relationId(record.customer)) ?? '')),
    page: result.page ?? page,
    totalPages: result.totalPages ?? 1,
    totalDocs: result.totalDocs ?? 0,
  }
}

// 详情：元数据 + 左表的 BOM 行 + 当前账号的进度；不含 pcbdata 本体（列表与详情接口都不回它）
export const getBoardDetail = async (payload: Payload, input: { user: Actor; boardId: string }): Promise<SolderBoardDetail> => {
  const { board: record, user } = await boardOf(payload, input.user, input.boardId)
  const pcbdata = await loadPcbdataOfRecord(payload, record)
  const { getProgressRefs } = await import('./progress')
  const doneRefs = user.id !== undefined ? await getProgressRefs(payload, { user, boardId: String(record.id) }) : []
  const names = await customerNamesOf(payload, [relationId(record.customer)])
  // ibom 来源的板子，记录里的统计在建立时就按同一口径算好；这里直接读记录，读不到（旧数据）再从 pcbdata 现算
  const stats =
    record.source === 'ibom' && !record.componentCount
      ? statsOfPcbdata(pcbdata)
      : {
          components: Number(record.componentCount ?? 0),
          top: Number(record.topCount ?? 0),
          bottom: Number(record.bottomCount ?? 0),
          groups: Number(record.groupCount ?? 0),
          withPads: 0,
        }
  return {
    id: String(record.id),
    title: record.title,
    source: record.source,
    createdAt: record.createdAt ? String(record.createdAt) : '',
    customerId: relationId(record.customer),
    customerName: names.get(relationId(record.customer)) ?? '',
    stats,
    bbox: { minx: record.bboxMinX, miny: record.bboxMinY, maxx: record.bboxMaxX, maxy: record.bboxMaxY },
    rows: boardRowsFromPcbdata(pcbdata),
    refs: refsOfPcbdata(pcbdata),
    doneRefs,
    warnings: Array.isArray(record.warnings) ? record.warnings.map((item) => String(item)) : [],
  }
}

// 视图数据（/api/solder/boards/[id]/pcbdata 与查看器路由用）：pcbdata 本体
export const getBoardPcbdata = async (payload: Payload, input: { user: Actor; boardId: string }): Promise<SolderPcbData> => {
  const { board: record } = await boardOf(payload, input.user, input.boardId)
  return loadPcbdataOfRecord(payload, record)
}

// 删除：板子记录与它名下的进度一起删。原始文件与 pcbdata 的对象保留在存储里：
// stored-files 的记录按内容哈希去重，别的板子（或别的模块的记录）可能还引用同一个对象，
// 删对象要经数据维护台的孤儿回收，不在这里动
export const deleteBoard = async (payload: Payload, input: { user: Actor; boardId: string }): Promise<void> => {
  const user = requireUploadUser(input.user)
  const { board: record } = await boardOf(payload, input.user, input.boardId)
  // 归属判断：只能删自己建立的板子（客户范围内的板子是别人的工作成果；范围「全部」的例外）
  if (!seesEverything(user) && relationId(record.createdBy) !== String(user.id)) {
    throw new PublicError('只能删除自己建立的焊接板。', 403)
  }
  // 进度一行是一个账号对一块板子，现实规模碰不到一页上限；这里仍删到查不到为止，超过一页不漏删
  for (;;) {
    const progress = await payload.find({
      collection: 'solder-progress',
      where: { board: { equals: String(record.id) } },
      limit: 500,
      overrideAccess: true,
    })
    if (progress.docs.length === 0) break
    for (const doc of progress.docs) {
      await payload.delete({ collection: 'solder-progress', id: doc.id, overrideAccess: true })
    }
  }
  await payload.delete({ collection: 'solder-boards', id: String(record.id), overrideAccess: true })
  await recordAudit(payload, {
    actor: String(user.id),
    module: 'solder',
    action: 'solder_board_delete',
    targetType: 'solder-boards',
    targetId: String(record.id),
    beforeData: { title: record.title, source: record.source },
  }).catch(() => undefined)
}
