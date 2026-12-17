import { APIError } from 'payload'
import type { Payload } from 'payload'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { DEFAULT_LOCALE } from '@/i18n/config'
import { formatDateTime } from '@/lib/utils/datetime'
import { getDbPool } from '@/lib/db/pool'
import { flushStagedWebhookEvents, recordAudit, stageWebhookEventInPgTransaction } from '@/modules/platform'
import { emailBody, notifyRecipients, type NotificationRecipient } from '@/modules/notify'

import { assertLockedBomWritable, withLockedReview } from './lock'

// 四眼审批（平台蓝图 9.4 / 9.5、阶段 3-5）：客户勾选「交付前需第二人审批」之后，它的 BOM 复核完成 → 有「人工确认」
// 权限点的人点「申请审批」→ 由一位有「复核：四眼审批」权限点、没有参与过这份 BOM 任何一行复核、也不是申请人的
// 另一个人通过或驳回（驳回要写原因）。通过之后只要再有人改动这份 BOM 的任何结论，审批自动作废、要重新申请
// （作废在 lock.ts 的 syncProgressLocked 里做：单行、批量、撤销、重新匹配都经过它）。审批没通过时不能生成导出，
// 也不能下载这份 BOM 的转化结果（导出接口、下载接口与复核台都调这里的 assertExportAllowed）。
// 状态与经过记在 bom-files 上（reviewApprovalStatus 等六个字段），只在这里写：锁住这份 BOM 的事务里做，
// 提交之后才写审计与通知——通知发不出去不影响审批本身

export const APPROVAL_STATUSES = ['not_required', 'pending', 'approved', 'rejected'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]
export const APPROVAL_NOTE_MAX = 2000

export type ApprovalDecision = 'approve' | 'reject'

export type ApprovalView = {
  // 客户是否要求交付前审批
  required: boolean
  status: ApprovalStatus
  requestedById: string
  requestedByName: string
  requestedAt: string | null
  decidedById: string
  decidedByName: string
  decidedAt: string | null
  note: string
  // 当前账号能不能申请、能不能审批；不能审批的原因给页面显示
  canRequest: boolean
  canDecide: boolean
  decideBlocked: string
  // 导出与下载转化结果是否被审批挡住；挡住时的原因
  exportBlocked: boolean
  exportBlockedReason: string
}

const SIGN_IN_REQUIRED = '请先登录后再处理复核任务。'
const REVIEW_DENIED = '当前账号不能执行人工确认。'
const APPROVE_DENIED = '当前账号没有「复核：四眼审批」权限。'
const BOM_MISSING = 'BOM 不存在。'
const SCOPE_DENIED = '当前账号无权处理该客户的 BOM 复核。'
const NOT_REQUIRED = '这个客户没有要求交付前审批，不需要申请。'
const NOT_COMPLETED = '这份 BOM 还有待处理的行，复核完成之后才能申请审批。'
const ALREADY_PENDING = '这份 BOM 已经在等待审批。'
const ALREADY_APPROVED = '这份 BOM 的审批已经通过；结论改动之后会自动作废，再重新申请。'
const NOT_PENDING = '这份 BOM 当前没有等待审批的申请。'
const SELF_APPROVAL = '申请审批的人不能自己审批，请由另一位有「复核：四眼审批」权限的人来审批。'
const PARTICIPATED = '你参与过这份 BOM 的复核，不能审批自己确认过的结论；请由另一位有「复核：四眼审批」权限的人来审批。'
const NOTE_REQUIRED = '驳回时要写明原因。'
const NO_APPROVER = '没有可以审批这份 BOM 的人：需要有「复核：四眼审批」权限、能访问这个客户、并且没有参与过这份 BOM 复核的另一位账号。'
const EXPORT_BLOCKED = '这个客户要求交付前经第二人审批：审批通过之后才能生成导出、下载转化结果。'

type NamedAccount = { id?: unknown; username?: string | null; email?: string | null } | null
const displayName = (account: NamedAccount, id: string) => account?.username || account?.email || id
const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null)

// 登录着的账号：Actor 把 null / undefined 也算在里面，服务里通过校验之后只用这一种
type SignedInAccount = Exclude<Actor, null | undefined>
const SignedIn = (user: Actor): SignedInAccount => {
  if (!user) throw new APIError(SIGN_IN_REQUIRED, 401)
  return user
}
const actorName = (user: Actor) => {
  const id = String(user?.id ?? '')
  const account = user as unknown as { username?: string | null; email?: string | null }
  return account?.username || account?.email || id
}

