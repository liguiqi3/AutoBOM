import { APIError } from 'payload'
import type { Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, type Actor } from '@/lib/access/policy'
import { permissionCatalog, type Permission } from '@/lib/access/permissions'
import { readSystemSettings } from '@/lib/settings'
import { formatDateTime } from '@/lib/utils/datetime'
import { recordAudit } from '@/modules/platform'
import { emailBody, notifyRecipients, type NotificationRecipient } from '@/modules/notify'

import { assertLockedBomWritable, countOpenRows, syncProgressLocked, type LockedRow, withLockedReview } from './lock'
import { recordInvalidation } from './approval'

// 复核队列（平台蓝图第 9 节、阶段 3-1）：一份 BOM 是复核的工作单位。
// 队列的字段——优先级、截止时间、负责人、完成时间、项目——挂在 bom-files 上，但只由这里的服务写入：
// 权限点、数据范围、状态判断与审计集中在一处。写入都在「先锁住这份 BOM」的事务里做（lock.ts），两个人同时操作同一份 BOM 时，
// 后到的按先到的结果判断，不会互相覆盖。bom-files 的变更钩子会拦下绕过这里的修改。
// 队列上会影响到别人的动作（分派、替人释放）在提交之后发站内通知（平台蓝图 9.6），分派另外发邮件

export type ReviewPriority = 'normal' | 'high' | 'urgent'
export const REVIEW_PRIORITIES: readonly ReviewPriority[] = ['normal', 'high', 'urgent']

export const REVIEW_PROJECT_MAX_LENGTH = 100

// 上传时可以顺带指定的复核信息。导入任务的参数与 stagingStats.review 存的就是这个形状，重试与重新解析时沿用
export type ReviewSeed = { priority?: ReviewPriority; dueAt?: string; projectName?: string }

// 分诊可以改的四项；dueAt、projectId 与 projectName 传 null 表示清掉
export type ReviewTriageInput = { priority?: ReviewPriority; dueAt?: string | null; projectId?: string | null; projectName?: string | null }

export type ReviewState = {
  priority: ReviewPriority
  dueAt: string | null
  projectId?: string
  projectName: string
  assigneeId: string
  assigneeName: string
  assignedAt: string | null
  completedAt: string | null
}

export type ReviewAssignee = { id: string; name: string; roleName: string; roleNameEn: string }

const SIGN_IN_REQUIRED = '请先登录后再处理复核任务。'
const SCOPE_DENIED = '当前账号无权处理该客户的 BOM 复核。'
const REVIEW_COMPLETED = '这份 BOM 的复核已经完成，没有待处理的行。'

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim())

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null)

export const parseReviewPriority = (value: string): ReviewPriority => {
  if (!(REVIEW_PRIORITIES as readonly string[]).includes(value)) throw new APIError('复核优先级只能是普通、高或紧急。', 422)
  return value as ReviewPriority
}

// 截止时间必须是带时区的 ISO 8601 时间。不带时区的写法（2026-11-30T17:30）会按服务器的时区解释，和用户想要的差出一个时差
export const parseReviewDueAt = (value: string): string => {
  const text = value.trim()
  const time = Date.parse(text)
  if (Number.isNaN(time) || !/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    throw new APIError('复核截止时间必须是带时区的时间，例如 2026-11-30T09:00:00Z。', 422)
  }
  return new Date(time).toISOString()
}

export const checkReviewProjectName = (value: string): string => {
  if (value.length > REVIEW_PROJECT_MAX_LENGTH) {
    throw new APIError(`项目 / 机型的名称不能超过 ${REVIEW_PROJECT_MAX_LENGTH} 个字符。`, 422)
  }
  return value
}

// 上传接口解析上传人填的复核信息：空值表示不指定
export const parseReviewSeed = (raw: Record<string, unknown> | null | undefined): ReviewSeed => {
  const seed: ReviewSeed = {}
  if (!raw) return seed
  const priority = asText(raw.priority)
  if (priority) seed.priority = parseReviewPriority(priority)
  const dueAt = asText(raw.dueAt)
  if (dueAt) seed.dueAt = parseReviewDueAt(dueAt)
  const projectName = checkReviewProjectName(asText(raw.projectName))
  if (projectName) seed.projectName = projectName
  return seed
}

// ── 进度同步 ──

// 行的状态只会在三处变化：匹配完成（导入与重跑的两个 Worker）、单行确认、批量确认——这三处之后都要调这里。
// 数行与回写在持锁的事务里做（syncProgressLocked，见 lock.ts）
export const syncReviewProgress = (bomFileId: string): Promise<{ openRows: number; completedAt: string | null }> =>
  withLockedReview(bomFileId, (row, client) =>
    row ? syncProgressLocked(row, client, bomFileId) : Promise.resolve({ openRows: 0, completedAt: null, approvalInvalidated: null }),
  )

