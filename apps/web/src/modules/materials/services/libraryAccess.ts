import { APIError } from 'payload'
import type { Access, CollectionBeforeChangeHook, CollectionBeforeValidateHook, PayloadRequest } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'

import { SYSTEM_MATERIAL_LIBRARY_ID, libraryScopeOf } from './libraries'

// 物料、参数、别名的访问控制（清单第 205 节）：按物料库收窄。
//   读   数据范围是「全部」的角色读所有库；其余读系统库（要有「物料：查看」）加上自己的私有库（要有「物料库：自建维护」）
//   写   「物料：维护」且数据范围是「全部」的写所有库；其余「物料：维护」写系统库与自己的私有库；只有「物料库：自建维护」的只写自己的私有库
// 参数与别名的库跟着物料走（libraryOfParent 在校验之前按物料补上），所以这里的条件对三张表是同一个写法：
// 它们各带一列 library，查询不用联物料表

const relationId = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

type Writable = 'all' | string[] | false

// 这个人写得了哪些库：'all' 不受限，false 一个都写不了
export const writableLibraries = async (req: PayloadRequest): Promise<Writable> => {
  const user = req.user as Actor | undefined
  if (!user) return false
  const maintain = can(user, 'materials.write')
  const own = can(user, 'libraries.own')
  if (!maintain && !own) return false
  if (maintain && user.dataScope === 'all') return 'all'
  const scope = await libraryScopeOf(req.payload, user, req.context)
  // 共享为 importer / manager 的私有库也能写（与导入、回滚的口径一致）；只读成员不在内
  const shared = Object.entries(scope.sharedRoles)
    .filter(([, role]) => role === 'importer' || role === 'manager')
    .map(([libraryId]) => libraryId)
  return [...new Set([...(maintain ? [SYSTEM_MATERIAL_LIBRARY_ID] : []), ...(own ? scope.ownIds : []), ...shared])]
}

export const libraryRead: Access = async ({ req }) => {
  const user = req.user as Actor | undefined
  if (!user) return false
  const view = can(user, 'materials.read')
  const own = can(user, 'libraries.own')
  if (!view && !own) return false
  const scope = await libraryScopeOf(req.payload, user, req.context)
  if (scope.seesAll) return true
  const ids = [...(view ? [SYSTEM_MATERIAL_LIBRARY_ID] : []), ...(own ? scope.ownIds : [])]
  return ids.length > 0 ? { library: { in: ids } } : false
}

// 新建与按条件更新拿到的参数一样（都没有 id）：返回查询条件——按条件更新时它收窄范围，新建时它只是「有可写的库」，
// 新建写进哪个库由下面的 assertLibraryWritable 在钩子里核对
export const libraryWrite: Access = async ({ req }) => {
  const writable = await writableLibraries(req)
  if (writable === 'all') return true
  if (!writable || writable.length === 0) return false
  return { library: { in: writable } }
}

// 物料：新建时没给库就是系统库（后台手工新建物料的做法不变）
export const defaultLibrary: CollectionBeforeValidateHook = ({ data, operation }) => {
  if (!data || operation !== 'create') return data
  if (!relationId(data.library)) data.library = SYSTEM_MATERIAL_LIBRARY_ID
  return data
}

// 参数与别名：库跟着物料走。新建、或者更新时换了物料，按物料所属的库补上；请求里自己带的库不认
export const libraryOfParent: CollectionBeforeValidateHook = async ({ data, operation, originalDoc, req }) => {
  if (!data) return data
  const parentChanged = operation === 'create' || Object.prototype.hasOwnProperty.call(data, 'material')
  if (!parentChanged) return data
  const materialId = relationId(operation === 'create' ? data.material : (data.material ?? originalDoc?.material))
  const material = materialId
    ? ((await req.payload.findByID({ collection: 'materials', id: materialId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as { library?: unknown } | null)
    : null
  data.library = material ? relationId(material.library) : ''
  return data
}

// 新建、换库时核对要写进去的库写得了。不换库的更新不在这里再判：更新访问已经按原来的库收窄
export const assertLibraryWritable: CollectionBeforeChangeHook = async ({ data, operation, originalDoc, req }) => {
  if (!data) return data
  // 系统层面的写入（overrideAccess）不做这道核对：种子脚本、导入与用例都是这么写的，访问控制对它们本来就不生效。
  // 访问控制排在变更钩子之前：没有登录账号还走到了这里，只可能是绕过访问控制的写入
  if (!req.user) return data
  if (operation === 'update' && !Object.prototype.hasOwnProperty.call(data, 'library') && !Object.prototype.hasOwnProperty.call(data, 'material')) return data
  const libraryId = relationId(data.library ?? originalDoc?.library)
  const writable = await writableLibraries(req)
  if (writable === 'all' || (writable && libraryId !== '' && writable.includes(libraryId))) return data
  throw new APIError(deniedMessage(writable === false && !can(req.user, 'materials.write') ? 'libraries.own' : 'materials.write'), 403)
}

// 物料不换库：物料已经按库隔开，换库等于把数据送给别的账号。要放到另一个库里，在那边新建
export const keepLibrary: CollectionBeforeChangeHook = ({ data, operation, originalDoc }) => {
  if (!data || operation !== 'update' || !originalDoc) return data
  if (Object.prototype.hasOwnProperty.call(data, 'library') && relationId(data.library) !== relationId(originalDoc.library)) {
    throw new APIError('物料不能在物料库之间移动：要放到另一个库里，请在那个库里新建。', 400)
  }
  return data
}
