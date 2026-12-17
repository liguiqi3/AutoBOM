import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { runInTransaction } from '@/lib/payload/transaction'
import {
  enqueueInPgTransaction,
  enqueueInTransaction,
  flushOutboxById,
  flushPendingOutboxJobs,
  loadOutboxStats,
  OUTBOX_MAX_ATTEMPTS,
  retryFailedOutboxJobs,
  type OutboxDispatchFn,
} from '@/lib/queue/outbox'
import { loadQueueMonitor } from '@/lib/queue/monitor'

// N6-01 事务任务外箱集成测试：
// 验证写库与入队同一 PostgreSQL 事务（回滚不留幽灵任务）、提交后立即派发、Redis 瞬断容错与 Worker 中继补发、
// 达到最大尝试次数转 failed 及手动重放恢复，以及原生 pg 事务接口（enqueueInPgTransaction）。
describe('N6-01：事务任务外箱（Transactional Outbox）', () => {
  const marker = `outbox-${randomBytes(4).toString('hex')}`
  const createdOutboxIds: string[] = []
  let payload: Awaited<ReturnType<typeof getPayloadClient>>

  beforeAll(async () => {
    payload = await getPayloadClient()
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (createdOutboxIds.length > 0) {
      await pool.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [createdOutboxIds])
    }
    await pool.query(`DELETE FROM job_outbox WHERE job_id LIKE $1`, [`${marker}-%`])
  })

  it('业务事务回滚时，外箱记录一并撤销（Redis 不会出现幽灵任务）', async () => {
    const rolledBackJobId = `${marker}-rollback`
    await expect(
      runInTransaction(payload, async (req) => {
        await enqueueInTransaction(payload, req, {
          queue: 'import-queue',
          jobName: 'bom-import',
          jobId: rolledBackJobId,
          data: { marker, phase: 'should-rollback' },
        })
        throw new Error('模拟业务写入失败')
      }),
    ).rejects.toThrow('模拟业务写入失败')

    const { rows } = await getDbPool().query<{ n: number }>('SELECT count(*)::int AS n FROM job_outbox WHERE job_id = $1', [
      rolledBackJobId,
    ])
    expect(rows[0]?.n).toBe(0)
  })

  it('原生 pg 事务回滚与提交与外箱保持原子一致（供 rollback CAS 使用）', async () => {
    const rbJobId = `${marker}-pg-rollback`
    const okJobId = `${marker}-pg-commit`
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await enqueueInPgTransaction(client, {
        queue: 'import-queue',
        jobName: 'rollback-import',
        jobId: rbJobId,
        data: { marker },
        options: { attempts: 1 },
      })
      await client.query('ROLLBACK')

      await client.query('BEGIN')
      const outboxId = await enqueueInPgTransaction(client, {
        queue: 'import-queue',
        jobName: 'rollback-import',
        jobId: okJobId,
        data: { marker },
        options: { attempts: 1 },
      })
      createdOutboxIds.push(outboxId)
      await client.query('COMMIT')
    } finally {
      client.release()
    }

    const pool = getDbPool()
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM job_outbox WHERE job_id = $1', [rbJobId])).rows[0]?.n).toBe(0)
    expect((await pool.query<{ status: string }>('SELECT status FROM job_outbox WHERE job_id = $1', [okJobId])).rows[0]?.status).toBe('pending')

    // 清理本条 pending：用替身派发器将其派发完
    const calls: string[] = []
    const flushed = await flushOutboxById(createdOutboxIds.at(-1)!, {
      dispatch: async (_q, _n, _d, opts) => {
        calls.push(String(opts.jobId))
      },
    })
    expect(flushed).toBe(true)
    expect(calls).toEqual([okJobId])
  })

  it('Redis 瞬断时不向调用方抛错，保持 pending 并在恢复后由中继补发；超限转 failed 后可人工重放', async () => {
    const jobId1 = `${marker}-transient`
    const jobId2 = `${marker}-max-fail`

    const id1 = await runInTransaction(payload, (req) =>
      enqueueInTransaction(payload, req, {
        queue: 'matching-queue',
        jobName: 'rerun-matching',
        jobId: jobId1,
        data: { bomFileId: 'fake-bom', marker },
      }),
    )
    createdOutboxIds.push(id1)

    // 模拟 Redis 瞬断：flushOutboxById 返回 false 但不抛错，记录保持 pending 且记录 attempts=1 与 last_error
    const failOnce: OutboxDispatchFn = async () => {
      throw new Error('ECONNREFUSED redis')
    }
    expect(await flushOutboxById(id1, { dispatch: failOnce })).toBe(false)
    const afterTransient = (
      await getDbPool().query<{ status: string; attempts: number; last_error: string }>(
        'SELECT status, attempts::int AS attempts, last_error FROM job_outbox WHERE id = $1',
        [id1],
      )
    ).rows[0]
    expect(afterTransient).toMatchObject({ status: 'pending', attempts: 1 })
    expect(afterTransient?.last_error).toContain('ECONNREFUSED')

    // Redis 恢复后，Worker 中继自动补发成功
    const delivered: Array<{ queue: string; jobName: string; jobId: string }> = []
    const okDispatch: OutboxDispatchFn = async (queue, jobName, _data, opts) => {
      delivered.push({ queue, jobName, jobId: String(opts.jobId) })
    }
    const relay = await flushPendingOutboxJobs(50, { dispatch: okDispatch })
    expect(relay.dispatched).toBeGreaterThanOrEqual(1)
    expect(delivered.some((d) => d.jobId === jobId1 && d.queue === 'matching-queue')).toBe(true)
    const afterRelay = (
      await getDbPool().query<{ status: string; dispatched_at: Date | null }>(
        'SELECT status, dispatched_at FROM job_outbox WHERE id = $1',
        [id1],
      )
    ).rows[0]
    expect(afterRelay?.status).toBe('dispatched')
    expect(afterRelay?.dispatched_at).not.toBeNull()

    // 连续失败达到 OUTBOX_MAX_ATTEMPTS 后转入 failed，随后人工重放（retryFailedOutboxJobs）恢复为 dispatched
    const id2 = await runInTransaction(payload, (req) =>
      enqueueInTransaction(payload, req, {
        queue: 'export-queue',
        jobName: 'export-bom-result',
        jobId: jobId2,
        data: { bomFileId: 'fake-bom-2', marker },
      }),
    )
    createdOutboxIds.push(id2)
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i += 1) {
      await flushOutboxById(id2, { dispatch: failOnce })
    }
    const afterMax = (
      await getDbPool().query<{ status: string; attempts: number }>(
        'SELECT status, attempts::int AS attempts FROM job_outbox WHERE id = $1',
        [id2],
      )
    ).rows[0]
    expect(afterMax).toEqual({ status: 'failed', attempts: OUTBOX_MAX_ATTEMPTS })

    const statsBefore = await loadOutboxStats()
    expect(statsBefore.failed).toBeGreaterThanOrEqual(1)

    const replayed = await retryFailedOutboxJobs(100, { dispatch: okDispatch })
    expect(replayed.reset).toBeGreaterThanOrEqual(1)
    expect(replayed.dispatched).toBeGreaterThanOrEqual(1)
    expect(delivered.some((d) => d.jobId === jobId2 && d.queue === 'export-queue')).toBe(true)

    const afterReplay = (
      await getDbPool().query<{ status: string; last_error: string | null }>(
        'SELECT status, last_error FROM job_outbox WHERE id = $1',
        [id2],
      )
    ).rows[0]
    expect(afterReplay).toEqual({ status: 'dispatched', last_error: null })

    // 监控报告携带 outbox 统计字段
    const monitor = await loadQueueMonitor()
    expect(monitor.outbox).toMatchObject({
      pending: expect.any(Number),
      failed: expect.any(Number),
      dispatchedLast24h: expect.any(Number),
    })
  })
})
