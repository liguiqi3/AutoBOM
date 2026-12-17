import type { PoolClient } from 'pg'
import { APIError } from 'payload'
import { bomWriteLockReason, type BomWriteLockReason } from '@autobom/core'

import { getDbPool } from '@/lib/db/pool'

const LOCK_MESSAGES: Record<BomWriteLockReason, string> = {
  archived: '这份 BOM 已归档，不能修改；请先取消归档。',
  delivered: '这份 BOM 已交付，不能修改；如需调整请先撤回交付或上传新版。',
  frozen: '这份 BOM 已冻结，不能修改；请先解冻后再操作。',
}

// 冻结 / 已交付 / 已归档的 BOM 拒绝写入类操作（复核结论、沿用、队列流转、四眼审批、评论）
export const assertLockedBomWritable = (row: { lifecycle_status?: string | null; frozen?: boolean | null }): void => {
  const reason = bomWriteLockReason({ lifecycleStatus: row.lifecycle_status, frozen: row.frozen })
  if (reason) throw new APIError(LOCK_MESSAGES[reason], 422)
}

// 复核队列写入共用的一把锁：在一个事务里锁住这份 BOM 再读它的复核字段（reminders.ts 与 queue.ts 都从这里取）。
// 锁到事务结束才放，期间别的领取、分派、分诊、进度同步与定时提醒会排队等着，
// 读到的一定是前一个人提交后的结果。BOM 已经不存在（例如导入回滚）时传给 work 的是 null
export type LockedRow = {
  customer_id: string | null
  // 客户的替代料策略（客户偏好）：require_approval 时确认替代料的结论必须带上依据
  substitute_policy: string | null
  customer_name: string | null
  version_label: string | null
  parse_status: string
  lifecycle_status: string | null
  frozen: boolean | null
  project_id: string | null
  project_name: string | null
  review_priority: 'normal' | 'high' | 'urgent'
  review_due_at: Date | null
  review_assignee_id: string | null
  review_completed_at: Date | null
  // 定时提醒记下的时间（平台蓝图 9.6）：截止前提醒过一次、超期后上次提醒是什么时候；改截止时间时清掉
  review_due_soon_notified_at: Date | null
  review_overdue_notified_at: Date | null
  // 四眼审批（阶段 3-5）：当前的状态；申请人与时间。经过（审批人、时间、说明）由 approval.ts 自己读
  review_approval_status: string | null
  review_approval_requested_by_id: string | null
  review_approval_requested_at: Date | null
}

// 只锁 bom_files 这一行：带出客户名只是为了写通知，不锁客户的行（FOR UPDATE OF bf）
export const withLockedReview = async <T>(bomFileId: string, work: (row: LockedRow | null, client: PoolClient) => Promise<T>): Promise<T> => {
  const client = await getDbPool().connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<LockedRow>(
      `SELECT bf.customer_id, c.name AS customer_name, c.substitute_policy, bf.version_label, bf.parse_status,
              bf.lifecycle_status, bf.frozen,
              bf.project_id, bf.project_name, bf.review_priority,
              bf.review_due_at, bf.review_assignee_id, bf.review_completed_at,
              bf.review_due_soon_notified_at, bf.review_overdue_notified_at,
              bf.review_approval_status, bf.review_approval_requested_by_id, bf.review_approval_requested_at
         FROM bom_files bf
         LEFT JOIN customers c ON c.id = bf.customer_id
        WHERE bf.id = $1
          FOR UPDATE OF bf`,
      [bomFileId],
    )
    const result = await work(rows[0] ?? null, client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

// 待处理行：已匹配（有候选、还没做结论）或待确认（没有候选，要手工绑定）的行
export const countOpenRows = (client: PoolClient, bomFileId: string) =>
  client
    .query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bom_rows
        WHERE bom_file_id = $1 AND current_status IN ('matched', 'needs_review')`,
      [bomFileId],
    )
    .then((result) => Number(result.rows[0]?.n || 0))

// 持锁期间按待处理行数同步「复核完成时间」：待处理行清零的那一刻记下完成时间（已经有了就保留）；
// 之后又出现待处理行（重跑匹配、重新打开）就清掉，BOM 回到队列。
// row 是加锁时读出来的那份：这里只拿它的 review_completed_at 与「此刻的待处理行数」比较，两者都不受本次调用之前的写入影响
// 一条结论也没改的批量不要作废审批：那种情况调用方传 invalidateApproval: false
export type ProgressSync = {
  openRows: number
  completedAt: string | null
  // 结论改动之后被作废的审批（此前在等审批或已通过）；没有可作废的为 null。审计由调用方在事务之外记
  approvalInvalidated: { previousStatus: string; requestedBy: string | null } | null
}
export const syncProgressLocked = async (
  row: LockedRow,
  client: PoolClient,
  bomFileId: string,
  options: { invalidateApproval?: boolean } = {},
): Promise<ProgressSync> => {
  const openRows = await countOpenRows(client, bomFileId)
  let completedAt: string | null = row.review_completed_at ? row.review_completed_at.toISOString() : null
  if (openRows === 0 && !row.review_completed_at) {
    await client.query('UPDATE bom_files SET review_completed_at = now(), updated_at = now() WHERE id = $1', [bomFileId])
    completedAt = new Date().toISOString()
  } else if (openRows > 0 && row.review_completed_at) {
    await client.query('UPDATE bom_files SET review_completed_at = NULL, updated_at = now() WHERE id = $1', [bomFileId])
    completedAt = null
  }
  // 四眼审批（阶段 3-5）：结论一变，等着的审批与已经通过的审批都不再算数，要重新申请（平台蓝图 9.4）。
  // 单行、批量、撤销与重新匹配都经过这里，审批不可能在结论改动之后还挂着
  let approvalInvalidated: ProgressSync['approvalInvalidated'] = null
  if (options.invalidateApproval !== false && (row.review_approval_status === 'pending' || row.review_approval_status === 'approved')) {
    await client.query(
      `UPDATE bom_files
          SET review_approval_status = 'not_required', review_approval_decided_by_id = NULL, review_approval_decided_at = NULL,
              review_approval_note = NULL, updated_at = now()
        WHERE id = $1`,
      [bomFileId],
    )
    approvalInvalidated = { previousStatus: row.review_approval_status, requestedBy: row.review_approval_requested_by_id }
  }
  return { openRows, completedAt, approvalInvalidated }
}
