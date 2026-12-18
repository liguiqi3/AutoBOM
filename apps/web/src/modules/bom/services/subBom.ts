// 多级 BOM（清单第 164 节）：BOM 的行可以引用一份子 BOM，报价时按它的行把成本滚上来。
// 这里只管引用本身——保存时核对（子 BOM 存在、与这一行是同一个客户、不成环、层数有上限、冻结 / 已交付 / 已归档的 BOM 不改）、
// 从工作台设置与取消引用、给页面读引用清单与可选的子 BOM。按层级滚动成本在报价模块（quotation/services/source.ts 与 build.ts）
import { bomWriteLockReason, SUB_BOM_MAX_LEVELS } from '@autobom/core'
import { APIError } from 'payload'
import type { CollectionBeforeChangeHook, Payload, PayloadRequest, Where } from 'payload'

import { translatorOf } from '@/i18n/language'
import { can, canAccessCustomer, deniedMessage, type Actor } from '@/lib/access/policy'
import { lockInTransaction } from '@/lib/db/advisoryLock'
import { runInTransaction } from '@/lib/payload/transaction'
import { recordAudit } from '@/modules/platform'

import { BOM_LOCK_MESSAGES } from './lifecycle'

// 展开的层数上限（SUB_BOM_MAX_LEVELS）在核心包：保存引用时查「从这份子 BOM 往下」，报价时查整份展开，两处用同一个数。
// 原因文案里写着的层数（adm.bomRows.reason.subBomTooDeep）要跟着它改
// 引用关系是一张跨 BOM 的图：引用改变时的核对与写入用这一类咨询锁排成队（1094864717 是 BOM 的写入锁、1094864718 是变更申请的、
// 1094864719 是重新计价的）。锁取在请求的事务上（lib/db/advisoryLock.ts 的 lockInTransaction），提交或回滚时才放开：
// 后台表单、Payload REST 与工作台都经同一个变更钩子，所以都在这里排队（清单第 168 节）
export const SUB_BOM_GRAPH_LOCK_CLASS_ID = 1094864720
export const SUB_BOM_GRAPH_LOCK_KEY = 'graph'
const CHUNK = 500

const SIGN_IN_REQUIRED = '请先登录后再设置子 BOM。'
// 给下拉找行与子 BOM 时的「请先登录」用的是各接口通用的那一句（接口报错的表里早就有）
const SIGN_IN_REQUIRED_TO_SEARCH = '请先登录。'
const BOM_MISSING = 'BOM 不存在。'
const ROW_MISSING = 'BOM 行不存在。'
const SCOPE_DENIED = '当前账号无权操作该客户的 BOM。'

// 保存时核对不过的原因：词典里各有六种语言，经应用自己的路由调用时拿到的是中文，路由那一层再按请求的语言查表
const SUB_BOM_MESSAGES = {
  missing: 'adm.bomRows.reason.subBomMissing',
  self: 'adm.bomRows.reason.subBomSelf',
  customer: 'adm.bomRows.reason.subBomCustomer',
  cycle: 'adm.bomRows.reason.subBomCycle',
  tooDeep: 'adm.bomRows.reason.subBomTooDeep',
} as const

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const withReq = (req?: PayloadRequest) => (req ? { req } : {})

// 这几份 BOM 的行引用了哪些子 BOM（去重）
const subBomsOf = async (payload: Payload, bomFileIds: string[], req?: PayloadRequest): Promise<Set<string>> => {
  const found = new Set<string>()
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { in: bomFileIds } }, { subBom: { exists: true } }] },
      limit: CHUNK,
      page,
      depth: 0,
      overrideAccess: true,
      ...withReq(req),
    })
    for (const row of result.docs) {
      const id = relationId(row.subBom)
      if (id) found.add(id)
    }
    if (!result.hasNextPage) break
  }
  return found
}

