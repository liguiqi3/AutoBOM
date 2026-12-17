import { APIError } from 'payload'
import type { Payload, Where } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { DEFAULT_LOCALE } from '@/i18n/config'
import { formatDateTime } from '@/lib/utils/datetime'
import { emailBody, notifyRecipients, type NotificationRecipient } from '@/modules/notify'

import { assertLockedBomWritable } from './lock'

// 行级评论（平台蓝图 9.2 / 9.4、阶段 3-4）：复核时在某一行下留的话。两种：
//   internal  内部备注——只有带「复核：内部备注」权限点的人看得到、写得了
//   question  对客户的提问——该客户范围内有「人工确认」权限点的人都看得到、写得了；由提问的人或同范围内的同事标「已解决」
// 只追加不改：添加与标已解决都只从这里写，集合对 Payload REST 与后台表单不开放写入。
// 新评论通知这份 BOM 的负责人（站内通知），被提及的人另有一条并带邮件——通知在写入之后发，发不出去不影响评论本身

export const COMMENT_KINDS = ['internal', 'question'] as const
export type CommentKind = (typeof COMMENT_KINDS)[number]

export const COMMENT_BODY_MAX = 2000
export const COMMENT_MENTIONS_MAX = 20

// kind 不给时按内部备注（有权限点的人之间的默认）；类型在服务里再校验一次
export type CommentInput = { body: string; kind?: CommentKind; replyToId?: string; mentionedUserIds?: string[] }

export type RowCommentView = {
  id: string
  rowId: string
  kind: CommentKind
  body: string
  authorId: string
  authorName: string
  createdAt: string
  replyToId: string
  replyToName: string
  mentions: { id: string; name: string }[]
  resolvedAt: string | null
  resolvedByName: string
}

const SIGN_IN_REQUIRED = '请先登录后再处理复核任务。'
const REVIEW_DENIED = '当前账号不能对 BOM 行评论。'
const INTERNAL_DENIED = '当前账号没有「复核：内部备注」权限。'
const ROW_MISSING = 'BOM 行不存在。'
const BOM_MISSING = 'BOM 不存在。'
const SCOPE_DENIED_ROW = '当前账号无权处理该客户的 BOM 行。'
const SCOPE_DENIED_BOM = '当前账号无权处理该客户的 BOM。'
const BODY_REQUIRED = '评论内容不能为空。'
const BODY_TOO_LONG = `评论内容不能超过 ${COMMENT_BODY_MAX} 个字符。`
const KIND_INVALID = '评论类型只能是内部备注或对客户的提问。'
const REPLY_MISSING = '回复的那条评论不存在。'
const REPLY_OTHER_ROW = '回复的那条评论不属于这一行。'
const MENTION_MISSING = '被提及的账号不存在或已停用。'
const MENTION_TOO_MANY = `一次最多提及 ${COMMENT_MENTIONS_MAX} 个人。`
const MENTION_NO_ACCESS = '被提及的账号无权访问这个客户，不能提及。'
const MENTION_NO_INTERNAL = '内部备注只有带「复核：内部备注」权限点的账号看得到，不能提及没有这个权限点的账号。'
const RESOLVE_NOT_QUESTION = '只有对客户的提问可以标已解决。'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

type NamedAccount = { id?: unknown; username?: string | null; email?: string | null } | null

const displayName = (account: NamedAccount, id: string) => account?.username || account?.email || id

// 多选关系按 Payload 的查询深度可能是 ID 数组，也可能是文档数组
const mentionedAccounts = (value: unknown): { id: string; name: string }[] => {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((item) => {
      if (item && typeof item === 'object') {
        const account = item as { id?: unknown; username?: string | null; email?: string | null }
        return { id: String(account.id ?? ''), name: displayName(account, String(account.id ?? '')) }
      }
      return { id: String(item), name: String(item) }
    })
    .filter((item) => item.id)
}