type ApprovalRow = {
  customer_id: string | null
  version_label: string | null
  review_completed_at: Date | null
  review_assignee_id: string | null
  review_approval_status: string | null
  review_approval_requested_by_id: string | null
  review_approval_requested_at: Date | null
  review_approval_decided_by_id: string | null
  review_approval_decided_at: Date | null
  review_approval_note: string | null
}

// 审批相关的列与客户上的勾选：锁外面读（页面、接口、导出前的核对）；写入时在锁里面再读一遍
type ApprovalRecord = ApprovalRow & { approval_required: boolean }

const readApprovalRow = async (payload: Payload, bomFileId: string): Promise<ApprovalRecord | null> => {
  void payload
  const { rows } = await getDbPool().query<ApprovalRecord>(
    `SELECT bf.customer_id, bf.version_label, bf.review_completed_at, bf.review_assignee_id,
            bf.review_approval_status, bf.review_approval_requested_by_id, bf.review_approval_requested_at,
            bf.review_approval_decided_by_id, bf.review_approval_decided_at, bf.review_approval_note,
            COALESCE(c.review_approval_required, false) AS approval_required
       FROM bom_files bf
       LEFT JOIN customers c ON c.id = bf.customer_id
      WHERE bf.id = $1::uuid`,
    [bomFileId],
  )
  return rows[0] ?? null
}

// 参与过这份 BOM 复核的账号：在任何一行上写过确认记录的人
const participantIds = async (bomFileId: string): Promise<Set<string>> => {
  const { rows } = await getDbPool().query<{ reviewed_by_id: string }>(
    `SELECT DISTINCT rv.reviewed_by_id
       FROM bom_row_reviews rv
       JOIN bom_rows r ON r.id = rv.bom_row_id
      WHERE r.bom_file_id = $1::uuid
        AND rv.reviewed_by_id IS NOT NULL`,
    [bomFileId],
  )
  return new Set(rows.map((row) => String(row.reviewed_by_id)))
}

const hasParticipated = async (bomFileId: string, userId: string) => (await participantIds(bomFileId)).has(userId)

// 能审批的人：启用、有「复核：四眼审批」、够得着这个客户、不是申请人、没参与过这份 BOM 的复核
const eligibleApprovers = async (payload: Payload, input: { bomFileId: string; customerId: string; excludeId: string }): Promise<NotificationRecipient[]> => {
  const participated = await participantIds(input.bomFileId)
  const { docs } = await payload.find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 500, depth: 0, overrideAccess: true })
  return docs
    .filter((account) => String(account.id) !== input.excludeId && !participated.has(String(account.id)))
    .filter((account) => can(account, 'review.approve') && canAccessCustomer(account, input.customerId))
    .map((account) => ({ id: String(account.id), email: account.email ?? null }))
}

export const loadApprovalView = async (payload: Payload, bomFileId: string, user: Actor | null): Promise<ApprovalView> => {
  const row = await readApprovalRow(payload, bomFileId)
  if (!row) throw new APIError(BOM_MISSING, 404)
  const account = await (async () => {
    const ids = [row.review_approval_requested_by_id, row.review_approval_decided_by_id].filter(Boolean) as string[]
    if (ids.length === 0) return new Map<string, string>()
    const { docs } = await payload.find({ collection: 'users', where: { id: { in: ids } }, limit: 10, depth: 0, overrideAccess: true })
    return new Map(docs.map((doc) => [String(doc.id), displayName(doc as unknown as NamedAccount, String(doc.id))]))
  })()
  const status = (APPROVAL_STATUSES as readonly string[]).includes(row.review_approval_status || '') ? (row.review_approval_status as ApprovalStatus) : 'not_required'
  const me = String(user?.id ?? '')
  const signedIn = Boolean(user)
  const inScope = Boolean(user && canAccessCustomer(user, row.customer_id))
  const canReview = signedIn && can(user, 'bom.review') && inScope
  const completed = Boolean(row.review_completed_at)
  const canRequest = canReview && row.approval_required && completed && (status === 'not_required' || status === 'rejected')
  let decideBlocked = ''
  if (signedIn && row.approval_required && status === 'pending') {
    if (!can(user, 'review.approve')) decideBlocked = APPROVE_DENIED
    else if (!inScope) decideBlocked = SCOPE_DENIED
    else if (row.review_approval_requested_by_id === me) decideBlocked = SELF_APPROVAL
    else if (await hasParticipated(bomFileId, me)) decideBlocked = PARTICIPATED
  } else decideBlocked = NOT_PENDING
  const canDecide = decideBlocked === ''
  const exportBlocked = row.approval_required && status !== 'approved'
  return {
    required: row.approval_required,
    status,
    requestedById: row.review_approval_requested_by_id || '',
    requestedByName: account.get(row.review_approval_requested_by_id || '') || row.review_approval_requested_by_id || '',
    requestedAt: iso(row.review_approval_requested_at),
    decidedById: row.review_approval_decided_by_id || '',
    decidedByName: account.get(row.review_approval_decided_by_id || '') || row.review_approval_decided_by_id || '',
    decidedAt: iso(row.review_approval_decided_at),
    note: row.review_approval_note || '',
    canRequest,
    canDecide,
    decideBlocked,
    exportBlocked,
    exportBlockedReason: exportBlocked ? EXPORT_BLOCKED : '',
  }
}