// 设置引用之前核对，不合适就抛出写给操作人看的原因（422）。原因按后台界面的语言取词
export const assertSubBomReference = async (
  payload: Payload,
  input: { bomFileId: string; customerId: string; subBomId: string; req?: PayloadRequest },
): Promise<void> => {
  const say = translatorOf(input.req)
  const { bomFileId, subBomId } = input
  if (subBomId === bomFileId) throw new APIError(say(SUB_BOM_MESSAGES.self), 422)
  const subBom = (await payload
    .findByID({ collection: 'bom-files', id: subBomId, depth: 0, overrideAccess: true, disableErrors: true, ...withReq(input.req) })
    .catch(() => null)) as { id?: unknown; customer?: unknown } | null
  if (!subBom) throw new APIError(say(SUB_BOM_MESSAGES.missing), 422)
  if (input.customerId && relationId(subBom.customer) !== input.customerId) throw new APIError(say(SUB_BOM_MESSAGES.customer), 422)

  // 循环：从这份子 BOM 一层层往下走，走回这一行所在的 BOM 就是成环。同一份 BOM 被引用几次只走一次
  const walked = new Set<string>([subBomId])
  let frontier = [subBomId]
  // 这份子 BOM 在第 2 层，它引用的在第 3 层，依此类推
  for (let level = 3; frontier.length > 0; level += 1) {
    const next = [...(await subBomsOf(payload, frontier, input.req))].filter((id) => !walked.has(id))
    if (next.includes(bomFileId)) throw new APIError(say(SUB_BOM_MESSAGES.cycle), 422)
    if (next.length === 0) break
    if (level > SUB_BOM_MAX_LEVELS) throw new APIError(say(SUB_BOM_MESSAGES.tooDeep), 422)
    for (const id of next) walked.add(id)
    frontier = next
  }
}

// BOM 行保存时：引用变了才管。引用改的是这份 BOM 的内容——冻结、已交付、已归档的 BOM 不改，设与取消都一样，与其它写操作同一个口径；
// 设置成引用时先排队、再核对引用本身（子 BOM 存在、同一个客户、不成环、层数有上限）。表单把没改过的字段也一起提交是常态。
// 后台表单、Payload REST 与工作台都经这一个钩子：引用这一列只在取锁并核对之后才写得进去
export const guardRowSubBom: CollectionBeforeChangeHook = async ({ data, operation, originalDoc, req }) => {
  if (!data || !('subBom' in data) || data.subBom === undefined) return data
  const next = relationId(data.subBom)
  const previous = operation === 'update' ? relationId(originalDoc?.subBom) : ''
  if (next === previous) {
    // 引用没变：这一列不写。原样提交的旧值不去覆盖同时到的另一个保存刚改过的引用——那样写进去的引用没有经过核对
    delete data.subBom
    return data
  }
  const bomFileId = relationId(data.bomFile) || relationId(originalDoc?.bomFile)
  if (!bomFileId) return data
  const say = translatorOf(req)
  const bomFile = (await req.payload
    .findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true, req })
    .catch(() => null)) as { customer?: unknown; lifecycleStatus?: string | null; frozen?: boolean | null } | null
  if (!bomFile) throw new APIError(say(SUB_BOM_MESSAGES.missing), 422)
  const lockReason = bomWriteLockReason({ lifecycleStatus: bomFile.lifecycleStatus, frozen: bomFile.frozen })
  if (lockReason) throw new APIError(BOM_LOCK_MESSAGES[lockReason], 422)
  // 取消引用：不用再核对引用本身，也就不用排队
  if (!next) return data
  // 设置引用：核对与写入排成队。后到的保存等先来的提交或回滚之后才核对，读得到它写下的引用，互相引用的环在这一头就被拦下。
  // 请求没有事务时取不到锁（不该有）：照常核对，只是不排队
  if (!(await lockInTransaction(req.payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY))) {
    req.payload.logger.warn('设置子 BOM 引用时没有取到引用图上的锁：请求没有可用的事务，这一次的核对不排队')
  }
  // 行上的客户是必填的；万一没给（不该有），以它所在的 BOM 为准
  const customerId = relationId(data.customer) || relationId(originalDoc?.customer) || relationId(bomFile.customer)
  await assertSubBomReference(req.payload, { bomFileId, customerId, subBomId: next, req })
  return data
}

export type BomSubBomRef = {
  rowId: string
  rowNo: number
  customerPartNumber: string
  refdes: string
  qty: number | null
  subBom: { id: string; versionLabel: string; parseStatus: string } | null
}

export type BomSubBomOption = { id: string; versionLabel: string; projectName: string; parseStatus: string; rowCount: number }

export type BomSubBomUsage = { bomFileId: string; versionLabel: string; rowId: string; rowNo: number }

// 多工作表的工作簿里行号会重复（每个表的行号都从 1 开始），工作表名记在归一化数据里；来源是 JSON 时没有。
// 归一化数据是一段 JSON，只认「对象里的 sourceSheet 是文字」
const sheetOf = (row: { normalizedData?: unknown }): string => {
  const data = row.normalizedData
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ''
  const sheet = (data as { sourceSheet?: unknown }).sourceSheet
  return typeof sheet === 'string' ? sheet : ''
}

