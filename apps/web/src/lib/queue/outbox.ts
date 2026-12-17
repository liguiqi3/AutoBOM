import type { JobsOptions, Queue } from 'bullmq'
import type { Payload, PayloadRequest } from 'payload'
import type { PoolClient } from 'pg'

import { getDbPool } from '@/lib/db/pool'

import {
  getExportQueue,
  getImportQueue,
  getMaintenanceQueue,
  getMatchingQueue,
  getNotificationQueue,
  getQuotationQueue,
} from './queues'

// 事务任务外箱服务（平台蓝图 3.6 / N6-01）：
//   1. 入队与业务写库在同一个 PostgreSQL 事务内完成（enqueueInTransaction / enqueueInPgTransaction）：
//      业务事务回滚 → 外箱记录一并回滚（Redis 里不会出现幽灵任务）；
//      业务事务提交 → 立即尽力派发（flushOutboxById），即使 Redis 瞬断或 Web 进程在提交后崩溃，
//      Worker 每秒定时中继（flushPendingOutboxJobs，FOR UPDATE SKIP LOCKED）也会按确定性 jobId 补发到 BullMQ。
//   2. 位于 lib/ 平台层，不引用任何业务模块，符合架构守护规则。
export type OutboxQueueName =
  | 'import-queue'
  | 'matching-queue'
  | 'export-queue'
  | 'notification-queue'
  | 'quotation-queue'
  | 'maintenance-queue'

export type OutboxJobSpec = {
  queue: OutboxQueueName
  jobName: string
  jobId: string
  data: Record<string, unknown>
  options?: Pick<JobsOptions, 'attempts' | 'delay' | 'priority'>
}

export type OutboxStats = {
  pending: number
  failed: number
  dispatchedLast24h: number
}

export const OUTBOX_MAX_ATTEMPTS = 10
const OUTBOX_DISPATCH_TIMEOUT_MS = Number(process.env.OUTBOX_DISPATCH_TIMEOUT_MS || 1500)

const resolveQueue = (name: OutboxQueueName): Queue => {
  switch (name) {
    case 'import-queue':
      return getImportQueue()
    case 'matching-queue':
      return getMatchingQueue()
    case 'export-queue':
      return getExportQueue()
    case 'notification-queue':
      return getNotificationQueue()
    case 'quotation-queue':
      return getQuotationQueue()
    case 'maintenance-queue':
      return getMaintenanceQueue()
  }
}

export type OutboxDispatchFn = (
  queue: OutboxQueueName,
  jobName: string,
  data: Record<string, unknown>,
  options: JobsOptions,
) => Promise<unknown>

const defaultDispatch: OutboxDispatchFn = async (queue, jobName, data, options) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      resolveQueue(queue).add(jobName, data, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Redis 队列投递超时（>${OUTBOX_DISPATCH_TIMEOUT_MS}ms），已保留外箱待 Worker 补发`))
        }, OUTBOX_DISPATCH_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 在 Payload 事务（runInTransaction）内登记一条待派发任务。事务回滚时本记录随之撤销
export const enqueueInTransaction = async (
  payload: Payload,
  req: PayloadRequest,
  spec: OutboxJobSpec,
): Promise<string> => {
  const created = await payload.create({
    collection: 'job-outbox',
    data: {
      queueName: spec.queue,
      jobName: spec.jobName,
      jobId: spec.jobId,
      payloadData: spec.data,
      jobOptions: spec.options ?? null,
      status: 'pending',
      attempts: 0,
    },
    req,
    overrideAccess: true,
  })
  return String(created.id)
}

// 在原生 pg 事务（如 CAS UPDATE）内登记一条待派发任务。事务回滚时本记录随之撤销
export const enqueueInPgTransaction = async (client: PoolClient, spec: OutboxJobSpec): Promise<string> => {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO job_outbox (queue_name, job_name, job_id, payload_data, job_options, status, attempts)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'pending', 0)
     RETURNING id`,
    [
      spec.queue,
      spec.jobName,
      spec.jobId,
      JSON.stringify(spec.data),
      spec.options ? JSON.stringify(spec.options) : null,
    ],
  )
  return String(rows[0]?.id || '')
}

type OutboxRow = {
  id: string
  queue_name: OutboxQueueName
  job_name: string
  job_id: string
  payload_data: Record<string, unknown>
  job_options: Record<string, unknown> | null
  attempts: number
}

