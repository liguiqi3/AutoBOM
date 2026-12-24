import { APIError } from 'payload'
import type { Payload, PayloadRequest, Where } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { Material, MaterialLibrary } from '@/payload-types'

import { scopedToLibraries } from './catalog'

// 物料库（清单第 205 节）：物料主数据按库归属、按库隔离。平台自带的系统库所有人可读；账号自建的私有库只有建立人
// （和数据范围是「全部」的角色）看得到。匹配引擎、导入与页面要「用哪个库」「这个人能用哪些库」都从这里取。
//
// 隔离的做法是同一座数据库里按 library 列过滤（逻辑隔离）：物料、参数、别名三张表都带 library_id，访问控制与
// 匹配的每一次查询都带着它。物理上分开的库（独立 schema、独立数据库）与外部数据源不在这一版：它们的接缝是
// services/catalog.ts 的查询范围，换那里的实现即可

// 系统库的 ID 是固定的：迁移按它写入这一行，匹配与导入不带库时都落到它上面，不用先查一次库
export const SYSTEM_MATERIAL_LIBRARY_ID = '00000000-0000-4000-8000-000000000001'
// 每个账号能建的私有库上限：私有库是账号自己的工作空间，不是无限量的存储
export const MAX_LIBRARIES_PER_USER = 20
export const LIBRARY_NAME_MAX_LENGTH = 60
export const LIBRARY_DESCRIPTION_MAX_LENGTH = 500

export const LIBRARY_NOT_FOUND = '所选物料库不存在，请重新选择。'
export const LIBRARY_NOT_ACCESSIBLE = '当前账号无权使用该物料库。'
export const LIBRARY_NAME_REQUIRED = '请填写物料库名称。'
export const LIBRARY_NAME_TOO_LONG = '物料库名称不能超过 60 个字符。'
export const LIBRARY_NAME_DUPLICATE = '已经有一个同名的物料库，请换一个名称。'
export const LIBRARY_LIMIT_REACHED = '每个账号最多建立 20 个物料库，请先删除不用的库。'
export const LIBRARY_SYSTEM_DELETE = '系统物料库不能删除。'
export const LIBRARY_IN_USE = '这个物料库里的物料已经被匹配候选、复核结论、价格或真值记录引用，不能删除；可以改名，或者另建一个库导入。'
export const LIBRARY_OWNER_IMMUTABLE = '物料库的建立人与类型不能修改。'
export const LIBRARY_MEMBER_OWNER = '建立人不需要加为成员。'
export const LIBRARY_MEMBER_LIMIT = '每个物料库最多共享给 50 个成员。'
export const LIBRARY_MEMBER_MISSING = '这个账号不是该物料库的成员。'
export const LIBRARY_MEMBER_ROLE_INVALID = '成员角色只能是 viewer、importer 或 manager。'
export const LIBRARY_SYSTEM_SHARE = '系统物料库对所有账号可用，不需要添加成员。'
export const LIBRARY_MEMBER_USER_MISSING = '找不到这个账号，请确认邮箱是否正确。'
export const LIBRARY_MEMBER_USER_INACTIVE = '这个账号已停用，不能加为成员。'

// 私有库按成员共享的三种角色（清单第 207 节）
export type LibraryMemberRole = 'viewer' | 'importer' | 'manager'
export const LIBRARY_MEMBER_ROLES: ReadonlyArray<{ value: LibraryMemberRole; labelZh: string; labelEn: string }> = [
  { value: 'viewer', labelZh: '只读', labelEn: 'Viewer' },
  { value: 'importer', labelZh: '可导入', labelEn: 'Importer' },
  { value: 'manager', labelZh: '可管理', labelEn: 'Manager' },
]
export const MAX_LIBRARY_MEMBERS = 50

const relationId = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

// 一个人能用到的库
export type LibraryScope = {
  // 数据范围是「全部」的角色：所有库都看得到、用得了
  seesAll: boolean
  // 自己建立的私有库（不含系统库）；seesAll 时也照常填上
  ownIds: string[]
  // 别人共享给自己的私有库：库的 ID → 角色（viewer / importer / manager）；seesAll 时也照常填上
  sharedRoles: Record<string, LibraryMemberRole>
  // 读得到、匹配时选得了的库：系统库加上自己的私有库加上共享给自己的私有库。seesAll 时为空（不受限制）
  readableIds: string[]
}

