import type { Payload } from 'payload'

import { can, isSuperAdmin, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { formatDateTime } from '@/lib/utils/datetime'
import { emailBody, notifyRecipients, pruneReadNotifications, type NotificationRecipient } from '@/modules/notify'

import { countOpenRows, withLockedReview } from './lock'

// 复核提醒（平台蓝图 9.6）：Worker 每小时跑一次（见 worker/index.ts 的 review-reminders）。
//   截止前 24 小时   提醒一次「即将到期」，只发站内通知
//   过了截止时间     第一次提醒「已超期」，站内通知加邮件；之后每天再提醒一次
// 提醒过没有记在 BOM 上（review_due_soon_notified_at / review_overdue_notified_at），所以重跑、Worker 重启都不会重复打扰；
// 改了截止时间由分诊清掉这两个时间，提醒从头来。复核完成、没有截止时间或没有待处理行的 BOM 不提醒。
// 通知发给负责人；没有负责人（或负责人的账号已停用）时发给「管队列的人」——有人工确认与分派权限的账号，系统管理员除外。
// 邮件按每个接收人账号上的通知语言写（没设置时是系统默认语言）

const HOUR = 3600_000
export const DUE_SOON_WINDOW_MS = 24 * HOUR
export const OVERDUE_REPEAT_MS = 24 * HOUR

type DueState = { review_due_at: Date; review_due_soon_notified_at: Date | null; review_overdue_notified_at: Date | null }
export type ReminderDecision = { kind: 'review_due_soon' | 'review_overdue'; repeat: boolean }

// 根据截止时间与上次的提醒时间决定现在要不要提醒；不需要时返回 null。纯函数，便于单独验证
export const decideReminder = (state: DueState, now: Date): ReminderDecision | null => {
  const due = state.review_due_at.getTime()
  const current = now.getTime()
  if (due <= current) {
    const last = state.review_overdue_notified_at
    if (last && last.getTime() > current - OVERDUE_REPEAT_MS) return null
    return { kind: 'review_overdue', repeat: last !== null }
  }
  if (due > current + DUE_SOON_WINDOW_MS) return null
  if (state.review_due_soon_notified_at) return null
  return { kind: 'review_due_soon', repeat: false }
}

type Candidate = DueState & {
  id: string
  version_label: string | null
  customer_name: string | null
  review_assignee_id: string | null
  open_rows: number
}

// 要检查的 BOM：匹配已完成、复核未完成、有截止时间、截止时间在「即将到期」窗口之内或已经过了
const loadCandidates = async (now: Date): Promise<Candidate[]> => {
  const { rows } = await getDbPool().query<Candidate>(
    `SELECT bf.id, bf.version_label, c.name AS customer_name, bf.review_assignee_id, bf.review_due_at,
            bf.review_due_soon_notified_at, bf.review_overdue_notified_at,
            (SELECT count(*)::int FROM bom_rows r WHERE r.bom_file_id = bf.id AND r.current_status IN ('matched', 'needs_review')) AS open_rows
       FROM bom_files bf
       LEFT JOIN customers c ON c.id = bf.customer_id
      WHERE bf.parse_status = 'completed'
        AND bf.review_completed_at IS NULL
        AND bf.review_due_at IS NOT NULL
        AND bf.review_due_at <= $1
      ORDER BY bf.review_due_at`,
    [new Date(now.getTime() + DUE_SOON_WINDOW_MS)],
  )
  return rows
}

// 管队列的人：账号启用，有人工确认与分派两个权限点。系统管理员不在此列——他管系统，不做复核
export const listQueueManagers = async (payload: Payload): Promise<NotificationRecipient[]> => {
  const { docs } = await payload.find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 500, depth: 0, overrideAccess: true })
  return docs
    .filter((account) => can(account as Actor, 'bom.review') && can(account as Actor, 'review.assign') && !isSuperAdmin(account))
    .map((account) => ({ id: String(account.id), email: account.email || null }))
}

const loadAssignee = async (payload: Payload, id: string | null): Promise<NotificationRecipient | null> => {
  if (!id) return null
  const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
  return account?.status === 'active' ? { id, email: account.email || null } : null
}