const dispatchClaimedRow = async (
  client: PoolClient,
  row: OutboxRow,
  dispatch: OutboxDispatchFn,
): Promise<'dispatched' | 'retried' | 'failed'> => {
  const nextAttempts = Number(row.attempts || 0) + 1
  const opts: JobsOptions = {
    ...(row.job_options && typeof row.job_options === 'object' ? row.job_options : {}),
    jobId: row.job_id,
  }
  try {
    await dispatch(row.queue_name, row.job_name, row.payload_data, opts)
    await client.query(
      `UPDATE job_outbox
          SET status = 'dispatched',
              attempts = $2,
              last_error = NULL,
              dispatched_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [row.id, nextAttempts],
    )
    return 'dispatched'
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1500)
    const nextStatus = nextAttempts >= OUTBOX_MAX_ATTEMPTS ? 'failed' : 'pending'
    await client.query(
      `UPDATE job_outbox
          SET status = $2,
              attempts = $3,
              last_error = $4,
              updated_at = now()
        WHERE id = $1`,
      [row.id, nextStatus, nextAttempts, message],
    )
    return nextStatus === 'failed' ? 'failed' : 'retried'
  }
}

// 业务事务提交后立即尽力派发单条外箱记录：
//   - 用 FOR UPDATE SKIP LOCKED 抢占，和 Worker 定时中继并发也不会重复派发；
//   - 即使 Redis 瞬断也不会向调用方抛错（记录仍保持 pending，由 Worker 自动补发）
export const flushOutboxById = async (
  outboxId: string,
  deps?: { dispatch?: OutboxDispatchFn },
): Promise<boolean> => {
  if (!outboxId) return false
  const dispatch = deps?.dispatch ?? defaultDispatch
  const client = await getDbPool().connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<OutboxRow>(
      `SELECT id, queue_name, job_name, job_id, payload_data, job_options, attempts::int AS attempts
         FROM job_outbox
        WHERE id = $1 AND status = 'pending'
          FOR UPDATE SKIP LOCKED`,
      [outboxId],
    )
    const row = rows[0]
    if (!row) {
      await client.query('COMMIT')
      return false
    }
    const outcome = await dispatchClaimedRow(client, row, dispatch)
    await client.query('COMMIT')
    return outcome === 'dispatched'
  } catch {
    await client.query('ROLLBACK').catch(() => undefined)
    return false
  } finally {
    client.release()
  }
}

// Worker 定时中继：批量拉取 pending 外箱记录并投递至 BullMQ（多 Worker 并发安全）
export const flushPendingOutboxJobs = async (
  limit = 50,
  deps?: { dispatch?: OutboxDispatchFn },
): Promise<{ dispatched: number; retried: number; failed: number }> => {
  const dispatch = deps?.dispatch ?? defaultDispatch
  const client = await getDbPool().connect()
  let dispatched = 0
  let retried = 0
  let failed = 0
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<OutboxRow>(
      `SELECT id, queue_name, job_name, job_id, payload_data, job_options, attempts::int AS attempts
         FROM job_outbox
        WHERE status = 'pending'
        ORDER BY created_at ASC
        LIMIT $1
          FOR UPDATE SKIP LOCKED`,
      [limit],
    )
    for (const row of rows) {
      const outcome = await dispatchClaimedRow(client, row, dispatch)
      if (outcome === 'dispatched') dispatched += 1
      else if (outcome === 'failed') failed += 1
      else retried += 1
    }
    await client.query('COMMIT')
    return { dispatched, retried, failed }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

// 后台运维台手动重放失败的外箱记录：把 failed 重置为 pending 后立刻尝试派发
export const retryFailedOutboxJobs = async (
  limit = 100,
  deps?: { dispatch?: OutboxDispatchFn },
): Promise<{ reset: number; dispatched: number; failed: number }> => {
  const resetRes = await getDbPool().query(
    `UPDATE job_outbox
        SET status = 'pending',
            attempts = 0,
            last_error = NULL,
            updated_at = now()
      WHERE id IN (
        SELECT id FROM job_outbox WHERE status = 'failed' ORDER BY created_at ASC LIMIT $1
      )`,
    [limit],
  )
  const flush = await flushPendingOutboxJobs(limit, deps)
  return { reset: resetRes.rowCount ?? 0, dispatched: flush.dispatched, failed: flush.failed }
}

// 统计外箱积压与近 24 小时派发量，供 /admin/ops 与 /api/admin/queues 展示
export const loadOutboxStats = async (): Promise<OutboxStats> => {
  try {
    const { rows } = await getDbPool().query<{
      pending: number
      failed: number
      dispatched_24h: number
    }>(`
      SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
             count(*) FILTER (WHERE status = 'failed')::int AS failed,
             count(*) FILTER (WHERE status = 'dispatched' AND dispatched_at >= now() - interval '24 hours')::int AS dispatched_24h
        FROM job_outbox
    `)
    return {
      pending: Number(rows[0]?.pending || 0),
      failed: Number(rows[0]?.failed || 0),
      dispatchedLast24h: Number(rows[0]?.dispatched_24h || 0),
    }
  } catch {
    return { pending: 0, failed: 0, dispatchedLast24h: 0 }
  }
}
