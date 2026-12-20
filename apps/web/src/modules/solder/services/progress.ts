import type { Payload } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { PublicError } from '@/lib/utils/errors'

import { SOLDER_MAX_REFS } from './limits'

// 焊接进度（一行一个人一块板）：进度不是业务凭证，整行更新（done 整个数组覆盖），不追加历史——
// 勾了就是勾了，回滚单个位号就是把它从数组里去掉；口径写在集合（collections/SolderProgress.ts）的注释里。
// 这里只写当前账号自己的进度：read 走 user = 本人，write 也一样

export type ProgressMergeStats = { added: number; removed: number }

// 纯函数（单元用例直接测）：把提交上来的进度清干净并限制在板子的位号范围内。
// 未知位号、空串、超长条目、重复项都丢掉；超过板子位号数 5 倍（异常提交）的按上限截断
export const sanitizeDoneRefs = (submitted: unknown, knownRefs: ReadonlySet<string>): string[] => {
  if (!Array.isArray(submitted)) return []
  const seen = new Set<string>()
  const out: string[] = []
  const cap = Math.max(knownRefs.size * 5, SOLDER_MAX_REFS)
  for (const item of submitted) {
    if (typeof item !== 'string') continue
    const ref = item.trim()
    if (!ref || ref.length > 64 || seen.has(ref) || !knownRefs.has(ref)) continue
    seen.add(ref)
    out.push(ref)
    if (out.length >= cap) break
  }
  return out
}

// 与旧进度对比（页面上展示「存了几个」用，服务返回给调用方）
export const diffProgress = (before: readonly string[], after: readonly string[]): ProgressMergeStats => {
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  return {
    added: after.filter((ref) => !beforeSet.has(ref)).length,
    removed: before.filter((ref) => !afterSet.has(ref)).length,
  }
}

// 判权限并返回收窄过的账号（调用处要用 user.id）
const requireReadUser = (user: Actor): NonNullable<Actor> => {
  if (!user) throw new PublicError('请先登录后再使用 BOM焊接。', 401)
  if (!can(user, 'solder.read')) throw new PublicError(deniedMessage('solder.read'), 403)
  return user
}

// 进度行的定位条件（纯函数，单元用例直接测）：一行一个人一块板——board 与 user 都要命中，
// 缺了 user 的查询会把别人的进度当成自己的（有守护用例）
export const progressWhere = (boardId: string, userId: string): { and: Array<Record<string, { equals: string }>> } => ({
  and: [
    { board: { equals: boardId } },
    { user: { equals: userId } },
  ],
})

// 当前账号在这块板子上的已焊位号（没有行就是空数组）
export const getProgressRefs = async (payload: Payload, input: { user: Actor; boardId: string }): Promise<string[]> => {
  const user = requireReadUser(input.user)
  if (user.id === undefined) return []
  const rows = await payload.find({
    collection: 'solder-progress',
    where: progressWhere(input.boardId, String(user.id)),
    limit: 1,
    overrideAccess: true,
  })
  const done = rows.docs[0]?.done
  return Array.isArray(done) ? done.map((item) => String(item)) : []
}

// 整行更新：有行就 update、没有行就 create。返回保存后的清单
export const setProgressRefs = async (payload: Payload, input: { user: Actor; boardId: string; done: unknown; knownRefs: ReadonlySet<string> }): Promise<string[]> => {
  const user = requireReadUser(input.user)
  if (user.id === undefined) throw new PublicError('请先登录后再使用 BOM焊接。', 401)
  const done = sanitizeDoneRefs(input.done, input.knownRefs)
  const rows = await payload.find({
    collection: 'solder-progress',
    where: progressWhere(input.boardId, String(user.id)),
    limit: 1,
    overrideAccess: true,
  })
  const existing = rows.docs[0]
  if (existing) {
    await payload.update({ collection: 'solder-progress', id: existing.id, data: { done }, overrideAccess: true })
  } else {
    await payload.create({ collection: 'solder-progress', data: { board: input.boardId, user: String(user.id), done }, overrideAccess: true })
  }
  return done
}