// 导出与下载转化结果前的核对：客户要求审批而审批没通过时拒绝（403），任何人都不例外
export const assertExportAllowed = async (payload: Payload, bomFileId: string): Promise<void> => {
  const row = await readApprovalRow(payload, bomFileId)
  if (!row) return
  if (row.approval_required && row.review_approval_status !== 'approved') throw new APIError(EXPORT_BLOCKED, 403)
}

// 一批 BOM 里有没有被审批挡住的（下载接口按转化结果反查 BOM 时用）
export const exportBlockedBomIds = async (payload: Payload, bomFileIds: string[]): Promise<string[]> => {
  const blocked: string[] = []
  for (const id of [...new Set(bomFileIds.filter(Boolean))]) {
    const row = await readApprovalRow(payload, id)
    if (row && row.approval_required && row.review_approval_status !== 'approved') blocked.push(id)
  }
  return blocked
}

// 申请审批。校验的顺序：登录 → 人工确认的权限点 → BOM 存在 → 客户要求 → 数据范围 → 复核完成 → 状态 → 有没有人能审批
export const requestApproval = async (payload: Payload, input: { bomFileId: string; user: Actor | null }): Promise<ApprovalView> => {
  const user = SignedIn(input.user)
  if (!can(user, 'bom.review')) throw new APIError(REVIEW_DENIED, 403)
  const before = await readApprovalRow(payload, input.bomFileId)
  if (!before) throw new APIError(BOM_MISSING, 404)
  if (!before.approval_required) throw new APIError(NOT_REQUIRED, 422)
  if (!canAccessCustomer(user, before.customer_id)) throw new APIError(SCOPE_DENIED, 403)
  if (!before.review_completed_at) throw new APIError(NOT_COMPLETED, 422)
  const approvers = await eligibleApprovers(payload, { bomFileId: input.bomFileId, customerId: before.customer_id || '', excludeId: String(user.id) })
  if (approvers.length === 0) throw new APIError(NO_APPROVER, 422)

  const me = String(user.id)
  const outcome = await withLockedReview(input.bomFileId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    if (!canAccessCustomer(user, locked.customer_id)) throw new APIError(SCOPE_DENIED, 403)
    assertLockedBomWritable(locked)
    if (locked.review_approval_status === 'pending') throw new APIError(ALREADY_PENDING, 409)
    if (locked.review_approval_status === 'approved') throw new APIError(ALREADY_APPROVED, 409)
    if (!locked.review_completed_at) throw new APIError(NOT_COMPLETED, 422)
    await client.query(
      `UPDATE bom_files
          SET review_approval_status = 'pending', review_approval_requested_by_id = $2, review_approval_requested_at = now(),
              review_approval_decided_by_id = NULL, review_approval_decided_at = NULL, review_approval_note = NULL, updated_at = now()
        WHERE id = $1`,
      [input.bomFileId, me],
    )
    return { label: locked.version_label || '', customer: locked.customer_name || '', requestedAt: new Date().toISOString() }
  })

  await recordAudit(payload, {
    actor: me,
    module: 'review',
    action: 'review_approval_request',
    targetType: 'bom-files',
    targetId: input.bomFileId,
    afterData: { approvers: approvers.map((approver) => approver.id) },
  })
  await notifyQuietly(payload, '申请审批', () => notifyApprovers(payload, { bomFileId: input.bomFileId, label: outcome.label, customer: outcome.customer, name: actorName(user) }, approvers))
  return loadApprovalView(payload, input.bomFileId, user)
}