// 匹配完成、BOM 进入复核队列。还没有截止时间时按客户的复核时限算一个（客户没有配时限时取系统设置里的默认时限，默认不设）；
// 已经定过的（上传时带的、分诊时改的、上一次匹配时算的）不动。最后按待处理行数同步完成状态——
// 没有待处理行的 BOM 直接算复核完成，不出现在队列里
export const enterReviewQueue = async (payload: Payload, { bomFileId, customerId }: { bomFileId: string; customerId: string }): Promise<void> => {
  const customer = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
  // 客户配了时限用它；没配时取系统设置的默认时限（0 = 不设默认，就没有截止时间）
  const customerSlaHours = Number(customer?.reviewSlaHours || 0)
  const slaHours = customerSlaHours > 0 ? customerSlaHours : (await readSystemSettings(payload)).defaultReviewSlaHours
  await withLockedReview(bomFileId, async (row, client) => {
    if (!row) return
    if (!row.review_due_at && slaHours > 0) {
      await client.query(
        `UPDATE bom_files SET review_due_at = now() + ($2 * interval '1 hour'), updated_at = now()
          WHERE id = $1`,
        [bomFileId, slaHours],
      )
    }
    // 匹配结果变了：挂着的或已通过的四眼审批一并作废（系统动作，审计里不记操作人）
    const progress = await syncProgressLocked(row, client, bomFileId)
    await recordInvalidation(payload, bomFileId, progress.approvalInvalidated, null)
  })
}

// ── 读取 ──

type NamedAccount = { username?: string | null; email?: string | null }

const displayName = (account: NamedAccount | null | undefined, id: string) => account?.username || account?.email || id

// ── 通知（平台蓝图 9.6） ──

// 操作人的显示名（通知与邮件里的「某某」）：用户名优先，其次邮箱
const actorName = (user: Actor) => {
  const account = user as { username?: string | null; email?: string | null } | null | undefined
  return account?.username || account?.email || String(user?.id ?? '')
}

// 通知与邮件发不出去不该让队列上的动作失败：改动已经提交、审计也记了。只记日志
const notifyQuietly = async (payload: Payload, what: string, work: () => Promise<unknown>) => {
  try {
    await work()
  } catch (error) {
    payload.logger?.error({ err: error }, `复核队列的通知没有发出去（${what}）`)
  }
}

type QueueNotice = { id: string; label: string; customer: string }

// 分派给别人的时候：站内通知加邮件
const notifyAssigned = async (
  payload: Payload,
  input: { bomFile: QueueNotice; assignee: NotificationRecipient; actor: Actor; dueAt: string | null; openRows: number },
) => {
  const { bomFile, assignee, actor } = input
  const { label, customer } = bomFile
  await notifyQuietly(payload, '分派', () =>
    notifyRecipients(payload, {
      recipients: [assignee],
      kind: 'review_assigned',
      data: { bomFileId: bomFile.id, label, customer, dueAt: input.dueAt, openRows: input.openRows, name: actorName(actor) },
      targetId: bomFile.id,
      // 邮件按接收人账号上的通知语言写（没设置时是系统默认语言）：文字、截止时间都按那种语言
      email: (t, locale) =>
        emailBody({
          subject: t('notif.email.review_assigned.subject', { label, customer }),
          lines: [
            t('notif.email.review_assigned.line1', { name: actorName(actor) }),
            t('notif.email.review_assigned.line2', {
              time: input.dueAt ? formatDateTime(input.dueAt, locale) : '—',
              n: input.openRows,
            }),
          ],
          linkPath: `/bom/${bomFile.id}`,
          linkLabel: t('notif.email.openBom'),
        }),
    }),
  )
}

// 别人替人释放的时候：原负责人手上的活回到了队列，要尽快知道。只发站内通知
const notifyReleased = async (payload: Payload, input: { bomFile: QueueNotice; holder: string; actor: Actor }) =>
  notifyQuietly(payload, '释放', () =>
    notifyRecipients(payload, {
      recipients: [{ id: input.holder }],
      kind: 'review_released',
      data: { bomFileId: input.bomFile.id, label: input.bomFile.label, customer: input.bomFile.customer, name: actorName(input.actor) },
      targetId: input.bomFile.id,
    }),
  )