const toSubBomOption = (doc: { id: unknown; versionLabel: string; projectName?: string | null; parseStatus?: string | null; rowCount?: number | null }): BomSubBomOption => ({
  id: String(doc.id),
  versionLabel: doc.versionLabel,
  projectName: doc.projectName || '',
  parseStatus: doc.parseStatus || '',
  rowCount: doc.rowCount || 0,
})

// 这份 BOM 里引用了子 BOM 的行、可以引用的子 BOM、别的 BOM 里引用了这份 BOM 的行（详情页的「子 BOM」一栏）。
// 先按当前账号的访问控制读一次这份 BOM：范围外的与不存在的一样回 404；子 BOM 与引用它的 BOM 也按当前账号读。
// 可选的子 BOM 只在能设置引用时才读
export const loadBomSubBoms = async (payload: Payload, input: { bomFileId: string; user: Actor | null }) => {
  const bomFile = (await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: false, user: input.user as never })
    .catch(() => null)) as { id: string; customer?: unknown } | null
  if (!bomFile) throw new APIError(BOM_MISSING, 404)
  const customerId = relationId(bomFile.customer)
  const canMaintain = Boolean(input.user && can(input.user, 'data.maintain'))

  const [rowDocs, usageDocs, optionDocs] = await Promise.all([
    payload.find({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { equals: input.bomFileId } }, { subBom: { exists: true } }] },
      sort: 'rowNo',
      limit: CHUNK,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'bom-rows',
      where: { subBom: { equals: input.bomFileId } },
      sort: 'rowNo',
      limit: CHUNK,
      depth: 0,
      overrideAccess: true,
    }),
    canMaintain
      ? payload.find({
          collection: 'bom-files',
          // 最近上传的 200 份，是不输入关键字时下拉里的选项；更早的在搜索框里按名字找（searchBomSubBomOptions）
          where: { and: [{ customer: { equals: customerId } }, { id: { not_equals: input.bomFileId } }] },
          sort: '-createdAt',
          limit: 200,
          depth: 0,
          overrideAccess: false,
          user: input.user as never,
        })
      : Promise.resolve(null),
  ])
  const subBomIds = [...new Set(rowDocs.docs.map((row) => relationId(row.subBom)).filter(Boolean))]
  const parentIds = [...new Set(usageDocs.docs.map((row) => relationId(row.bomFile)).filter(Boolean))]
  // 子 BOM 与引用它的 BOM 按当前账号读：读不到的不列（与这一栏里点过去打不开一致）
  const readableOf = async (ids: string[]) =>
    ids.length === 0
      ? []
      : ((await payload
          .find({ collection: 'bom-files', where: { id: { in: ids } }, limit: CHUNK, depth: 0, overrideAccess: false, user: input.user as never })
          .catch(() => ({ docs: [] }))) as { docs: Array<{ id: string; versionLabel: string; parseStatus?: string }> }).docs
  const [subBomDocs, parentDocs] = await Promise.all([readableOf(subBomIds), readableOf(parentIds)])
  const subBoms = new Map(subBomDocs.map((doc) => [String(doc.id), doc]))
  const parents = new Map(parentDocs.map((doc) => [String(doc.id), doc.versionLabel]))

  return {
    bomFileId: input.bomFileId,
    canMaintain,
    maxLevels: SUB_BOM_MAX_LEVELS,
    rows: rowDocs.docs.flatMap((row) => {
      const id = relationId(row.subBom)
      const doc = id ? subBoms.get(id) : undefined
      return [
        {
          rowId: String(row.id),
          rowNo: row.rowNo,
          customerPartNumber: row.customerPartNumber || '',
          refdes: row.refdes || '',
          qty: typeof row.qty === 'number' ? row.qty : null,
          subBom: doc ? { id, versionLabel: doc.versionLabel, parseStatus: doc.parseStatus || '' } : null,
        },
      ]
    }) satisfies BomSubBomRef[],
    usages: usageDocs.docs.flatMap((row) => {
      const parentFileId = relationId(row.bomFile)
      const versionLabel = parents.get(parentFileId)
      return parentFileId && versionLabel ? [{ bomFileId: parentFileId, versionLabel, rowId: String(row.id), rowNo: row.rowNo }] : []
    }) satisfies BomSubBomUsage[],
    options: (optionDocs?.docs ?? []).map(toSubBomOption) satisfies BomSubBomOption[],
  }
}

export type BomSubBomView = Awaited<ReturnType<typeof loadBomSubBoms>>