export type ReminderSummary = {
  // 这一轮检查了多少份 BOM
  checked: number
  dueSoon: number
  overdueFirst: number
  overdueAgain: number
  notified: number
  emailed: number
  // 写通知失败的份数。已经记了「已提醒」，不会补发：超期的到下一次每日提醒会再发，即将到期的不再提醒
  failed: number
  pruned: number
}

export const runReviewReminders = async (payload: Payload, { now = new Date() }: { now?: Date } = {}): Promise<ReminderSummary> => {
  const summary: ReminderSummary = { checked: 0, dueSoon: 0, overdueFirst: 0, overdueAgain: 0, notified: 0, emailed: 0, failed: 0, pruned: 0 }
  const candidates = (await loadCandidates(now)).filter((candidate) => candidate.open_rows > 0)
  summary.checked = candidates.length
  let managers: NotificationRecipient[] | null = null

  for (const candidate of candidates) {
    if (!decideReminder(candidate, now)) continue

    // 先在锁里按最新的数据重新判断、记下「已提醒」，再发通知：读出来之后刚被分诊改了截止时间或刚好做完的，这一轮跳过。
    // 先记后发：发失败了宁可这一轮不提醒（超期的明天还会再提），也不要因为重跑而重复打扰
    const claimed = await withLockedReview(candidate.id, async (row, client) => {
      if (!row || !row.review_due_at || row.review_completed_at) return null
      const decision = decideReminder(
        {
          review_due_at: row.review_due_at,
          review_due_soon_notified_at: row.review_due_soon_notified_at,
          review_overdue_notified_at: row.review_overdue_notified_at,
        },
        now,
      )
      if (!decision) return null
      const openRows = await countOpenRows(client, candidate.id)
      if (openRows === 0) return null
      const column = decision.kind === 'review_overdue' ? 'review_overdue_notified_at' : 'review_due_soon_notified_at'
      // 记的是这一次检查认定的时刻（now），而不是数据库的时钟：判断「是不是刚提醒过」用的是同一个时间口径
      await client.query(`UPDATE bom_files SET ${column} = $2, updated_at = now() WHERE id = $1`, [candidate.id, now.toISOString()])
      return {
        decision,
        openRows,
        label: row.version_label || '',
        customer: row.customer_name || '',
        dueAt: row.review_due_at.toISOString(),
        assigneeId: row.review_assignee_id,
      }
    })
    if (!claimed) continue

    if (claimed.decision.kind === 'review_overdue') {
      if (claimed.decision.repeat) summary.overdueAgain += 1
      else summary.overdueFirst += 1
    } else {
      summary.dueSoon += 1
    }

    const assignee = await loadAssignee(payload, claimed.assigneeId)
    const recipients = assignee ? [assignee] : (managers ??= await listQueueManagers(payload))
    if (recipients.length === 0) continue

    const { label, customer, dueAt, openRows, decision } = claimed
    try {
      const result = await notifyRecipients(payload, {
        recipients,
        kind: decision.kind,
        data: { bomFileId: candidate.id, label, customer, dueAt, openRows, unclaimed: !assignee, repeat: decision.repeat },
        targetId: candidate.id,
        im: true,
        // 只有超期发邮件（平台蓝图 9.6）；即将到期只发站内通知。文字、日期都按接收人的通知语言写
        email:
          decision.kind === 'review_overdue'
            ? (t, locale) =>
                emailBody({
                  subject: t('notif.email.review_overdue.subject', { label, customer }),
                  lines: [
                    // 两句都带数量：占位符叫 {n}，英文、法文、德文在只剩 1 行时取单数词条
                    assignee
                      ? t('notif.email.review_overdue.line1', { time: formatDateTime(dueAt, locale), n: openRows })
                      : t('notif.email.review_overdue.line1Unclaimed', { time: formatDateTime(dueAt, locale), n: openRows }),
                  ],
                  linkPath: `/bom/${candidate.id}`,
                  linkLabel: t('notif.email.openBom'),
                })
            : undefined,
      })
      summary.notified += result.notified
      summary.emailed += result.emailed
    } catch (error) {
      summary.failed += 1
      payload.logger?.error({ err: error }, `复核提醒没有发出去（${decision.kind}，BOM ${candidate.id}）`)
    }
  }

  // 顺手清理过了保留期的已读通知
  summary.pruned = await pruneReadNotifications(payload, now).catch((error: unknown) => {
    payload.logger?.error({ err: error }, '清理过期通知失败')
    return 0
  })
  return summary
}
