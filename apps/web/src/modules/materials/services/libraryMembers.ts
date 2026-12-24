import { APIError } from 'payload'
import type { Payload, PayloadRequest } from 'payload'

import type { Actor } from '@/lib/access/policy'
import type { MaterialLibrary, User } from '@/payload-types'
import { recordAudit } from '@/modules/platform'

import {
  LIBRARY_MEMBER_LIMIT,
  LIBRARY_MEMBER_MISSING,
  LIBRARY_MEMBER_OWNER,
  LIBRARY_MEMBER_ROLE_INVALID,
  LIBRARY_MEMBER_USER_INACTIVE,
  LIBRARY_MEMBER_USER_MISSING,
  LIBRARY_NOT_ACCESSIBLE,
  LIBRARY_NOT_FOUND,
  LIBRARY_SYSTEM_SHARE,
  LIBRARY_MEMBER_ROLES,
  MAX_LIBRARY_MEMBERS,
  canManageLibraryMembers,
  canUseLibrary,
  libraryScopeOf,
  type LibraryMemberRole,
} from './libraries'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const isRole = (value: unknown): value is LibraryMemberRole => LIBRARY_MEMBER_ROLES.some((role) => role.value === value)

export type LibraryMemberView = {
  userId: string
  email: string
  username: string
  role: LibraryMemberRole
  addedAt: string
}

type MemberRow = { id: string | number; library?: unknown; user?: unknown; role?: LibraryMemberRole; createdAt?: string }