// 通过或驳回。校验的顺序：登录 → 四眼审批的权限点 → BOM 存在 → 数据范围 → 正在等审批 → 不是申请人 → 没参与过复核 → 驳回要写原因
export const decideApproval = async (
  payload: Payload,
  input: { bomFileId: string; user: Actor | null; decision: ApprovalDecision; note?: string },
): Promise<ApprovalView> => {
  const user = SignedIn(input.user)
  if (!can(user, 'review.approve')) throw new APIError(APPROVE_DENIED, 403)
  if (input.decision !== 'approve' && input.decision !== 'reject') throw new APIError('审批动作只能是 approve 或 reject。', 422)
  const note = (input.note || '').trim()
  if (note.length > APPROVAL_NOTE_MAX) throw new APIError(`审批说明不能超过 ${APPROVAL_NOTE_MAX} 个字符。`, 422)
  if (input.decision === 'reject' && !note) throw new APIError(NOTE_REQUIRED, 422)

  const before = await readApprovalRow(payload, input.bomFileId)
  if (!before) throw new APIError(BOM_MISSING, 404)
  if (!canAccessCustomer(user, before.customer_id)) throw new APIError(SCOPE_DENIED, 403)
  const me = String(user.id)
  if (before.review_approval_status !== 'pending') throw new APIError(NOT_PENDING, 409)
  if (before.review_approval_requested_by_id === me) throw new APIError(SELF_APPROVAL, 422)
  if (await hasParticipated(input.bomFileId, me)) throw new APIError(PARTICIPATED, 422)

  const status: ApprovalStatus = input.decision === 'approve' ? 'approved' : 'rejected'
  const outcome = await withLockedReview(input.bomFileId, async (locked, client) => {
    if (!locked) throw new APIError(BOM_MISSING, 404)
    if (!canAccessCustomer(user, locked.customer_id)) throw new APIError(SCOPE_DENIED, 403)
    assertLockedBomWritable(locked)
    // 锁里再按最新的数据判断一遍（申请人可能刚被别人批掉）
    if (locked.review_approval_status !== 'pending') throw new APIError(NOT_PENDING, 409)
    if (locked.review_approval_requested_by_id === me) throw new APIError(SELF_APPROVAL, 422)
    await client.query(
      `UPDATE bom_files
          SET review_approval_status = $2, review_approval_decided_by_id = $3, review_approval_decided_at = now(), review_approval_note = $4,
              updated_at = now()
        WHERE id = $1 AND review_approval_status = 'pending'`,
      [input.bomFileId, status, me, note || null],
    )
    // 审批事件与审批结果同一事务落库（v0.38.0）：此前事件在事务之外尽力发送，进程在这一步被杀就丢
    const stagedEvent = await stageWebhookEventInPgTransaction(client, {
      event: input.decision === 'approve' ? 'bom.review.approved' : 'bom.review.rejected',
      // 之前没有带客户：限定到某个客户的订阅因此收不到审批事件
      customerId: locked.customer_id || null,
      data: { bomFileId: input.bomFileId, label: locked.version_label || '', customer: locked.customer_name || '', decidedBy: actorName(user), note: note || null },
    })
    return {
      label: locked.version_label || '',
      customer: locked.customer_name || '',
      requestedBy: locked.review_approval_requested_by_id,
      assignee: locked.review_assignee_id,
      stagedEvent,
    }
  })

  await flushStagedWebhookEvents(payload, outcome.stagedEvent)

  await recordAudit(payload, {
    actor: me,
    module: 'review',
    action: input.decision === 'approve' ? 'review_approval_approve' : 'review_approval_reject',
    targetType: 'bom-files',
    targetId: input.bomFileId,
    afterData: { status, note: note || undefined, requestedBy: outcome.requestedBy },
  })
  await notifyQuietly(payload, input.decision === 'approve' ? '通过审批' : '驳回审批', () =>
    notifyDecided(payload, input.bomFileId, outcome, { decision: input.decision, note, name: actorName(user) }),
  )
  return loadApprovalView(payload, input.bomFileId, user)
}