const toView = (doc: Record<string, unknown>): RowCommentView => {
  const author = doc.author as NamedAccount
  const authorId = relationId(doc.author)
  const resolver = doc.resolvedBy as NamedAccount
  return {
    id: String(doc.id),
    rowId: relationId(doc.bomRow),
    kind: doc.kind === 'question' ? 'question' : 'internal',
    body: String(doc.body ?? ''),
    authorId,
    authorName: displayName(author, authorId),
    createdAt: doc.createdAt ? new Date(doc.createdAt as string).toISOString() : '',
    replyToId: relationId(doc.replyTo),
    replyToName: '',
    mentions: mentionedAccounts(doc.mentions),
    resolvedAt: doc.resolvedAt ? new Date(doc.resolvedAt as string).toISOString() : null,
    resolvedByName: resolver ? displayName(resolver, relationId(doc.resolvedBy)) : '',
  }
}

// 评论内容的规整：去掉首尾空白，空的、超长的拒绝。段落之间的换行保留
export const normalizeCommentBody = (raw: unknown): string => {
  if (typeof raw !== 'string') throw new APIError(BODY_REQUIRED, 422)
  const body = raw.trim()
  if (!body) throw new APIError(BODY_REQUIRED, 422)
  if (body.length > COMMENT_BODY_MAX) throw new APIError(BODY_TOO_LONG, 422)
  return body
}

export const parseCommentKind = (raw: unknown): CommentKind => {
  if (raw === undefined || raw === null || raw === '') return 'internal'
  if (raw === 'internal' || raw === 'question') return raw
  throw new APIError(KIND_INVALID, 422)
}

// 被提及的人：ID 去重、去掉空值，上限之内
export const normalizeMentionIds = (raw: unknown): string[] => {
  const list = Array.isArray(raw) ? raw : []
  const ids = [...new Set(list.map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (ids.length > COMMENT_MENTIONS_MAX) throw new APIError(MENTION_TOO_MANY, 422)
  return ids
}

// 登录着的账号：Actor 把 null / undefined 也算在里面，服务里通过校验之后只用这一种
type SignedIn = Exclude<Actor, null | undefined>

const requireReviewer = (user: Actor): SignedIn => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  return user
}

type RowContext = {
  rowId: string
  bomFileId: string
  customerId: string
  bomLabel: string
  customerName: string
  // 行的叫法：位号优先，其次客户料号，再是行号
  rowRef: string
  lifecycleStatus: string | null
  frozen: boolean | null
  assignee: { id: string; name: string; email: string | null } | null
}

const loadRowContext = async (payload: Payload, rowId: string): Promise<RowContext> => {
  const row = await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!row) throw new APIError(ROW_MISSING, 404)
  const bomFileId = relationId(row.bomFile)
  const bom = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 1, overrideAccess: true }).catch(() => null)
  if (!bom) throw new APIError(BOM_MISSING, 404)
  const customerId = relationId(bom.customer)
  const assignee = bom.reviewAssignee as NamedAccount
  const assigneeId = relationId(bom.reviewAssignee)
  return {
    rowId,
    bomFileId,
    customerId,
    bomLabel: bom.versionLabel || bomFileId,
    customerName: (bom.customer as { name?: string } | undefined)?.name || customerId,
    rowRef: row.refdes || row.customerPartNumber || `#${row.rowNo}`,
    lifecycleStatus: bom.lifecycleStatus ?? null,
    frozen: Boolean(bom.frozen),
    assignee: assigneeId ? { id: assigneeId, name: displayName(assignee, assigneeId), email: assignee?.email ?? null } : null,
  }
}

const assertScope = (user: Actor, customerId: string, message: string) => {
  if (!canAccessCustomer(user, customerId)) throw new APIError(message, 403)
}

// 被提及的人逐个核对：账号在、启用着、够得着这个客户；内部备注还要求对方看得到内部备注
const checkMentions = async (payload: Payload, ids: string[], customerId: string, kind: CommentKind) => {
  for (const id of ids) {
    const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (!account || account.status !== 'active') throw new APIError(MENTION_MISSING, 422)
    if (!canAccessCustomer(account, customerId)) throw new APIError(MENTION_NO_ACCESS, 422)
    if (kind === 'internal' && !can(account, 'review.note')) throw new APIError(MENTION_NO_INTERNAL, 422)
  }
}