// 「子 BOM」一栏的两个下拉按关键字找（清单第 172 节）。各最多回 SUB_BOM_SEARCH_LIMIT 条，匹配的总数（matched）一起回，
// 页面照它写「找到多少条、只列出多少条」。关键字最长 SUB_BOM_KEYWORD_MAX 个字符，超出的截掉，不报错
export const SUB_BOM_SEARCH_LIMIT = 50
export const SUB_BOM_KEYWORD_MAX = 120
// 行的描述在下拉里最多显示这么多个字符
const OPTION_TEXT_MAX = 60

// 给数据库的「包含」条件用：按字面找。不转义的话关键字里的 % 与 _ 会被当成通配符（「1%」会命中所有带 1 的行），
// 反斜杠会吞掉后面的一个字符（「C:\dir」找得到「C:dir」，反而找不到它自己）。转义符是数据库默认的反斜杠
export const likeLiteral = (keyword: string) => keyword.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

// 纯数字的关键字同时按行号精确命中：换成行号。只认 1 到 15 位数字（安全整数以内，不会溢出数据库的整数列）
export const rowNoOfKeyword = (keyword: string): number | null => (/^\d{1,15}$/.test(keyword) ? Number(keyword) : null)

// 行的查找条件：与详情页「原始行」的筛选同一组字段（位号、客户料号、制造商料号、描述，包含即中、不区分大小写、按字面），
// 只在这份 BOM 的行里找；关键字为空时就是这份 BOM 的全部行
export const subBomRowWhere = (bomFileId: string, keyword: string): Where => {
  const clauses: Where[] = [{ bomFile: { equals: bomFileId } }]
  if (keyword) {
    const literal = likeLiteral(keyword)
    const rowNo = rowNoOfKeyword(keyword)
    clauses.push({
      or: [
        { refdes: { contains: literal } },
        { customerPartNumber: { contains: literal } },
        { manufacturerPN: { contains: literal } },
        { description: { contains: literal } },
        ...(rowNo !== null ? [{ rowNo: { equals: rowNo } }] : []),
      ],
    })
  }
  return { and: clauses }
}

// 子 BOM 的查找条件：同一个客户的 BOM、不含这一份自己，按版本标识与项目名找；关键字为空时是这个客户的全部 BOM
export const subBomTargetWhere = (customerId: string, bomFileId: string, keyword: string): Where => ({
  and: [
    { customer: { equals: customerId } },
    { id: { not_equals: bomFileId } },
    ...(keyword ? [{ or: [{ versionLabel: { contains: likeLiteral(keyword) } }, { projectName: { contains: likeLiteral(keyword) } }] }] : []),
  ],
})

export type BomSubBomRowOption = {
  id: string
  rowNo: number
  sheet: string
  customerPartNumber: string
  refdes: string
  description: string
  // 这一行已经引用的子 BOM：下拉里标出来，免得不知情地换掉。读不到那一份时与没有引用一样是 null（与一栏里的表格同一个口径）
  subBom: { id: string; versionLabel: string } | null
}

export type BomSubBomSearch =
  | { kind: 'rows'; keyword: string; limit: number; matched: number; rows: BomSubBomRowOption[] }
  | { kind: 'targets'; keyword: string; limit: number; matched: number; options: BomSubBomOption[] }