// 一份 BOM 当前的复核安排（给接口返回与页面展示用）；负责人带出显示名
export const loadReviewState = async (payload: Payload, bomFileId: string): Promise<ReviewState> => {
  const doc = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 1, overrideAccess: true })
  const assignee = relationId(doc.reviewAssignee)
  return {
    priority: (doc.reviewPriority as ReviewPriority) || 'normal',
    dueAt: doc.reviewDueAt || null,
    projectId: relationId(doc.project),
    projectName: doc.projectName || '',
    assigneeId: assignee,
    assigneeName: assignee ? displayName(doc.reviewAssignee as NamedAccount | null, assignee) : '',
    assignedAt: doc.reviewAssignedAt || null,
    completedAt: doc.reviewCompletedAt || null,
  }
}

// 可以被分派的人：账号启用、有「人工确认」权限点、并且在自己能触达的客户范围内。
// 分派人通常没有「查看用户」权限点（用户列表接口对他不可用），所以由这里按分派权限点给出一份最小名单：只有 ID 与显示名。
// 按客户分组返回：能不能访问某个客户因人而异，队列页一次把当前页涉及的客户都取出来
export const listReviewAssigneesByCustomer = async (
  payload: Payload,
  { user, customerIds }: { user: Actor; customerIds: string[] },
): Promise<Record<string, ReviewAssignee[]>> => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(user, 'review.assign')) throw new APIError(deniedMessage('review.assign'), 403)
  // 范围外的客户不出名单（分派时服务同样会拒绝）：静默跳过而不是报错，调用方拿到的是空数组
  const scoped = [...new Set(customerIds)].filter((customerId) => canAccessCustomer(user, customerId))
  // 组织里的账号数远不到这个上限；超过时先到后台按客户范围整理账号，再回来分派
  const { docs } = await payload.find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 500, depth: 0, overrideAccess: true })
  const reviewers = docs.filter((account) => can(account, 'bom.review'))
  const byName = (left: ReviewAssignee, right: ReviewAssignee) => left.name.localeCompare(right.name, 'zh-Hans-CN')
  return Object.fromEntries(
    scoped.map((customerId) => [
      customerId,
      reviewers
        .filter((account) => canAccessCustomer(account, customerId))
        .map(
          (account): ReviewAssignee => ({
            id: String(account.id),
            name: displayName(account, String(account.id)),
            roleName: account.roleName || '',
            roleNameEn: account.roleNameEn || '',
          }),
        )
        .sort(byName),
    ]),
  )
}

// 某个客户名下的名单（分派接口用）：客户不在自己的数据范围内时报错，而不是给一份空名单
export const listReviewAssignees = async (
  payload: Payload,
  { user, customerId }: { user: Actor; customerId: string },
): Promise<ReviewAssignee[]> => {
  if (user && can(user, 'review.assign') && !canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
  return (await listReviewAssigneesByCustomer(payload, { user, customerIds: [customerId] }))[customerId] ?? []
}

// ── 领取、释放、分派、分诊 ──

const requirePermission = (user: Actor, permission: Permission) => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  if (!can(user, permission)) throw new APIError(deniedMessage(permission), 403)
}

