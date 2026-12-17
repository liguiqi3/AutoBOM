import { APIError } from 'payload'
import type { Payload } from 'payload'
import {
  availableLifecycleActions,
  BOM_LIFECYCLE_ACTIONS,
  bomWriteLockReason,
  deriveBomStage,
  evaluateLifecycleTransition,
  normalizeLifecycleStatus,
  type BomLifecycleAction,
  type BomLifecycleStatus,
  type BomStage,
  type BomWriteLockReason,
  type LifecycleBlockCode,
} from '@autobom/core'

import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import {
  flushStagedWebhookEvents,
  recordAudit,
  stageWebhookEventInPgTransaction,
  type StagedWebhookEvents,
} from '@/modules/platform'

export const LIFECYCLE_NOTE_MAX = 2000

export const BOM_LOCK_MESSAGES: Record<BomWriteLockReason, string> = {
  archived: '这份 BOM 已归档，不能修改；请先取消归档。',
  delivered: '这份 BOM 已交付，不能修改；如需调整请先撤回交付或上传新版。',
  frozen: '这份 BOM 已冻结，不能修改；请先解冻后再操作。',
}

export const bomWriteLockMessage = (reason: BomWriteLockReason): string => BOM_LOCK_MESSAGES[reason]

export const assertBomNotLocked = (input: { lifecycleStatus?: string | null; frozen?: boolean | null }): void => {
  const reason = bomWriteLockReason(input)
  if (reason) throw new APIError(BOM_LOCK_MESSAGES[reason], 422)
}

const SIGN_IN_REQUIRED = '请先登录后再操作 BOM 状态。'
const LIFECYCLE_DENIED = '当前账号没有「BOM：状态流转与冻结」权限。'
const BOM_MISSING = 'BOM 不存在。'
const SCOPE_DENIED = '当前账号无权操作该客户的 BOM。'
const INVALID_ACTION = '不支持的状态流转动作。'
const NOTE_TOO_LONG = `流转说明不能超过 ${LIFECYCLE_NOTE_MAX} 个字符。`

const BLOCK_MESSAGES: Record<LifecycleBlockCode, string> = {
  already_delivered: '这份 BOM 已经是已交付状态。',
  already_archived: '这份 BOM 已经是已归档状态。',
  already_frozen: '这份 BOM 已经处于冻结状态。',
  not_frozen: '这份 BOM 当前未冻结，无需解冻。',
  not_delivered: '只有已交付的 BOM 才能撤回交付。',
  not_archived: '只有已归档的 BOM 才能取消归档。',
  converting: '这份 BOM 正在解析或匹配中，请等待完成后再操作。',
  not_completed: '只有匹配完成的 BOM 才能标记已交付。',
  open_rows_remaining: '仍有未完成人工复核的行，全部复核完成后才能标记已交付。',
  approval_pending: '该客户要求交付前完成四眼审批，审批通过后才能标记已交付。',
  archived_locked: '已归档的 BOM 不能执行此操作，请先取消归档。',
  note_required: '撤回交付必须填写原因说明。',
}

export const LIFECYCLE_MESSAGES = {
  SIGN_IN_REQUIRED,
  LIFECYCLE_DENIED,
  BOM_MISSING,
  SCOPE_DENIED,
  INVALID_ACTION,
  NOTE_TOO_LONG,
  BLOCK_MESSAGES,
}

export type BomTransitionView = {
  id: string
  action: BomLifecycleAction
  fromStage: BomStage
  toStage: BomStage
  fromLifecycle: BomLifecycleStatus
  toLifecycle: BomLifecycleStatus
  fromFrozen: boolean
  toFrozen: boolean
  actorId: string
  actorName: string
  note: string
  transitionedAt: string
}

export type BomLifecycleView = {
  lifecycleStatus: BomLifecycleStatus
  frozen: boolean
  stage: BomStage
  lockReason: BomWriteLockReason | null
  frozenAt: string | null
  frozenByName: string
  deliveredAt: string | null
  deliveredByName: string
  archivedAt: string | null
  archivedByName: string
  availableActions: BomLifecycleAction[]
  canTransition: boolean
  transitions: BomTransitionView[]
}