// 「子 BOM」一栏的两个下拉按关键字找（清单第 172 节）。权限点与设置引用相同（数据：维护）——找行与找子 BOM 都是为了设置引用；
// 这份 BOM 按当前账号读，范围外的与不存在的一样回 404。行在这份 BOM 的全部行里找（不限于当前页），纯数字的关键字把行号正好是它的那几行排在最前；
// 子 BOM 只在同一个客户的 BOM 里找，按最近上传排序，只列当前账号读得到的。关键字为空时按默认顺序列前几条
export const searchBomSubBomOptions = async (
  payload: Payload,
  input: { bomFileId: string; kind: 'rows' | 'targets'; keyword: string; user: Actor | null },
): Promise<BomSubBomSearch> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED_TO_SEARCH, 401)
  if (!can(input.user, 'data.maintain')) throw new APIError(deniedMessage('data.maintain'), 403)
  const bomFile = (await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: false, user: input.user as never })
    .catch(() => null)) as { id: string; customer?: unknown } | null
  if (!bomFile) throw new APIError(BOM_MISSING, 404)
  const customerId = relationId(bomFile.customer)
  if (!canAccessCustomer(input.user, customerId)) throw new APIError(SCOPE_DENIED, 403)
  const keyword = input.keyword.trim().slice(0, SUB_BOM_KEYWORD_MAX)

  if (input.kind === 'targets') {
    const found = await payload.find({
      collection: 'bom-files',
      where: subBomTargetWhere(customerId, input.bomFileId, keyword),
      sort: '-createdAt',
      limit: SUB_BOM_SEARCH_LIMIT,
      depth: 0,
      overrideAccess: false,
      user: input.user as never,
    })
    return { kind: 'targets', keyword, limit: SUB_BOM_SEARCH_LIMIT, matched: found.totalDocs, options: found.docs.map(toSubBomOption) }
  }

  // 纯数字的关键字：行号正好是它的那几行排在最前（多工作表时同一个行号可能有好几行）
  const rowNo = rowNoOfKeyword(keyword)
  const exact =
    rowNo === null
      ? []
      : (
          await payload.find({
            collection: 'bom-rows',
            where: { and: [{ bomFile: { equals: input.bomFileId } }, { rowNo: { equals: rowNo } }] },
            sort: 'rowNo',
            limit: 10,
            depth: 0,
            overrideAccess: true,
          })
        ).docs
  const found = await payload.find({
    collection: 'bom-rows',
    where: subBomRowWhere(input.bomFileId, keyword),
    sort: 'rowNo',
    limit: SUB_BOM_SEARCH_LIMIT + exact.length,
    depth: 0,
    overrideAccess: true,
  })
  const seen = new Set(exact.map((row) => String(row.id)))
  const ordered = [...exact, ...found.docs.filter((row) => !seen.has(String(row.id)))].slice(0, SUB_BOM_SEARCH_LIMIT)
  const subBomIds = [...new Set(ordered.map((row) => relationId(row.subBom)).filter(Boolean))]
  // 这一行引用的子 BOM 按当前账号读：读不到的不列名字（与 loadBomSubBoms 同一个口径）
  const subBomDocs =
    subBomIds.length === 0
      ? { docs: [] }
      : await payload.find({ collection: 'bom-files', where: { id: { in: subBomIds } }, limit: CHUNK, depth: 0, overrideAccess: false, user: input.user as never })
  const labels = new Map(subBomDocs.docs.map((doc) => [String(doc.id), doc.versionLabel] as const))
  return {
    kind: 'rows',
    keyword,
    limit: SUB_BOM_SEARCH_LIMIT,
    matched: found.totalDocs,
    rows: ordered.map((row) => {
      const id = relationId(row.subBom)
      const versionLabel = id ? labels.get(id) : undefined
      return {
        id: String(row.id),
        rowNo: row.rowNo,
        sheet: sheetOf(row),
        customerPartNumber: row.customerPartNumber || '',
        refdes: row.refdes || '',
        description: (row.description || '').slice(0, OPTION_TEXT_MAX),
        subBom: id && versionLabel !== undefined ? { id, versionLabel } : null,
      }
    }),
  }
}

export type BomRowSubBomResult = { rowId: string; subBomId: string | null; previousSubBomId: string | null; changed: boolean }

// 从工作台给一行设置或取消子 BOM。权限点与在后台改 BOM 行是同一个（数据：维护）；
// 核对与写入排成队：锁取在事务上、提交时才放开，两个请求同时让两份 BOM 互相引用时，后到的在先提交之后才核对（与后台、REST 是同一把锁）
export const setRowSubBom = async (
  payload: Payload,
  input: { bomFileId: string; rowId: string; subBomId: string | null; user: Actor | null },
): Promise<BomRowSubBomResult> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const actorId = String(input.user.id ?? '')
  if (!can(input.user, 'data.maintain')) throw new APIError(deniedMessage('data.maintain'), 403)
  const next = input.subBomId || null

  const result = await runInTransaction(payload, async (req) => {
    // 这里的读取也在锁里：另一个保存先改过这一行的引用时，「改之前是哪一份」按它提交之后的值记
    if (!(await lockInTransaction(payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY))) {
      payload.logger.warn('从工作台设置子 BOM 时没有取到引用图上的锁：这一次的核对不排队')
    }
    const bomFile = (await payload
      .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: false, user: input.user as never, req })
      .catch(() => null)) as { id: string; customer?: unknown } | null
    if (!bomFile) throw new APIError(BOM_MISSING, 404)
    const customerId = relationId(bomFile.customer)
    if (!canAccessCustomer(input.user, customerId)) throw new APIError(SCOPE_DENIED, 403)
    const row = (await payload
      .findByID({ collection: 'bom-rows', id: input.rowId, depth: 0, overrideAccess: true, req })
      .catch(() => null)) as { id: string; bomFile?: unknown; subBom?: unknown } | null
    if (!row || relationId(row.bomFile) !== input.bomFileId) throw new APIError(ROW_MISSING, 404)
    const previous = relationId(row.subBom) || null
    if (previous === next) return { rowId: input.rowId, subBomId: next, previousSubBomId: previous, changed: false }
    // 核对在集合的变更钩子里（guardRowSubBom）：后台表单、REST 与这里走同一道关
    await payload.update({ collection: 'bom-rows', id: input.rowId, data: { subBom: next }, req, overrideAccess: true })
    return { rowId: input.rowId, subBomId: next, previousSubBomId: previous, changed: true }
  })

  if (result.changed) {
    await recordAudit(payload, {
      actor: actorId,
      module: 'bom',
      action: next ? 'bom_row_sub_bom_set' : 'bom_row_sub_bom_cleared',
      targetType: 'bom-rows',
      targetId: input.rowId,
      beforeData: { subBomId: result.previousSubBomId },
      afterData: { subBomId: next, bomFileId: input.bomFileId },
    })
  }
  return result
}