// 操作之前先按 ID 读一份做 404 与数据范围判断；持锁之后按最新的数据再判断一遍（客户可能刚被别人改了）
const loadBomCustomer = async (payload: Payload, id: string): Promise<string> => {
  const bomFile = await payload.findByID({ collection: 'bom-files', id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!bomFile) throw new APIError('BOM 不存在。', 404)
  return relationId(bomFile.customer)
}

const assertScope = (user: Actor, customerId: unknown) => {
  if (!canAccessCustomer(user, customerId)) throw new APIError(SCOPE_DENIED, 403)
}

// 持锁后的公共判断：BOM 还在、还在自己的数据范围内、且未冻结/已交付/已归档
const assertLockedRow = (user: Actor, row: LockedRow | null): LockedRow => {
  if (!row) throw new APIError('BOM 不存在。', 404)
  assertScope(user, row.customer_id)
  assertLockedBomWritable(row)
  return row
}

// 把队列里的 BOM 领给自己。已经归自己时什么都不做（重复点击无副作用）；已经被别人领走时拒绝，转派要走分派
export const claimReview = async (payload: Payload, { id, user }: { id: string; user: Actor }): Promise<{ state: ReviewState; changed: boolean }> => {
  requirePermission(user, 'review.claim')
  assertScope(user, await loadBomCustomer(payload, id))
  const me = String(user?.id ?? '')

  const changed = await withLockedReview(id, async (locked, client) => {
    const row = assertLockedRow(user, locked)
    if (row.review_assignee_id === me) return false
    if (row.review_completed_at) throw new APIError(REVIEW_COMPLETED, 422)
    if (row.review_assignee_id) {
      throw new APIError('这份 BOM 已被别人领取；需要转给你时，请由有「复核：分派」权限的人分派。', 409)
    }
    const result = await client.query(
      `UPDATE bom_files SET review_assignee_id = $2, review_assigned_by_id = $2, review_assigned_at = now(), updated_at = now()
        WHERE id = $1 AND review_assignee_id IS NULL`,
      [id, me],
    )
    // 条件更新没有命中：读与写之间刚好被别人领走
    if (result.rowCount === 0) throw new APIError('这份 BOM 刚被别人领取，请刷新后重试。', 409)
    return true
  })

  if (changed) {
    await recordAudit(payload, { actor: me, module: 'review', action: 'review_claim', targetType: 'bom-files', targetId: id, afterData: { assignee: me } })
  }
  return { state: await loadReviewState(payload, id), changed }
}

// 释放回队列：负责人自己可以释放，有「复核：分派」权限的人也可以释放别人领取的（领了没做的那种）。
// 没有负责人时什么都不做
export const releaseReview = async (payload: Payload, { id, user }: { id: string; user: Actor }): Promise<{ state: ReviewState; changed: boolean }> => {
  requirePermission(user, 'review.claim')
  assertScope(user, await loadBomCustomer(payload, id))
  const me = String(user?.id ?? '')

  // 审计里记下原负责人：清掉之后文档上就查不到是谁领取过的了
  const released = await withLockedReview(id, async (locked, client) => {
    const row = assertLockedRow(user, locked)
    const holder = row.review_assignee_id
    if (!holder) return null
    if (holder !== me && !can(user, 'review.assign')) {
      throw new APIError('只能释放自己领取的复核任务；释放别人领取的需要「复核：分派」权限。', 403)
    }
    if (row.review_completed_at) throw new APIError('复核已经完成的 BOM 不能释放负责人。', 422)
    await client.query(
      'UPDATE bom_files SET review_assignee_id = NULL, review_assigned_by_id = NULL, review_assigned_at = NULL, updated_at = now() WHERE id = $1',
      [id],
    )
    return { holder, label: row.version_label || '', customer: row.customer_name || '' }
  })

  if (released !== null) {
    await recordAudit(payload, {
      actor: me,
      module: 'review',
      action: 'review_release',
      targetType: 'bom-files',
      targetId: id,
      afterData: { previousAssignee: released.holder },
    })
    if (released.holder !== me) await notifyReleased(payload, { bomFile: { id, label: released.label, customer: released.customer }, holder: released.holder, actor: user })
  }
  return { state: await loadReviewState(payload, id), changed: released !== null }
}

// 分派对象的资格：账号存在且启用、能做人工确认、并且在自己能触达的客户范围内（否则领到了也打不开这份 BOM）。
// 通过之后把账号文档交回去（发通知要邮箱与显示名）
const assertAssignable = async (payload: Payload, assigneeId: string, customerId: string) => {
  const account = await payload.findByID({ collection: 'users', id: assigneeId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!account) throw new APIError('用户不存在。', 404)
  if (account.status !== 'active') throw new APIError('只能分派给状态为「启用」的账号。', 422)
  if (!can(account, 'bom.review')) {
    throw new APIError(`只能分派给有「${permissionCatalog['bom.review'].label.zh}」权限的账号。`, 422)
  }
  if (!canAccessCustomer(account, customerId)) throw new APIError('该账号无权访问这个客户，不能把复核分派给他。', 422)
  return account
}

// 分派给指定的人（也可以分给自己）。负责人不变时什么都不做；分派给别人时通知对方
export const assignReview = async (
  payload: Payload,
  { id, user, assigneeId }: { id: string; user: Actor; assigneeId: string },
): Promise<{ state: ReviewState; changed: boolean }> => {
  requirePermission(user, 'review.assign')
  const customerId = await loadBomCustomer(payload, id)
  assertScope(user, customerId)
  const assignee = await assertAssignable(payload, assigneeId, customerId)
  const me = String(user?.id ?? '')

  const outcome = await withLockedReview(id, async (locked, client) => {
    const row = assertLockedRow(user, locked)
    if (row.review_completed_at) throw new APIError(REVIEW_COMPLETED, 422)
    if (row.review_assignee_id === assigneeId) return null
    const previousAssignee = row.review_assignee_id || ''
    await client.query(
      `UPDATE bom_files SET review_assignee_id = $2, review_assigned_by_id = $3, review_assigned_at = now(), updated_at = now()
        WHERE id = $1`,
      [id, assigneeId, me],
    )
    return {
      previousAssignee,
      label: row.version_label || '',
      customer: row.customer_name || '',
      dueAt: iso(row.review_due_at),
      openRows: await countOpenRows(client, id),
    }
  })

  if (outcome) {
    await recordAudit(payload, {
      actor: me,
      module: 'review',
      action: 'review_assign',
      targetType: 'bom-files',
      targetId: id,
      afterData: { assignee: assigneeId, previousAssignee: outcome.previousAssignee },
    })
    if (assigneeId !== me) {
      await notifyAssigned(payload, {
        bomFile: { id, label: outcome.label, customer: outcome.customer },
        assignee: { id: assigneeId, email: assignee.email || null },
        actor: user,
        dueAt: outcome.dueAt,
        openRows: outcome.openRows,
      })
    }
  }
  return { state: await loadReviewState(payload, id), changed: outcome !== null }
}

// 分诊：设置优先级、截止时间与项目。只改传了的字段；传的值与现在相同时不算改动
export const triageReview = async (
  payload: Payload,
  { id, user, input }: { id: string; user: Actor; input: ReviewTriageInput },
): Promise<{ state: ReviewState; changed: boolean }> => {
  requirePermission(user, 'review.triage')
  const bomCustomerId = await loadBomCustomer(payload, id)
  assertScope(user, bomCustomerId)
  const me = String(user?.id ?? '')

  const next: { priority?: ReviewPriority; dueAt?: string | null; projectId?: string | null; projectName?: string | null } = {}
  if (input.priority !== undefined) next.priority = parseReviewPriority(input.priority)
  if (input.dueAt !== undefined) next.dueAt = input.dueAt ? parseReviewDueAt(input.dueAt) : null
  if (input.projectId !== undefined) {
    const trimmed = input.projectId ? input.projectId.trim() : ''
    if (trimmed) {
      const project = (await payload.findByID({ collection: 'projects', id: trimmed, depth: 0, overrideAccess: true }).catch(() => null)) as
        | { id?: string; name?: string; customer?: unknown }
        | null
      if (!project) throw new APIError('所选项目不存在。', 422)
      if (relationId(project.customer) !== bomCustomerId) throw new APIError('所选项目不属于该 BOM 所属客户。', 422)
      next.projectId = trimmed
      next.projectName = checkReviewProjectName(String(project.name ?? '').trim())
    } else {
      next.projectId = null
      if (input.projectName === undefined) next.projectName = null
    }
  }
  if (input.projectName !== undefined && next.projectId === undefined) {
    next.projectName = input.projectName ? checkReviewProjectName(input.projectName.trim()) : null
  }
  if (Object.keys(next).length === 0) throw new APIError('没有可更新的字段。', 422)

  const outcome = await withLockedReview(id, async (locked, client) => {
    const row = assertLockedRow(user, locked)
    const previous = { priority: row.review_priority, dueAt: iso(row.review_due_at), projectId: row.project_id || '', projectName: row.project_name || '' }
    const sets: string[] = []
    const values: unknown[] = [id]
    const set = (column: string, value: string | null) => sets.push(`${column} = $${values.push(value)}`)
    if (next.priority !== undefined && next.priority !== row.review_priority) set('review_priority', next.priority)
    if (next.dueAt !== undefined && next.dueAt !== previous.dueAt) {
      set('review_due_at', next.dueAt)
      // 截止时间变了，提醒从头来：之前记下的「即将到期已提醒」「超期已提醒」都不再算数（平台蓝图 9.6）
      set('review_due_soon_notified_at', null)
      set('review_overdue_notified_at', null)
    }
    if (next.projectId !== undefined && (next.projectId || '') !== previous.projectId) set('project_id', next.projectId)
    if (next.projectName !== undefined && (next.projectName || '') !== previous.projectName) set('project_name', next.projectName)
    if (sets.length === 0) return null
    await client.query(`UPDATE bom_files SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values)
    return { previous }
  })
  if (!outcome) return { state: await loadReviewState(payload, id), changed: false }

  await recordAudit(payload, {
    actor: me,
    module: 'review',
    action: 'review_triage',
    targetType: 'bom-files',
    targetId: id,
    afterData: {
      priority: next.priority ?? outcome.previous.priority,
      dueAt: next.dueAt === undefined ? outcome.previous.dueAt : next.dueAt,
      projectId: next.projectId === undefined ? outcome.previous.projectId : next.projectId || '',
      projectName: next.projectName === undefined ? outcome.previous.projectName : next.projectName || '',
      previous: outcome.previous,
    },
  })
  return { state: await loadReviewState(payload, id), changed: true }
}