// 结论改动之后审批作废的审计（syncProgressLocked 在事务里改了状态，审计在事务之外记；系统动作时没有操作人）
export const recordInvalidation = async (
  payload: Payload,
  bomFileId: string,
  invalidated: { previousStatus: string; requestedBy: string | null } | null,
  user: Actor | null,
): Promise<void> => {
  if (!invalidated) return
  await recordAudit(payload, {
    actor: user?.id === undefined || user?.id === null ? undefined : String(user.id),
    module: 'review',
    action: 'review_approval_invalidate',
    targetType: 'bom-files',
    targetId: bomFileId,
    afterData: { status: 'not_required', previousStatus: invalidated.previousStatus, requestedBy: invalidated.requestedBy },
    meta: { reason: 'decisions_changed' },
  })
}

const notifyQuietly = async (payload: Payload, what: string, work: () => Promise<unknown>) => {
  try {
    await work()
  } catch (error) {
    payload.logger?.error({ err: error }, `四眼审批的通知没有发出去（${what}）`)
  }
}

type Notice = { bomFileId: string; label: string; customer: string }

// 申请：通知每一位能审批的人，站内加邮件（审批是交付前的一道门，要尽快知道）。
// 邮件按每个接收人账号上的通知语言写（没设置时是系统默认语言）
const notifyApprovers = async (payload: Payload, notice: Notice & { name: string }, approvers: NotificationRecipient[]) => {
  const data = { bomFileId: notice.bomFileId, label: notice.label, customer: notice.customer, name: notice.name }
  await notifyRecipients(payload, {
    recipients: approvers,
    kind: 'review_approval_requested',
    data,
    targetId: notice.bomFileId,
    im: true,
    email: (t) =>
      emailBody({
        subject: t('notif.email.review_approval_requested.subject', { label: notice.label, customer: notice.customer }),
        lines: [t('notif.email.review_approval_requested.line1', { name: notice.name }), t('notif.email.review_approval_requested.line2')],
        linkPath: `/review/${notice.bomFileId}`,
        linkLabel: t('notif.email.openReview'),
      }),
  })
}

// 通过或驳回：通知申请人与这份 BOM 的负责人（同一个人只收一条）；驳回带原因，另发邮件
const notifyDecided = async (
  payload: Payload,
  bomFileId: string,
  outcome: { label: string; customer: string; requestedBy: string | null; assignee: string | null },
  input: { decision: ApprovalDecision; note: string; name: string },
) => {
  const ids = [...new Set([outcome.requestedBy, outcome.assignee].filter(Boolean) as string[])]
  const recipients: NotificationRecipient[] = []
  for (const id of ids) {
    const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (account) recipients.push({ id, email: account.email ?? null })
  }
  const rejected = input.decision === 'reject'
  if (recipients.length === 0) return
  const data = { bomFileId, label: outcome.label, customer: outcome.customer, name: input.name, note: input.note }
  await notifyRecipients(payload, {
    recipients,
    kind: rejected ? 'review_approval_rejected' : 'review_approval_approved',
    data,
    targetId: bomFileId,
    im: true,
    ...(rejected
      ? {
          email: (t) =>
            emailBody({
              subject: t('notif.email.review_approval_rejected.subject', { label: outcome.label, customer: outcome.customer }),
              lines: [t('notif.email.review_approval_rejected.line1', { name: input.name }), input.note],
              linkPath: `/review/${bomFileId}`,
              linkLabel: t('notif.email.openReview'),
            }),
        }
      : {}),
  })
}

// 给导出、下载接口与页面判断用的说明文字（接口层按中文原文取英文）
export const APPROVAL_MESSAGES = {
  EXPORT_BLOCKED,
  NOT_REQUIRED,
  NOT_COMPLETED,
  ALREADY_PENDING,
  ALREADY_APPROVED,
  NOT_PENDING,
  SELF_APPROVAL,
  PARTICIPATED,
  NOTE_REQUIRED,
  NO_APPROVER,
  APPROVE_DENIED,
} as const

// 页面上显示审批经过的一行字（默认语言，中文）
export const describeApproval = (view: ApprovalView): string => {
  const time = view.decidedAt ? formatDateTime(view.decidedAt, DEFAULT_LOCALE) : view.requestedAt ? formatDateTime(view.requestedAt, DEFAULT_LOCALE) : ''
  if (view.status === 'pending') return `${view.requestedByName} 于 ${time} 申请审批，等待另一位有权限的人审批`
  if (view.status === 'approved') return `${view.decidedByName} 于 ${time} 通过审批${view.note ? `：${view.note}` : ''}`
  if (view.status === 'rejected') return `${view.decidedByName} 于 ${time} 驳回：${view.note}`
  return view.required ? '复核完成后需要申请审批，通过之后才能导出' : ''
}