type LockedLifecycleRow = {
  id: string
  customer_id: string | null
  version_label: string | null
  parse_status: string
  lifecycle_status: string | null
  frozen: boolean | null
  frozen_at: Date | null
  frozen_by_name: string | null
  delivered_at: Date | null
  delivered_by_name: string | null
  archived_at: Date | null
  archived_by_name: string | null
  review_assignee_id: string | null
  review_completed_at: Date | null
  review_approval_status: string | null
  approval_required: boolean | null
}

type TransitionSqlRow = {
  id: string
  action: BomLifecycleAction
  from_stage: BomStage
  to_stage: BomStage
  from_lifecycle: BomLifecycleStatus
  to_lifecycle: BomLifecycleStatus
  from_frozen: boolean | null
  to_frozen: boolean | null
  actor_id: string
  actor_name: string | null
  note: string | null
  transitioned_at: Date
}

type RowCounts = { total_rows: number; open_rows: number; reviewed_rows: number }

const loadRowCounts = async (queryable: { query: typeof getDbPool extends () => infer P ? P extends { query: infer Q } ? Q : never : never }, bomFileId: string) => {
  const { rows } = await queryable.query<RowCounts>(
    `SELECT count(*)::int AS total_rows,
            count(*) FILTER (WHERE current_status IN ('matched', 'needs_review'))::int AS open_rows,
            count(*) FILTER (WHERE current_status IN ('confirmed', 'rejected', 'ignored'))::int AS reviewed_rows
       FROM bom_rows
      WHERE bom_file_id = $1`,
    [bomFileId],
  )
  return {
    totalRows: Number(rows[0]?.total_rows || 0),
    openRows: Number(rows[0]?.open_rows || 0),
    reviewedRows: Number(rows[0]?.reviewed_rows || 0),
  }
}

const loadTransitionRows = async (bomFileId: string): Promise<BomTransitionView[]> => {
  const { rows } = await getDbPool().query<TransitionSqlRow>(
    `SELECT t.id, t.action, t.from_stage, t.to_stage, t.from_lifecycle, t.to_lifecycle,
            t.from_frozen, t.to_frozen, t.actor_id,
            COALESCE(NULLIF(u.username, ''), u.email, t.actor_id::text) AS actor_name,
            t.note, t.transitioned_at
       FROM bom_status_transitions t
       LEFT JOIN users u ON u.id = t.actor_id
      WHERE t.bom_file_id = $1
      ORDER BY t.transitioned_at DESC, t.created_at DESC
      LIMIT 50`,
    [bomFileId],
  )
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    fromStage: row.from_stage,
    toStage: row.to_stage,
    fromLifecycle: row.from_lifecycle,
    toLifecycle: row.to_lifecycle,
    fromFrozen: Boolean(row.from_frozen),
    toFrozen: Boolean(row.to_frozen),
    actorId: row.actor_id,
    actorName: row.actor_name || row.actor_id,
    note: row.note || '',
    transitionedAt: row.transitioned_at.toISOString(),
  }))
}