const noScope: LibraryScope = { seesAll: false, ownIds: [], sharedRoles: {}, readableIds: [] }

// 同一个请求里反复判定时共用一次查询（挂在请求上下文里，与角色的解析同一做法）
const SCOPE_CACHE_KEY = 'materialLibraryScope'
type Ctx = Record<string, unknown>

export const libraryScopeOf = async (payload: Payload, user: Actor, context?: Ctx): Promise<LibraryScope> => {
  const cached = context?.[SCOPE_CACHE_KEY]
  if (cached && typeof (cached as Promise<unknown>).then === 'function') return cached as Promise<LibraryScope>
  const pending = computeLibraryScope(payload, user)
  if (context) context[SCOPE_CACHE_KEY] = pending
  return pending
}

const computeLibraryScope = async (payload: Payload, user: Actor): Promise<LibraryScope> => {
  if (!user || user.id === undefined || user.id === null) return noScope
  const own = can(user, 'libraries.own')
  if (!can(user, 'materials.read') && !own) return noScope
  // 自己建的库照常查出来：数据范围是「全部」的账号读写本来不受限，但只有「物料库：自建维护」、没有「物料：维护」的账号
  // 往自己的库里手工建料要靠这一份（没有它就一个库都写不了）。查询出错时照常抛出：把它吞掉等于把一次故障变成「这个账号没有库」
  const { docs } = own
    ? await payload.find({
        collection: 'material-libraries',
        where: { owner: { equals: user.id } },
        depth: 0,
        pagination: false,
        overrideAccess: true,
      })
    : { docs: [] }
  const ownIds = docs.map((doc) => String(doc.id))
  // 共享给自己的库（成员表按账号查）：数据范围是「全部」的账号也查出来，页面要显示「共享给我的」标注与角色
  const memberships = await payload.find({
    collection: 'material-library-members',
    where: { user: { equals: user.id } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const sharedRoles: Record<string, LibraryMemberRole> = {}
  for (const row of memberships.docs) {
    const libraryId = relationId((row as { library?: unknown }).library)
    const role = String((row as { role?: unknown }).role ?? 'viewer')
    if (libraryId && (role === 'viewer' || role === 'importer' || role === 'manager')) sharedRoles[libraryId] = role
  }
  const sharedIds = Object.keys(sharedRoles)
  if (user.dataScope === 'all') return { seesAll: true, ownIds, sharedRoles, readableIds: [] }
  return { seesAll: false, ownIds, sharedRoles, readableIds: [SYSTEM_MATERIAL_LIBRARY_ID, ...ownIds, ...sharedIds] }
}

// 系统库：取出来；库里还没有这一行时建出来（按配置推送出来的库走这里兜底）。
// 多个进程同时兜底时落在后面的那个撞主键：取回已经建好的那一个继续用
export const ensureSystemLibrary = async (payload: Payload): Promise<MaterialLibrary> => {
  const find = () =>
    payload.findByID({ collection: 'material-libraries', id: SYSTEM_MATERIAL_LIBRARY_ID, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null) as Promise<MaterialLibrary | null>
  const existing = await find()
  if (existing) return existing
  try {
    return (await payload.create({
      collection: 'material-libraries',
      data: { id: SYSTEM_MATERIAL_LIBRARY_ID, name: '系统物料库', kind: 'system', revision: 1, materialCount: 0 },
      overrideAccess: true,
      context: { systemLibrary: true },
    })) as MaterialLibrary
  } catch (error) {
    const created = await find()
    if (created) return created
    throw error
  }
}

// 这个人能不能用这个库（匹配、导入目标）：数据范围是「全部」的都能用，其余只有系统库与自己的私有库
export const canUseLibrary = (scope: LibraryScope, libraryId: string): boolean =>
  scope.seesAll || libraryId === SYSTEM_MATERIAL_LIBRARY_ID || scope.readableIds.includes(libraryId)

// 「用得了的库」的查询条件，给服务里越过访问控制的查询并上去；数据范围是「全部」时不受限，回 undefined
export const usableLibraryClause = (scope: LibraryScope): Where | undefined =>
  scope.seesAll ? undefined : { library: { in: scope.readableIds } }

// 能不能改这个库（改名、改说明）：有「物料：维护」且数据范围是「全部」的角色，或建立人（要「物料库：自建维护」），
// 或被共享为 manager 的成员
export const canManageLibrary = (user: Actor, scope: LibraryScope, library: { id: unknown; kind?: unknown; owner?: unknown }): boolean => {
  if (!user) return false
  if (can(user, 'materials.write') && scope.seesAll) return true
  if (library.kind === 'system') return false
  if (can(user, 'libraries.own') && relationId(library.owner) === String(user.id ?? '')) return true
  return scope.sharedRoles[String(library.id)] === 'manager'
}

// 能不能删这个库：只有建立人（要「物料库：自建维护」）或有「物料：维护」且范围是「全部」的角色；manager 成员不能删
export const canDeleteLibrary = (user: Actor, scope: LibraryScope, library: { id: unknown; kind?: unknown; owner?: unknown }): boolean => {
  if (!user) return false
  if (can(user, 'materials.write') && scope.seesAll) return true
  if (library.kind === 'system') return false
  return can(user, 'libraries.own') && relationId(library.owner) === String(user.id ?? '')
}

// 能不能管理成员（添加、改角色、移除）：建立人、manager 成员、或有「物料：维护」且范围是「全部」的角色；系统库不共享
export const canManageLibraryMembers = (user: Actor, scope: LibraryScope, library: { id: unknown; kind?: unknown; owner?: unknown }): boolean => {
  if (!user || library.kind === 'system') return false
  return canManageLibrary(user, scope, library)
}

// 能不能往这个库里导入物料表：系统库要「导入任务：导入」；私有库是建立人（要「物料库：自建维护」）、
// 共享为 importer / manager 的成员、或有「物料：维护」且范围是「全部」的角色；其余要「导入任务：导入」且能读这个库
export const canImportIntoLibrary = async (
  payload: Payload,
  user: Actor,
  library: { id: unknown; kind?: unknown; owner?: unknown; library?: unknown },
): Promise<boolean> => {
  if (!user) return false
  const target = { id: library.id ?? library.library, kind: library.kind, owner: library.owner }
  const scope = await libraryScopeOf(payload, user)
  if (target.kind === 'system') return can(user, 'jobs.import')
  if (can(user, 'materials.write') && scope.seesAll) return true
  if (can(user, 'jobs.import')) return true
  if (can(user, 'libraries.own') && relationId(target.owner) === String(user.id ?? '')) return true
  const role = scope.sharedRoles[String(target.id)]
  return role === 'importer' || role === 'manager'
}

// 能不能回滚这个库到某个修订：系统库要有「物料：维护」且范围是「全部」；私有库与导入同一批人
export const canRestoreLibrary = async (payload: Payload, user: Actor, library: { id: unknown; kind?: unknown; owner?: unknown }): Promise<boolean> => {
  if (!user) return false
  const scope = await libraryScopeOf(payload, user)
  if (library.kind === 'system') return can(user, 'materials.write') && scope.seesAll
  if (can(user, 'materials.write') && scope.seesAll) return true
  if (can(user, 'libraries.own') && relationId(library.owner) === String(user.id ?? '')) return true
  const role = scope.sharedRoles[String(library.id)]
  return role === 'importer' || role === 'manager'
}

// 这个人用不用得了这只物料所在的库。调用方指名一只物料的入口（手工绑定、收藏、使用记录这类）先过这一道：
// 服务里取物料多半越过访问控制，不在业务里按库判，知道编号或 ID 就能把别人私有库里的料指名出来。
// 别人库里的料对他来说等于不存在，调用方按「不存在」回
export const canUseMaterial = async (payload: Payload, user: Actor, material: { library?: unknown }, context?: Ctx): Promise<boolean> =>
  canUseLibrary(await libraryScopeOf(payload, user, context), relationId(material.library) || SYSTEM_MATERIAL_LIBRARY_ID)

// 按访问控制取一只物料：只取得到这个人读得到的库里的（物料集合的读访问按库收窄，见 libraryAccess），
// 读不到回 null（Payload 对读不到的文档回 404，这里不当错误）。调用方指名一只物料的入口（使用记录、收藏）从这里取，
// 不在路由里越过权限去找
export const findReadableMaterial = (payload: Payload, id: string, user: Actor): Promise<Material | null> =>
  payload.findByID({ collection: 'materials', id, depth: 0, user: user as never, overrideAccess: false, disableErrors: true }).catch(() => null) as Promise<Material | null>

// 匹配与导入要用的库：按 ID 取出来并核对用得了；没给时是系统库
export const resolveMaterialLibrary = async (payload: Payload, input: { user: Actor; libraryId?: string | null }): Promise<MaterialLibrary> => {
  const libraryId = String(input.libraryId ?? '').trim()
  if (!libraryId) return ensureSystemLibrary(payload)
  const library = (await payload.findByID({
    collection: 'material-libraries',
    id: libraryId,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
  }).catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  const scope = await libraryScopeOf(payload, input.user)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
  return library
}

// 运行记录上的物料库快照：之后库被改名或继续导入，这次运行对着的是哪个库的第几版仍然查得到
export const librarySnapshot = (library: MaterialLibrary) => ({
  id: String(library.id),
  name: library.name || '',
  kind: library.kind || 'private',
  revision: typeof library.revision === 'number' ? library.revision : 1,
})

// 这个人看得到、用得了的库（页面上的选择清单）：系统库在前，私有库按最近改动在前
export const listUsableLibraries = async (payload: Payload, user: Actor): Promise<MaterialLibrary[]> => {
  const scope = await libraryScopeOf(payload, user)
  if (scope.seesAll) {
    const { docs } = await payload.find({ collection: 'material-libraries', depth: 0, pagination: false, overrideAccess: true, sort: '-updatedAt' })
    const sorted = docs.map((doc) => doc as MaterialLibrary)
    return [...sorted.filter((library) => library.kind === 'system'), ...sorted.filter((library) => library.kind !== 'system')]
  }
  if (scope.readableIds.length === 0) return []
  const { docs } = await payload.find({
    collection: 'material-libraries',
    where: { id: { in: scope.readableIds } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    sort: '-updatedAt',
  })
  const byId = new Map(docs.map((doc) => [String(doc.id), doc as MaterialLibrary]))
  const own = scope.ownIds.flatMap((id) => (byId.get(id) ? [byId.get(id) as MaterialLibrary] : []))
  // 别人共享给自己的库（不含自己的）：按最近改动在前
  const shared = Object.keys(scope.sharedRoles)
    .filter((id) => !scope.ownIds.includes(id) && id !== SYSTEM_MATERIAL_LIBRARY_ID)
    .flatMap((id) => (byId.get(id) ? [byId.get(id) as MaterialLibrary] : []))
  return [byId.get(SYSTEM_MATERIAL_LIBRARY_ID), ...own, ...shared].filter((library): library is MaterialLibrary => Boolean(library))
}

// 上传 BOM 时默认用哪个库：有自己的私有库时用最近改动的那个（他导入自己的物料数据就是为了拿它匹配），
// 没有时是系统库。上传页的选单一律显示当前选的是哪个库，这里只是初始值
export const defaultLibraryIdFor = (libraries: Array<{ id: string | number; kind?: string | null }>): string =>
  String(libraries.find((library) => library.kind !== 'system')?.id ?? SYSTEM_MATERIAL_LIBRARY_ID)

const cleanText = (value: unknown, max: number) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

const assertName = async (payload: Payload, owner: unknown, name: string, excludeId?: string): Promise<void> => {
  if (!name) throw new APIError(LIBRARY_NAME_REQUIRED, 422)
  if (name.length > LIBRARY_NAME_MAX_LENGTH) throw new APIError(LIBRARY_NAME_TOO_LONG, 422)
  const existing = await payload.find({
    collection: 'material-libraries',
    where: { and: [{ owner: { equals: owner } }, { name: { equals: name } }] },
    depth: 0,
    limit: 1,
    overrideAccess: true,
  })
  const hit = existing.docs[0]
  if (hit && String(hit.id) !== excludeId) throw new APIError(LIBRARY_NAME_DUPLICATE, 422)
}

// 新建自己的私有库
export const createLibrary = async (
  payload: Payload,
  input: { user: Actor; name: unknown; description?: unknown; req?: PayloadRequest },
): Promise<MaterialLibrary> => {
  const user = input.user
  if (!user) throw new APIError('请先登录。', 401)
  if (!can(user, 'libraries.own')) throw new APIError(deniedMessage('libraries.own'), 403)
  const name = cleanText(input.name, LIBRARY_NAME_MAX_LENGTH + 1)
  await assertName(payload, user.id, name)
  const mine = await payload.count({ collection: 'material-libraries', where: { owner: { equals: user.id } }, overrideAccess: true })
  if (mine.totalDocs >= MAX_LIBRARIES_PER_USER) throw new APIError(LIBRARY_LIMIT_REACHED, 422)
  return (await payload.create({
    collection: 'material-libraries',
    data: { name, description: cleanText(input.description, LIBRARY_DESCRIPTION_MAX_LENGTH), owner: String(user.id), kind: 'private', revision: 1, materialCount: 0 },
    req: input.req,
    overrideAccess: true,
    // 归属与类型由这里定（服务已经核对过是谁在建）：不让钩子按请求上的人再写一遍
    context: { libraryService: true },
  })) as MaterialLibrary
}

// 取要改、要删的库并核对归属：不存在一律按不存在回（不告诉别人这个库在不在）。
// mode=manage（改名、改说明）：建立人、共享为 manager 的成员、或范围是「全部」的「物料：维护」；
// mode=delete：只有建立人或范围是「全部」的「物料：维护」（manager 成员不能删库）
const loadLibraryForChange = async (payload: Payload, user: Actor, id: string, mode: 'manage' | 'delete' = 'manage'): Promise<MaterialLibrary> => {
  if (!user) throw new APIError('请先登录。', 401)
  const library = (await payload.findByID({ collection: 'material-libraries', id, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  const scope = await libraryScopeOf(payload, user)
  if (mode === 'delete' ? canDeleteLibrary(user, scope, library) : canManageLibrary(user, scope, library)) return library
  throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
}

// 改名与说明：建立人自己，或数据范围是「全部」的「物料：维护」（与集合的 update 同一个口径）。
// 没带的字段不动
export const renameLibrary = async (
  payload: Payload,
  input: { user: Actor; id: string; name?: unknown; description?: unknown; req?: PayloadRequest },
): Promise<MaterialLibrary> => {
  const library = await loadLibraryForChange(payload, input.user, input.id)
  const data: { name?: string; description?: string } = {}
  if (input.name !== undefined) {
    data.name = cleanText(input.name, LIBRARY_NAME_MAX_LENGTH + 1)
    await assertName(payload, relationId(library.owner), data.name, String(library.id))
  }
  if (input.description !== undefined) data.description = cleanText(input.description, LIBRARY_DESCRIPTION_MAX_LENGTH)
  return (await payload.update({ collection: 'material-libraries', id: library.id, data, req: input.req, overrideAccess: true, context: { libraryService: true } })) as MaterialLibrary
}

// 删除私有库：库里的物料、参数、别名与收藏一起删。先核对引用——物料被匹配候选、复核结论、物料使用、价格条目、
// 报价单明细、真值记录或变更申请引用时拒绝：这些是要保留的历史，删了料就对不回去。
// 核对与删除之间不设锁：引用只会由匹配与复核写入，而匹配只对着还存在的库跑，这里删掉之后不会再有新的引用
export const deleteLibrary = async (payload: Payload, input: { user: Actor; id: string; req?: PayloadRequest }): Promise<{ id: string; name: string; materials: number }> => {
  const library = await loadLibraryForChange(payload, input.user, input.id, 'delete')
  if (library.kind === 'system') throw new APIError(LIBRARY_SYSTEM_DELETE, 422)

  const usage = await libraryUsageCounts(library.id)
  if (Object.values(usage).some((count) => count > 0)) throw new APIError(LIBRARY_IN_USE, 422)

  const client = await getDbPool().connect()
  let materials = 0
  try {
    await client.query('begin')
    await client.query('delete from material_favorites where material_id in (select id from materials where library_id = $1)', [library.id])
    await client.query('delete from material_parameters where library_id = $1', [library.id])
    await client.query('delete from material_aliases where library_id = $1', [library.id])
    const removed = await client.query('delete from materials where library_id = $1 returning id', [library.id])
    materials = removed.rowCount ?? 0
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }

  // 库本身经集合删除（钩子里不再核对物料：上一步已经清空），审计由集合的删除钩子记
  await payload.delete({ collection: 'material-libraries', id: library.id, req: input.req, overrideAccess: true, context: { libraryDelete: true } })
  return { id: String(library.id), name: library.name || '', materials }
}

// 库里的物料被哪些记录引用（表名与列名是 materials 上「被引用」的那几个外键）。删库是很少做的动作，一条 SQL 把七处的数取回来
export const libraryUsageCounts = async (libraryId: string): Promise<Record<string, number>> => {
  const { rows } = await getDbPool().query<Record<string, string>>(
    `select
       (select count(*) from matching_candidates c join materials m on m.id = c.material_id where m.library_id = $1)::text as candidates,
       (select count(*) from bom_row_reviews r join materials m on m.id = r.selected_material_id where m.library_id = $1)::text as reviews,
       (select count(*) from material_usages u join materials m on m.id = u.material_id where m.library_id = $1)::text as usages,
       (select count(*) from price_items p join materials m on m.id = p.material_id where m.library_id = $1)::text as prices,
       (select count(*) from quotations_items q join materials m on m.id = q.material_id where m.library_id = $1)::text as quotations,
       (select count(*) from truth_records t join materials m on m.id = t.expected_material_id where m.library_id = $1)::text as truths,
       (select count(*) from material_change_requests c join materials m on m.id in (c.target_material_id, c.duplicate_material_id) where m.library_id = $1)::text as changes`,
    [libraryId],
  )
  const row = rows[0] ?? {}
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number.parseInt(value, 10) || 0]))
}

// 导入成功之后更新库：修订号加一，记下物料数、文件哈希与这次的任务
// 返回值是这次导入之后的新修订号（库不在时回 0）；导入任务用它记改版记录（services/libraryRevisions.ts）
export const markLibraryImported = async (payload: Payload, input: { libraryId: string; importJobId: string; contentHash: string }): Promise<number> => {
  const library = (await payload.findByID({ collection: 'material-libraries', id: input.libraryId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as MaterialLibrary | null
  if (!library) return 0
  const revision = (typeof library.revision === 'number' ? library.revision : 1) + 1
  const count = await payload.count({ collection: 'materials', where: { library: { equals: input.libraryId } }, overrideAccess: true })
  await payload.update({
    collection: 'material-libraries',
    id: input.libraryId,
    data: {
      revision,
      materialCount: count.totalDocs,
      contentHash: input.contentHash,
      lastImportJob: input.importJobId,
    },
    overrideAccess: true,
    context: { libraryService: true },
  })
  return revision
}

// 「我的物料库」页面与上传页选单用的一份清单：这个人用得了的库，带上最近一次导入的状态。
// 名字照库里的数据给（系统库的名字在页面上按界面语言取词），能不能改、能不能删也在这里算好：
// 服务端组件不把函数传给客户端组件，页面拿到的是算好的数据
export type MaterialLibraryView = {
  id: string
  name: string
  kind: 'system' | 'private'
  description: string
  revision: number
  materialCount: number
  // 这个库对当前账号的关系：system（系统库）/ owner（自己建的）/ 成员角色（共享来的）/ maintainer（范围是全部的物料维护）
  role: 'system' | 'owner' | 'maintainer' | LibraryMemberRole
  // 是不是别人共享给自己的库
  sharedWithMe: boolean
  // 私有库建立人的显示名（账号邮箱或用户名）；系统库为空
  ownerLabel: string
  // 这个人能不能往这个库里导料、恢复修订
  canImport: boolean
  // 这个人能不能改名、改说明（系统库不显示）
  canManage: boolean
  // 这个人能不能删除（只有建立人或范围是全部的物料维护）
  canDelete: boolean
  // 这个人能不能管理成员（建立人、manager 成员、范围是全部的物料维护；系统库不能加成员）
  canManageMembers: boolean
  // 这个人能不能回滚修订
  canRestore: boolean
  updatedAt: string
  lastImport: { id: string; status: string; createdAt: string } | null
}

export const listLibraryViews = async (payload: Payload, user: Actor): Promise<MaterialLibraryView[]> => {
  const libraries = await listUsableLibraries(payload, user)
  if (libraries.length === 0) return []
  const scope = await libraryScopeOf(payload, user)
  const mine = new Set(user?.id !== undefined && user?.id !== null ? [String(user.id)] : [])
  const seesAll = scope.seesAll
  // 私有库建立人的显示名（邮箱或用户名）
  const ownerIds = [...new Set(libraries.map((library) => relationId(library.owner)).filter(Boolean))]
  const owners = ownerIds.length
    ? await payload.find({ collection: 'users', where: { id: { in: ownerIds } }, depth: 0, pagination: false, overrideAccess: true })
    : { docs: [] }
  const ownerLabelOf = new Map(
    owners.docs.map((owner) => [String(owner.id), String((owner as { email?: unknown; username?: unknown }).email ?? '').trim() || String((owner as { username?: unknown }).username ?? '')]),
  )
  const importJobs = await payload.find({
    collection: 'import-jobs',
    where: { and: [{ jobType: { equals: 'material_import' } }, { library: { in: libraries.map((library) => String(library.id)) } }] },
    sort: '-createdAt',
    depth: 0,
    limit: 100,
    overrideAccess: true,
  })
  const latestJobOf = new Map<string, { id: string; status: string; createdAt: string }>()
  for (const job of importJobs.docs) {
    const libraryId = relationId(job.library)
    if (libraryId && !latestJobOf.has(libraryId)) latestJobOf.set(libraryId, { id: String(job.id), status: String(job.status), createdAt: String(job.createdAt) })
  }
  return libraries.map((library) => {
    const libraryId = String(library.id)
    const ownerId = relationId(library.owner)
    const own = ownerId !== '' && mine.has(ownerId)
    const maintainAll = can(user, 'materials.write') && seesAll
    const system = library.kind === 'system'
    const memberRole = scope.sharedRoles[libraryId]
    const sharedWithMe = !own && !system && memberRole !== undefined
    const ownerLabel = system ? '' : ownerLabelOf.get(ownerId) ?? ownerId
    const role: MaterialLibraryView['role'] = system ? 'system' : own ? 'owner' : memberRole ?? (maintainAll ? 'maintainer' : 'viewer')
    const ownImport = own && can(user, 'libraries.own')
    const memberImport = memberRole === 'importer' || memberRole === 'manager'
    // 与 requestDataImport、canImportIntoLibrary 的核对是同一个结论
    const canImport = system
      ? can(user, 'jobs.import')
      : can(user, 'jobs.import') || maintainAll || ownImport || memberImport
    const canManage = system ? maintainAll : maintainAll || ownImport || memberRole === 'manager'
    const canDelete = !system && (maintainAll || ownImport)
    const canManageMembers = !system && (maintainAll || ownImport || memberRole === 'manager')
    const canRestore = system ? maintainAll : maintainAll || ownImport || memberImport
    return {
      id: libraryId,
      name: library.name || '',
      kind: system ? 'system' : 'private',
      description: library.description || '',
      revision: typeof library.revision === 'number' ? library.revision : 1,
      materialCount: typeof library.materialCount === 'number' ? library.materialCount : 0,
      role,
      sharedWithMe,
      ownerLabel,
      canImport,
      canManage,
      canDelete,
      canManageMembers,
      canRestore,
      updatedAt: String(library.updatedAt || library.createdAt || ''),
      lastImport: latestJobOf.get(libraryId) ?? null,
    }
  })
}

// 匹配用的查询范围：只在这一个库里找
export const catalogOfLibrary = (payload: Payload, libraryId: string) => scopedToLibraries(payload, [libraryId])

// 开放接口里的物料库形状（清单第 206 节）：对外字段固定这几项，不带建立人的账号与内部任务关联
export const libraryApiView = (library: MaterialLibrary) => ({
  id: String(library.id),
  name: library.name || '',
  description: library.description || '',
  kind: library.kind === 'system' ? 'system' : 'private',
  revision: typeof library.revision === 'number' ? library.revision : 1,
  materialCount: typeof library.materialCount === 'number' ? library.materialCount : 0,
  updatedAt: String(library.updatedAt || library.createdAt || ''),
})