const loadLibrary = async (payload: Payload, id: string): Promise<MaterialLibrary> => {
  const library = (await payload
    .findByID({ collection: 'material-libraries', id, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  return library
}

// 要改成员或改成员角色：只有建立人、manager 成员、或范围是「全部」的「物料：维护」；系统库不共享（谁都能用）
const loadLibraryForMembers = async (payload: Payload, user: Actor, libraryId: string) => {
  if (!user) throw new APIError('请先登录。', 401)
  const library = await loadLibrary(payload, libraryId)
  if (library.kind === 'system') throw new APIError(LIBRARY_SYSTEM_SHARE, 422)
  const scope = await libraryScopeOf(payload, user)
  if (!canManageLibraryMembers(user, scope, library)) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
  return library
}

const viewOf = (member: MemberRow, users: Map<string, { email: string; username: string }>): LibraryMemberView => {
  const userId = relationId(member.user)
  const account = users.get(userId)
  return {
    userId,
    email: account?.email ?? '',
    username: account?.username ?? '',
    role: member.role ?? 'viewer',
    addedAt: String(member.createdAt ?? ''),
  }
}

// 一个库的成员清单：能读这个库的人都可以看（知道谁也能用这个库）；数据范围是「全部」的角色看得到所有库的成员
export const listLibraryMembers = async (payload: Payload, input: { user: Actor; libraryId: string }): Promise<LibraryMemberView[]> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  const library = await loadLibrary(payload, input.libraryId)
  const scope = await libraryScopeOf(payload, input.user)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)
  const { docs } = await payload.find({
    collection: 'material-library-members',
    where: { library: { equals: String(library.id) } },
    sort: 'createdAt',
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const members = docs as unknown as MemberRow[]
  const userIds = [...new Set(members.map((member) => relationId(member.user)).filter(Boolean))]
  const users = userIds.length
    ? await payload.find({ collection: 'users', where: { id: { in: userIds } }, depth: 0, pagination: false, overrideAccess: true })
    : { docs: [] }
  const userMap = new Map(
    users.docs.map((account) => [
      String(account.id),
      { email: String((account as { email?: unknown }).email ?? ''), username: String((account as { username?: unknown }).username ?? '') },
    ]),
  )
  return members.map((member) => viewOf(member, userMap))
}

// 添加一个成员或改他的角色（按账号 ID 或邮箱认人）。已经存在的成员改角色；同一个人只有一个角色
export const setLibraryMember = async (
  payload: Payload,
  input: { user: Actor; libraryId: string; userId?: string; email?: string; role: unknown; req?: PayloadRequest },
): Promise<LibraryMemberView> => {
  const library = await loadLibraryForMembers(payload, input.user, input.libraryId)
  if (!isRole(input.role)) throw new APIError(LIBRARY_MEMBER_ROLE_INVALID, 422)

  let target: User | null = null
  const rawUserId = String(input.userId ?? '').trim()
  const rawEmail = String(input.email ?? '').trim()
  if (rawUserId) {
    target = (await payload.findByID({ collection: 'users', id: rawUserId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as User | null
  } else if (rawEmail) {
    const lower = rawEmail.toLowerCase()
    const found = await payload.find({
      collection: 'users',
      where: { or: [{ email: { equals: rawEmail } }, { email: { equals: lower } }, { username: { equals: rawEmail } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    target = (found.docs[0] as User | undefined) ?? null
  }
  if (!target) throw new APIError(LIBRARY_MEMBER_USER_MISSING, 422)
  if (relationId(library.owner) === String(target.id)) throw new APIError(LIBRARY_MEMBER_OWNER, 422)
  if (target.status && target.status !== 'active') throw new APIError(LIBRARY_MEMBER_USER_INACTIVE, 422)

  const existing = (
    await payload.find({
      collection: 'material-library-members',
      where: { and: [{ library: { equals: String(library.id) } }, { user: { equals: String(target.id) } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as MemberRow | undefined

  let saved: MemberRow
  if (existing) {
    if (existing.role === input.role) {
      saved = existing
    } else {
      saved = (await payload.update({
        collection: 'material-library-members',
        id: existing.id,
        data: { role: input.role },
        overrideAccess: true,
        req: input.req,
      })) as unknown as MemberRow
      await recordAudit(
        payload,
        {
          actor: String(input.user?.id ?? ''),
          module: 'materials',
          action: 'update_library_member',
          targetType: 'material-libraries',
          targetId: String(library.id),
          beforeData: { userId: String(target.id), role: existing.role ?? 'viewer' },
          afterData: { userId: String(target.id), role: input.role },
        },
        { req: input.req },
      )
    }
  } else {
    const count = await payload.count({ collection: 'material-library-members', where: { library: { equals: String(library.id) } }, overrideAccess: true })
    if (count.totalDocs >= MAX_LIBRARY_MEMBERS) throw new APIError(LIBRARY_MEMBER_LIMIT, 422)
    saved = (await payload.create({
      collection: 'material-library-members',
      data: { library: String(library.id), user: String(target.id), role: input.role, addedBy: String(input.user?.id ?? '') },
      overrideAccess: true,
      req: input.req,
    })) as unknown as MemberRow
    await recordAudit(
      payload,
      {
        actor: String(input.user?.id ?? ''),
        module: 'materials',
        action: 'add_library_member',
        targetType: 'material-libraries',
        targetId: String(library.id),
        afterData: { userId: String(target.id), role: input.role },
      },
      { req: input.req },
    )
  }
  return viewOf(saved, new Map([[String(target.id), { email: String(target.email ?? ''), username: String(target.username ?? '') }]]))
}

// 把一个成员从库里移出去（建立人不能移——他不是成员；移出去之后立即不能再读、不能用这个库匹配）
export const removeLibraryMember = async (
  payload: Payload,
  input: { user: Actor; libraryId: string; userId: string; req?: PayloadRequest },
): Promise<{ userId: string; removed: boolean }> => {
  const library = await loadLibraryForMembers(payload, input.user, input.libraryId)
  const userId = String(input.userId ?? '').trim()
  const existing = (
    await payload.find({
      collection: 'material-library-members',
      where: { and: [{ library: { equals: String(library.id) } }, { user: { equals: userId } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as MemberRow | undefined
  if (!existing) throw new APIError(LIBRARY_MEMBER_MISSING, 422)
  await payload.delete({ collection: 'material-library-members', id: existing.id, overrideAccess: true, req: input.req })
  await recordAudit(
    payload,
    {
      actor: String(input.user?.id ?? ''),
      module: 'materials',
      action: 'remove_library_member',
      targetType: 'material-libraries',
      targetId: String(library.id),
      beforeData: { userId, role: existing.role ?? 'viewer' },
    },
    { req: input.req },
  )
  return { userId, removed: true }
}