const toIso = (value: Date | string | null | undefined) => {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

// 内部回读视图（调用方已完成权限与范围校验）
const readBomLifecycleView = async (bomFileId: string, user: Actor): Promise<BomLifecycleView> => {
  const pool = getDbPool()
  const [{ rows }, counts, transitions] = await Promise.all([
    pool.query<LockedLifecycleRow>(
      `SELECT bf.id, bf.customer_id, bf.version_label, bf.parse_status,
              bf.lifecycle_status, bf.frozen,
              bf.frozen_at, COALESCE(NULLIF(uf.username, ''), uf.email, '') AS frozen_by_name,
              bf.delivered_at, COALESCE(NULLIF(ud.username, ''), ud.email, '') AS delivered_by_name,
              bf.archived_at, COALESCE(NULLIF(ua.username, ''), ua.email, '') AS archived_by_name,
              bf.review_assignee_id, bf.review_completed_at, bf.review_approval_status,
              COALESCE(c.review_approval_required, false) AS approval_required
         FROM bom_files bf
         LEFT JOIN customers c ON c.id = bf.customer_id
         LEFT JOIN users uf ON uf.id = bf.frozen_by_id
         LEFT JOIN users ud ON ud.id = bf.delivered_by_id
         LEFT JOIN users ua ON ua.id = bf.archived_by_id
        WHERE bf.id = $1`,
      [bomFileId],
    ),
    loadRowCounts(pool, bomFileId),
    loadTransitionRows(bomFileId),
  ])
  const row = rows[0]
  if (!row) throw new APIError(BOM_MISSING, 404)

  const lifecycleStatus = normalizeLifecycleStatus(row.lifecycle_status)
  const frozen = Boolean(row.frozen)
  const stageInput = {
    parseStatus: row.parse_status,
    lifecycleStatus,
    frozen,
    totalRows: counts.totalRows,
    openRows: counts.openRows,
    reviewedRows: counts.reviewedRows,
    hasAssignee: Boolean(row.review_assignee_id),
    reviewCompletedAt: row.review_completed_at,
    approvalRequired: Boolean(row.approval_required),
    approvalStatus: row.review_approval_status,
  }
  const canTransition = can(user, 'bom.lifecycle') && canAccessCustomer(user, row.customer_id)
  return {
    lifecycleStatus,
    frozen,
    stage: deriveBomStage(stageInput),
    lockReason: bomWriteLockReason({ lifecycleStatus, frozen }),
    frozenAt: toIso(row.frozen_at),
    frozenByName: row.frozen_by_name || '',
    deliveredAt: toIso(row.delivered_at),
    deliveredByName: row.delivered_by_name || '',
    archivedAt: toIso(row.archived_at),
    archivedByName: row.archived_by_name || '',
    availableActions: canTransition ? availableLifecycleActions(stageInput) : [],
    canTransition,
    transitions,
  }
}

// 读取 BOM 的生命周期与流转记录：先经 Payload 访问控制校验可见性（客户范围外 404）
export const loadBomLifecycle = async (
  payload: Payload,
  input: { bomFileId: string; user: Actor | null },
): Promise<BomLifecycleView> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const doc = await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 0, user: input.user, overrideAccess: false })
    .catch(() => null)
  if (!doc) throw new APIError(BOM_MISSING, 404)
  return readBomLifecycleView(input.bomFileId, input.user)
}