// 沿用子 BOM 的引用（清单第 170 节）：重新解析生成的是一份新的 BOM，原 BOM 行上的引用按行带到新 BOM 上。
// 哪两行算「同一行」由调用方配好（重新解析见 pairRowsForReparse；换版沿用见 versionCarry.ts，用的是对比引擎配好的对）。
// 带过去之前逐行重新核对，与手工设置是同一道关
// （子 BOM 存在、同一个客户、不成环、层数有上限，BOM 没有冻结 / 已交付 / 已归档）：核对不过的那一行不猜，记下原因，
// 不拦下整次导入；新 BOM 的行上已经设了别的引用时不覆盖。核对与写入排成队，与后台表单、Payload REST、工作台是同一把锁

export type SubBomCarryPair = { baseRowId: string; targetRowId: string }

// 没带过去的原因。页面按它取词，所以是稳定的代码
export const SUB_BOM_CARRY_REASONS = [
  // 原 BOM 的这一行在新 BOM 里没有（被导入配置的行过滤跳过，或这一次没有通过校验）
  'noRow',
  // 对不上是哪一行：同一个「工作表 + 行号」在原 BOM 或新 BOM 里有两行以上
  'ambiguous',
  // 新 BOM 的这一行上已经设了别的引用
  'alreadySet',
  // 新 BOM 已冻结、已交付或已归档
  'locked',
  // 下面四个与保存时核对不过的四种原因同名，其余算 other
  'missing',
  'customer',
  'cycle',
  'tooDeep',
  'other',
] as const
export type SubBomCarryReason = (typeof SUB_BOM_CARRY_REASONS)[number]

// carried 说的是新 BOM 的行；notCarried 说的是原 BOM 的行（要看是哪一处引用没带过去，去原 BOM 里找）
export type SubBomCarriedRow = { rowId: string; rowNo: number; sheet: string; subBomId: string }
export type SubBomNotCarriedRow = { rowId: string; rowNo: number; sheet: string; subBomId: string; reason: SubBomCarryReason }

export type SubBomCarryOverResult = { carried: SubBomCarriedRow[]; notCarried: SubBomNotCarriedRow[] }

export type SubBomCarryRow = {
  id: string
  rowNo: number
  bomFile?: unknown
  subBom?: unknown
  normalizedData?: { sourceSheet?: unknown } | null
}

// 配对只看这几项：读回来的行上的类型比较松（JSON 里的工作表名、数字读成字符串的行号都认）
export type SubBomCarrySource = { id: unknown; rowNo: unknown; normalizedData?: { sourceSheet?: unknown } | null }

const numberOrZero = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : Number(value) || 0)

// 重新解析时「同一行」怎么认：来源文件是同一份，行按「工作表 + 行号」对应（多工作表的工作簿里，每个表的行号都从 1 开始，
// 只看行号会认错）。两边都恰好一行才配对；同一个键在任一边有两行以上就不猜
export const pairRowsForReparse = (baseRows: SubBomCarrySource[], targetRows: SubBomCarrySource[]) => {
  const sourceKeyOf = (row: SubBomCarrySource) => `${sheetOf(row)}\u0000${numberOrZero(row.rowNo)}`
  const groupBy = (rows: SubBomCarrySource[]) => {
    const groups = new Map<string, SubBomCarrySource[]>()
    for (const row of rows) groups.set(sourceKeyOf(row), [...(groups.get(sourceKeyOf(row)) ?? []), row])
    return groups
  }
  const baseByKey = groupBy(baseRows)
  const targetByKey = groupBy(targetRows)
  const pairs: SubBomCarryPair[] = []
  const unmatched: Array<{ baseRowId: string; reason: 'noRow' | 'ambiguous' }> = []
  for (const [key, rows] of baseByKey) {
    const targets = targetByKey.get(key) ?? []
    if (rows.length === 1 && targets.length === 1) pairs.push({ baseRowId: String(rows[0].id), targetRowId: String(targets[0].id) })
    else for (const row of rows) unmatched.push({ baseRowId: String(row.id), reason: targets.length === 0 ? 'noRow' : 'ambiguous' })
  }
  return { pairs, unmatched }
}