const actorName = (user: SignedIn) => {
  const id = String(user.id ?? '')
  const account = user as unknown as { username?: string | null; email?: string | null }
  return account?.username || account?.email || id
}

const workbenchLink = (context: RowContext) => `/review/${context.bomFileId}?row=${context.rowId}`

// 通知在写入之后发：发不出去只记日志，评论本身已经成功
const notifyQuietly = async (payload: Payload, what: string, work: () => Promise<unknown>) => {
  try {
    await work()
  } catch (error) {
    payload.logger?.error({ err: error }, `行评论的通知没有发出去（${what}）`)
  }
}

const notifyCommented = async (payload: Payload, context: RowContext, actor: SignedIn, comment: RowCommentView) => {
  const { bomLabel, customerName, rowRef } = context
  const data = { bomFileId: context.bomFileId, rowId: context.rowId, label: bomLabel, customer: customerName, ref: rowRef, name: actorName(actor), kind: comment.kind }
  const assignee = context.assignee
  if (assignee && assignee.id !== String(actor.id)) {
    await notifyQuietly(payload, '负责人', () =>
      notifyRecipients(payload, { recipients: [assignee], kind: 'review_comment', data, targetId: context.bomFileId }),
    )
  }
}

const notifyMentioned = async (payload: Payload, context: RowContext, actor: SignedIn, comment: RowCommentView, recipients: NotificationRecipient[]) => {
  if (recipients.length === 0) return
  const { bomLabel, customerName, rowRef } = context
  await notifyQuietly(payload, '被提及的人', () =>
    notifyRecipients(payload, {
      recipients,
      kind: 'review_mention',
      data: { bomFileId: context.bomFileId, rowId: context.rowId, label: bomLabel, customer: customerName, ref: rowRef, name: actorName(actor) },
      targetId: context.bomFileId,
      // 邮件按每个接收人账号上的通知语言写（没设置时是系统默认语言）；评论原文不翻译
      email: (t) =>
        emailBody({
          subject: t('notif.email.review_mention.subject', { label: bomLabel, customer: customerName }),
          lines: [t('notif.email.review_mention.line1', { name: actorName(actor), ref: rowRef }), comment.body],
          linkPath: workbenchLink(context),
          linkLabel: t('notif.email.openReview'),
        }),
    }),
  )
}

// 添加一条评论。校验的顺序：权限点 → 内容与类型 → 内部备注的权限点 → 行存在 → 数据范围 → 回复的那条 → 被提及的人
export const addRowComment = async (payload: Payload, input: { rowId: string; user: Actor | null; comment: CommentInput }): Promise<RowCommentView> => {
  const user = requireReviewer(input.user)
  const body = normalizeCommentBody(input.comment.body)
  const kind = parseCommentKind(input.comment.kind)
  if (kind === 'internal' && !can(user, 'review.note')) throw new APIError(INTERNAL_DENIED, 403)
  const replyToId = String(input.comment.replyToId ?? '').trim()
  const mentionedIds = normalizeMentionIds(input.comment.mentionedUserIds)

  const context = await loadRowContext(payload, input.rowId)
  assertScope(user, context.customerId, SCOPE_DENIED_ROW)
  assertLockedBomWritable({ lifecycle_status: context.lifecycleStatus, frozen: context.frozen })

  let replyToName = ''
  if (replyToId) {
    const parent = await payload.findByID({ collection: 'bom-row-comments', id: replyToId, depth: 1, overrideAccess: true }).catch(() => null)
    // 回复一条自己看不了的内部备注，与不存在同样处理，不暴露它在这行上
    if (!parent || (parent.kind === 'internal' && !can(user, 'review.note'))) throw new APIError(REPLY_MISSING, 404)
    if (relationId(parent.bomRow) !== context.rowId) throw new APIError(REPLY_OTHER_ROW, 422)
    replyToName = displayName(parent.author as NamedAccount, relationId(parent.author))
  }

  await checkMentions(payload, mentionedIds, context.customerId, kind)

  const created = await payload.create({
    collection: 'bom-row-comments',
    data: {
      bomRow: context.rowId,
      bomFile: context.bomFileId,
      customer: context.customerId,
      author: String(user.id),
      kind,
      body,
      replyTo: replyToId || null,
      mentions: mentionedIds,
    },
    // user 必须透传：审计钩子据此记录操作人
    user,
    overrideAccess: true,
  })
  const view = toView(created as unknown as Record<string, unknown>)
  view.replyToName = replyToName

  // 负责人（不是作者本人）收一条站内通知；被提及的人（不是作者本人）另有一条并带邮件。负责人同时被提及时只收提及那一条
  const mentioned: NotificationRecipient[] = []
  for (const id of mentionedIds) {
    if (id === String(user.id)) continue
    const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (account) mentioned.push({ id, email: account.email ?? null })
  }
  await notifyCommented(payload, context, user, view)
  await notifyMentioned(payload, context, user, view, mentioned)
  return view
}