// 执行一次状态流转或冻结/解冻：在锁住 bom_files 行的同一事务内校验状态机、更新 BOM 并追加 bom_status_transitions 记录
export const transitionBomLifecycle = async (
  payload: Payload,
  input: { bomFileId: string; user: Actor | null; action: string; note?: string },
): Promise<BomLifecycleView> => {
  if (!input.user) throw new APIError(SIGN_IN_REQUIRED, 401)
  const actorId = String(input.user.id ?? '')
  if (!actorId || !can(input.user, 'bom.lifecycle')) throw new APIError(LIFECYCLE_DENIED, 403)
  if (!(BOM_LIFECYCLE_ACTIONS as readonly string[]).includes(input.action)) {
    throw new APIError(INVALID_ACTION, 422)
  }
  const action = input.action as BomLifecycleAction
  const note = (input.note ?? '').trim()
  if (note.length > LIFECYCLE_NOTE_MAX) throw new APIError(NOTE_TOO_LONG, 422)

  const client = await getDbPool().connect()
  let auditPayload: {
    customerId: string
    fromLifecycle: BomLifecycleStatus
    toLifecycle: BomLifecycleStatus
    fromFrozen: boolean
    toFrozen: boolean
    fromStage: BomStage
    toStage: BomStage
    stagedEvent: StagedWebhookEvents | null
  } | null = null

  try {
    await client.query('BEGIN')
    const { rows } = await client.query<LockedLifecycleRow>(
      `SELECT bf.id, bf.customer_id, bf.version_label, bf.parse_status,
              bf.lifecycle_status, bf.frozen,
              bf.frozen_at, NULL::text AS frozen_by_name,
              bf.delivered_at, NULL::text AS delivered_by_name,
              bf.archived_at, NULL::text AS archived_by_name,
              bf.review_assignee_id, bf.review_completed_at, bf.review_approval_status,
              COALESCE(c.review_approval_required, false) AS approval_required
         FROM bom_files bf
         LEFT JOIN customers c ON c.id = bf.customer_id
        WHERE bf.id = $1
          FOR UPDATE OF bf`,
      [input.bomFileId],
    )
    const locked = rows[0]
    if (!locked) throw new APIError(BOM_MISSING, 404)
    if (!canAccessCustomer(input.user, locked.customer_id)) throw new APIError(SCOPE_DENIED, 403)

    const counts = await loadRowCounts(client, input.bomFileId)
    const decision = evaluateLifecycleTransition(
      {
        parseStatus: locked.parse_status,
        lifecycleStatus: locked.lifecycle_status,
        frozen: locked.frozen,
        totalRows: counts.totalRows,
        openRows: counts.openRows,
        reviewedRows: counts.reviewedRows,
        hasAssignee: Boolean(locked.review_assignee_id),
        reviewCompletedAt: locked.review_completed_at,
        approvalRequired: Boolean(locked.approval_required),
        approvalStatus: locked.review_approval_status,
      },
      action,
      { note },
    )
    if (!decision.ok) {
      throw new APIError(BLOCK_MESSAGES[decision.code], decision.status)
    }

    if (action === 'deliver') {
      await client.query(
        `UPDATE bom_files
            SET lifecycle_status = 'delivered', delivered_at = now(), delivered_by_id = $2, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId, actorId],
      )
    } else if (action === 'reopen_delivery') {
      await client.query(
        `UPDATE bom_files
            SET lifecycle_status = 'active', delivered_at = NULL, delivered_by_id = NULL, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId],
      )
    } else if (action === 'archive') {
      await client.query(
        `UPDATE bom_files
            SET lifecycle_status = 'archived', archived_at = now(), archived_by_id = $2, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId, actorId],
      )
    } else if (action === 'unarchive') {
      await client.query(
        `UPDATE bom_files
            SET lifecycle_status = 'active', archived_at = NULL, archived_by_id = NULL, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId],
      )
    } else if (action === 'freeze') {
      await client.query(
        `UPDATE bom_files
            SET frozen = true, frozen_at = now(), frozen_by_id = $2, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId, actorId],
      )
    } else {
      await client.query(
        `UPDATE bom_files
            SET frozen = false, frozen_at = NULL, frozen_by_id = NULL, updated_at = now()
          WHERE id = $1`,
        [input.bomFileId],
      )
    }

    await client.query(
      `INSERT INTO bom_status_transitions
         (bom_file_id, customer_id, action, from_stage, to_stage, from_lifecycle, to_lifecycle,
          from_frozen, to_frozen, actor_id, note, transitioned_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())`,
      [
        input.bomFileId,
        locked.customer_id,
        action,
        decision.fromStage,
        decision.toStage,
        decision.fromLifecycle,
        decision.nextLifecycle,
        decision.fromFrozen,
        decision.nextFrozen,
        actorId,
        note || null,
      ],
    )

    // 交付事件与交付状态同一事务落库（v0.38.0）：此前事件在事务提交之后尽力发送，进程在这一步被杀就丢
    const stagedEvent =
      action === 'deliver'
        ? await stageWebhookEventInPgTransaction(client, {
            event: 'bom.delivered',
            customerId: String(locked.customer_id ?? '') || null,
            data: { bomFileId: input.bomFileId, actorId, note: note || null },
          })
        : null

    await client.query('COMMIT')
    auditPayload = {
      customerId: String(locked.customer_id ?? ''),
      fromLifecycle: decision.fromLifecycle,
      toLifecycle: decision.nextLifecycle,
      fromFrozen: decision.fromFrozen,
      toFrozen: decision.nextFrozen,
      fromStage: decision.fromStage,
      toStage: decision.toStage,
      stagedEvent,
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }

  if (auditPayload) {
    await recordAudit(payload, {
      actor: actorId,
      module: 'bom',
      action: `bom_${action}`,
      targetType: 'bom-files',
      targetId: input.bomFileId,
      afterData: {
        fromLifecycle: auditPayload.fromLifecycle,
        toLifecycle: auditPayload.toLifecycle,
        fromFrozen: auditPayload.fromFrozen,
        toFrozen: auditPayload.toFrozen,
        fromStage: auditPayload.fromStage,
        toStage: auditPayload.toStage,
        ...(note ? { note } : {}),
      },
    })
    if (auditPayload.stagedEvent) {
      await flushStagedWebhookEvents(payload, auditPayload.stagedEvent)
    }
  }

  return readBomLifecycleView(input.bomFileId, input.user)
}