const collectCarryRows = async (payload: Payload, where: Where, req?: PayloadRequest): Promise<SubBomCarryRow[]> => {
  const rows: SubBomCarryRow[] = []
  for (let page = 1; ; page += 1) {
    // 按行号排：沿用结果与审计里的行是按行号列出来的
    const result = await payload.find({ collection: 'bom-rows', where, sort: 'rowNo', limit: CHUNK, page, depth: 0, overrideAccess: true, ...withReq(req) })
    rows.push(...(result.docs as unknown as SubBomCarryRow[]))
    if (!result.hasNextPage) break
  }
  return rows
}

const describeCarried = (row: SubBomCarryRow, subBomId: string): SubBomCarriedRow => ({
  rowId: String(row.id),
  rowNo: numberOrZero(row.rowNo),
  sheet: sheetOf(row),
  subBomId,
})

const describeNotCarried = (row: SubBomCarryRow, reason: SubBomCarryReason): SubBomNotCarriedRow => ({
  ...describeCarried(row, relationId(row.subBom)),
  reason,
})

// 保存时核对的四种原因 → 沿用时的原因代码；引用自己（self）在新 BOM 上不会出现，归到 other
const CARRY_REASON_OF_CHECK: Partial<Record<keyof typeof SUB_BOM_MESSAGES, 'missing' | 'customer' | 'cycle' | 'tooDeep'>> = {
  missing: 'missing',
  customer: 'customer',
  cycle: 'cycle',
  tooDeep: 'tooDeep',
}