// 一份 BOM 下的全部评论（按时间正序），给复核台一次取完。内部备注只有带权限点的人拿得到
export const listRowComments = async (payload: Payload, input: { bomFileId: string; user: Actor }): Promise<RowCommentView[]> => {
  const { user } = input
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const bom = await payload.findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!bom) throw new APIError(BOM_MISSING, 404)
  assertScope(user, relationId(bom.customer), SCOPE_DENIED_BOM)
  const ofBom: Where = { bomFile: { equals: input.bomFileId } }
  const where: Where = can(user, 'review.note') ? ofBom : { and: [ofBom, { kind: { not_equals: 'internal' } }] }
  const result = await payload.find({ collection: 'bom-row-comments', where, sort: 'createdAt', limit: 2000, depth: 1, overrideAccess: true })
  const views = (result.docs as unknown as Record<string, unknown>[]).map(toView)
  const nameOf = new Map(views.map((view) => [view.id, view.authorName]))
  for (const view of views) view.replyToName = nameOf.get(view.replyToId) || ''
  return views
}

// 标已解决：只对「对客户的提问」有意义；提问的人与同范围内有「人工确认」权限点的人都可以标。已经标过的原样返回
export const resolveRowComment = async (payload: Payload, input: { id: string; user: Actor | null }): Promise<RowCommentView> => {
  const user = requireReviewer(input.user)
  const doc = await payload.findByID({ collection: 'bom-row-comments', id: input.id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!doc) throw new APIError('评论不存在。', 404)
  if (doc.kind !== 'question') throw new APIError(RESOLVE_NOT_QUESTION, 422)
  assertScope(user, relationId(doc.customer), SCOPE_DENIED_ROW)
  const bom = await payload.findByID({ collection: 'bom-files', id: relationId(doc.bomFile), depth: 0, overrideAccess: true }).catch(() => null)
  if (bom) assertLockedBomWritable({ lifecycle_status: bom.lifecycleStatus, frozen: bom.frozen })
  if (doc.resolvedAt) return toView(doc as unknown as Record<string, unknown>)
  const resolvedAt = new Date().toISOString()
  const updated = await payload.update({
    collection: 'bom-row-comments',
    id: input.id,
    data: { resolvedBy: String(user.id), resolvedAt },
    user,
    overrideAccess: true,
  })
  return toView(updated as unknown as Record<string, unknown>)
}

// 给审计、导出与接口用的时间格式（与复核记录一致）
export const formatCommentTime = (iso: string, locale = DEFAULT_LOCALE) => (iso ? formatDateTime(iso, locale) : '')

export type MentionCandidate = { id: string; name: string }

// 可以被提及的人：账号启用、有「人工确认」权限点、够得着这个客户，去掉自己。只给 ID 与显示名——
// 复核的人通常没有「查看用户」权限点，与分派时的候选人名单同一个做法（queue.ts）
export const listMentionCandidates = async (payload: Payload, customerId: string, excludeId: string): Promise<MentionCandidate[]> => {
  const { docs } = await payload.find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 500, depth: 0, overrideAccess: true })
  return docs
    .filter((account) => String(account.id) !== excludeId && can(account, 'bom.review') && canAccessCustomer(account, customerId))
    .map((account) => ({ id: String(account.id), name: displayName(account as unknown as NamedAccount, String(account.id)) }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
}