// 按配好的对应关系把原 BOM 行上的引用写到新 BOM 的行上。整次沿用一个事务、取引用图上的锁：
// 一行核对不过只影响这一行；写入本身失败（不该出现）时整次回滚，不留下一半
export const carryOverSubBomReferences = async (
  payload: Payload,
  input: {
    baseBomId: string
    targetBomId: string
    pairs: SubBomCarryPair[]
    // 配不上对的来源行，连同原因一起记进结果与审计
    unmatched?: Array<{ baseRowId: string; reason: 'noRow' | 'ambiguous' }>
    actorId: string
    // 这一次沿用是从哪条路来的：reparse 是重新解析（原 BOM → 新生成的那一份），compare 是换版沿用（旧版 → 新版，清单第 192 节）
    source: 'reparse' | 'compare'
  },
): Promise<SubBomCarryOverResult> => {
  const unmatched = input.unmatched ?? []
  const lookUpIds = [...new Set([...input.pairs.map((pair) => pair.baseRowId), ...unmatched.map((item) => item.baseRowId)])]
  if (lookUpIds.length === 0) return { carried: [], notCarried: [] }

  const { carried, notCarried, written } = await runInTransaction(payload, async (req) => {
    if (!(await lockInTransaction(payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY))) {
      payload.logger.warn('沿用子 BOM 的引用时没有取到引用图上的锁：这一次的核对不排队')
    }
    // 原行只取带着引用的：没有引用的行没什么可带
    const baseRows = await collectCarryRows(payload, { and: [{ id: { in: lookUpIds } }, { subBom: { exists: true } }] }, req)
    const baseById = new Map(baseRows.map((row) => [String(row.id), row]))
    const skipped: SubBomNotCarriedRow[] = []
    for (const item of unmatched) {
      const row = baseById.get(item.baseRowId)
      if (row) skipped.push(describeNotCarried(row, item.reason))
    }
    const paired = input.pairs.filter((pair) => baseById.has(pair.baseRowId))
    if (paired.length === 0) return { carried: [], notCarried: skipped, written: 0 }

    const targetBom = (await payload
      .findByID({ collection: 'bom-files', id: input.targetBomId, depth: 0, overrideAccess: true, disableErrors: true, req })
      .catch(() => null)) as { id?: unknown; customer?: unknown; lifecycleStatus?: string | null; frozen?: boolean | null } | null
    if (!targetBom) {
      return {
        carried: [],
        notCarried: [...skipped, ...paired.map((pair) => describeNotCarried(baseById.get(pair.baseRowId)!, 'other'))].sort((a, b) => a.rowNo - b.rowNo),
        written: 0,
      }
    }
    const targetRows = await collectCarryRows(payload, { id: { in: [...new Set(paired.map((pair) => pair.targetRowId))] } }, req)
    const targetById = new Map(targetRows.map((row) => [String(row.id), row]))
    const customerId = relationId(targetBom.customer)
    const locked = Boolean(bomWriteLockReason({ lifecycleStatus: targetBom.lifecycleStatus, frozen: targetBom.frozen }))
    // 核对不过的原因是写给操作人看的话：按同一种语言算出来，拿它认出是哪一种原因
    const say = translatorOf(req)
    const reasonOfMessage = new Map<string, SubBomCarryReason>()
    for (const [key, messageKey] of Object.entries(SUB_BOM_MESSAGES)) reasonOfMessage.set(say(messageKey), CARRY_REASON_OF_CHECK[key as keyof typeof SUB_BOM_MESSAGES] ?? 'other')

    const done: SubBomCarriedRow[] = []
    const plans: Array<{ target: SubBomCarryRow; subBomId: string }> = []
    for (const pair of paired) {
      const base = baseById.get(pair.baseRowId)!
      const subBomId = relationId(base.subBom)
      const target = targetById.get(pair.targetRowId)
      if (!target || relationId(target.bomFile) !== input.targetBomId) {
        skipped.push(describeNotCarried(base, 'noRow'))
        continue
      }
      const current = relationId(target.subBom)
      if (current) {
        // 新行上已经有引用：同一份就算带过来了（同一个任务再跑一遍时不会再写一遍），别的引用不去覆盖
        if (current === subBomId) done.push(describeCarried(target, subBomId))
        else skipped.push(describeNotCarried(base, 'alreadySet'))
        continue
      }
      if (locked) {
        skipped.push(describeNotCarried(base, 'locked'))
        continue
      }
      try {
        await assertSubBomReference(payload, { bomFileId: input.targetBomId, customerId, subBomId, req })
        plans.push({ target, subBomId })
      } catch (error) {
        skipped.push(describeNotCarried(base, error instanceof APIError ? (reasonOfMessage.get(error.message) ?? 'other') : 'other'))
      }
    }
    for (const plan of plans) {
      // 核对在集合的变更钩子里（guardRowSubBom）：与后台表单、REST、工作台走同一道关
      await payload.update({ collection: 'bom-rows', id: plan.target.id, data: { subBom: plan.subBomId }, req, overrideAccess: true })
      done.push(describeCarried(plan.target, plan.subBomId))
    }
    // 没带过去的行按行号排：配不上对的先记进来，这里统一排一次，页面与审计里看到的是按行号列出来的
    return { carried: done, notCarried: skipped.sort((a, b) => a.rowNo - b.rowNo), written: plans.length }
  })

  // 审计只记真的写了引用的那一次：新行上已经带着同一份引用、或者一行都没带过去时，数据没有变，不记
  if (written > 0) {
    await recordAudit(payload, {
      actor: input.actorId || null,
      module: 'bom',
      action: 'bom_sub_bom_carry_over',
      targetType: 'bom-files',
      targetId: input.targetBomId,
      beforeData: { baseBomId: input.baseBomId },
      afterData: {
        source: input.source,
        carriedCount: carried.length,
        notCarriedCount: notCarried.length,
        carried,
        notCarried,
      },
    })
  }
  return { carried, notCarried }
}

// 重新解析：原 BOM 里带着引用的行，按「工作表 + 行号」找到新 BOM 里的同一行，把引用带过去。
// 原 BOM 上没有引用时什么都不做（也不写审计）
export const carryOverSubBomReferencesOnReparse = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; actorId: string },
): Promise<SubBomCarryOverResult> => {
  const baseRows = await collectCarryRows(payload, { and: [{ bomFile: { equals: input.baseBomId } }, { subBom: { exists: true } }] })
  if (baseRows.length === 0) return { carried: [], notCarried: [] }
  // 新 BOM 里只取这些行号上的行，工作表在配对时再比
  const targetRows = await collectCarryRows(
    payload,
    { and: [{ bomFile: { equals: input.targetBomId } }, { rowNo: { in: [...new Set(baseRows.map((row) => numberOrZero(row.rowNo)))] } }] },
  )
  const { pairs, unmatched } = pairRowsForReparse(baseRows, targetRows)
  return carryOverSubBomReferences(payload, { ...input, pairs, unmatched, source: 'reparse' })
}
