import { randomUUID } from 'node:crypto'
import type { Job } from 'bullmq'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { POST as postV1ConvertAsync } from '@/app/api/v1/convert/async/route'
import { GET as getV1Job } from '@/app/api/v1/jobs/[id]/route'
import { POST as postV1RetryAutoSync } from '@/app/api/v1/jobs/[id]/retry-auto-sync/route'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { getExportQueue, getImportQueue } from '@/lib/queue/queues'
import { deleteObject } from '@/lib/storage/objectStorage'
import { getIntegrationHealthMetrics, runAutoSyncForBom } from '@/modules/integrations'
import { createApiKey, recoverStaleWebhookDeliveries, replayFailedWebhookDeliveries } from '@/modules/platform'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// v0.37.0 企业集成故障自愈与可观测性：
// 1. 自动联动失败连接一键重试（POST /api/v1/jobs/[id]/retry-auto-sync）：作用域拦截、部分连接子集重试、全部失败重试、无失败目标 422、保留已成功目标
// 2. Webhook 投递自愈（recoverStaleWebhookDeliveries）：仅捞起超时 pending 投递，不影响刚入队的 pending 投递
// 3. Webhook 批量重放（replayFailedWebhookDeliveries）：权限门禁（roles.manage）、按 webhookId 重放失败投递并留审计
// 4. 集成运维可观测指标（getIntegrationHealthMetrics）：聚合 24 小时转化、自动联动、追溯、Webhook 成功率与连接数

describe('v0.37.0：企业集成故障自愈与可观测性', () => {
  let payload: Payload
  const marker = `ir-${randomUUID().slice(0, 8)}`
  let adminUserId = ''
  let adminActor: Record<string, unknown> = {}
  let inactiveUserId = ''
  let plainUserActor: Record<string, unknown> = {}
  let customerId = ''
  let customerCode = ''
  let materialPN = ''
  let fullKeyPlain = ''
  let writeOnlyKeyPlain = ''

  const track = {
    customers: [] as string[],
    materials: [] as string[],
    users: [] as string[],
    roles: [] as string[],
    apiKeys: [] as string[],
    webhooks: [] as string[],
    deliveries: [] as string[],
    connections: [] as string[],
    jobs: [] as string[],
    bomFiles: [] as string[],
    stored: [] as string[],
  }

  beforeAll(async () => {
    payload = await getPayloadClient()
    const adminRoleId = await roleId(payload, 'admin')
    const userRoleId = await roleId(payload, 'user')

    const admin = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-admin@autobom.test`,
        username: `${marker}-admin`,
        password: 'Resilience@Test123',
        role: adminRoleId,
        status: 'active',
        _verified: true,
      } as never,
      overrideAccess: true,
    })
    adminUserId = String(admin.id)
    track.users.push(adminUserId)
    adminActor = (await payload.findByID({ collection: 'users', id: adminUserId, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

    const plainUser = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-user@autobom.test`,
        username: `${marker}-user`,
        password: 'Resilience@Test123',
        role: userRoleId,
        status: 'active',
        _verified: true,
      } as never,
      overrideAccess: true,
    })
    track.users.push(String(plainUser.id))
    plainUserActor = (await payload.findByID({ collection: 'users', id: String(plainUser.id), depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

    const inactive = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-inactive@autobom.test`,
        username: `${marker}-inactive`,
        password: 'Resilience@Test123',
        role: adminRoleId,
        status: 'disabled',
        _verified: true,
      } as never,
      overrideAccess: true,
    })
    inactiveUserId = String(inactive.id)
    track.users.push(inactiveUserId)

    customerCode = `${marker.toUpperCase()}-CUST`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker} 自愈客户`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    track.customers.push(customerId)

    materialPN = `${marker.toUpperCase()}-C0603-100N`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker.toUpperCase()}-CAP`,
        normalizedName: `${marker} 贴片电容 100nF 16V 0603`,
        category: '电容',
        manufacturer: 'MURATA',
        manufacturerPN: materialPN,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    track.materials.push(String(material.id))

    const fullKey = await createApiKey(payload, {
      name: `${marker}-FullKey`,
      scopes: ['boms:read', 'boms:write', 'deliveries:write'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(fullKey.id)
    fullKeyPlain = fullKey.plainTextKey

    const writeOnly = await createApiKey(payload, {
      name: `${marker}-WriteOnly`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(writeOnly.id)
    writeOnlyKeyPlain = writeOnly.plainTextKey
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const extraBoms = await ids('SELECT id FROM bom_files WHERE customer_id = ANY($1::uuid[])', [track.customers])
      const allBoms = [...new Set([...track.bomFiles, ...extraBoms])]
      const extraJobs = await ids(
        `SELECT id FROM import_jobs WHERE staging_stats->>'customerId' = ANY($1::text[])`,
        [track.customers],
      )
      const allJobs = [...new Set([...track.jobs, ...extraJobs])]
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [allJobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const bomStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      for (const r of bomStored.rows) if (r.file_id) track.stored.push(r.file_id)
      const jobStored = await client.query<{ source_file_id: string | null }>('SELECT source_file_id FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      for (const r of jobStored.rows) if (r.source_file_id) track.stored.push(r.source_file_id)
      const convStored = await client.query<{ f: string | null }>(
        `SELECT final_stats->>'conversionFile' AS f FROM import_jobs WHERE id = ANY($1::uuid[])`,
        [allJobs],
      )
      for (const r of convStored.rows) if (r.f) track.stored.push(r.f)

      const storedObjects = (
        await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      ).rows
      const queueJobs = (
        await client.query<{ queue_name: string; job_id: string }>(
          `SELECT queue_name, job_id FROM job_outbox
            WHERE payload_data->>'importJobId' = ANY($1::text[])
               OR payload_data->>'bomFileId' = ANY($2::text[])`,
          [allJobs, allBoms],
        )
      ).rows
      const targets = [...allJobs, ...allBoms, ...track.users, ...track.customers, ...track.connections, ...track.webhooks]

      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [track.connections, allBoms])
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[]) OR recipient_id = ANY($2::uuid[])', [[...allBoms, ...allJobs], track.users])
      await client.query('DELETE FROM webhook_deliveries WHERE id = ANY($1::uuid[]) OR webhook_id = ANY($2::uuid[])', [track.deliveries, track.webhooks])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, targets])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query(
        `DELETE FROM job_outbox
          WHERE payload_data->>'importJobId' = ANY($1::text[])
             OR payload_data->>'bomFileId' = ANY($2::text[])`,
        [allJobs, allBoms],
      )
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [track.connections])
      await client.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [track.webhooks])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')

      for (const object of storedObjects as Array<{ bucket: string; storage_key: string }>) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
      for (const qj of queueJobs) {
        try {
          const q = qj.queue_name === 'export-queue' ? getExportQueue() : getImportQueue()
          await q.remove(qj.job_id).catch(() => false)
        } catch {
          // Redis 不可用时跳过
        }
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('自动联动失败连接重试：权限拦截、子集重试保留已成功项、全部恢复后再次重试返回 422', async () => {
    const confConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-Conf`, type: 'confluence', mode: 'mock', baseUrl: 'mock://conf-r', customer: customerId, isActive: true, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    const odooConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-Odoo`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-r', customer: customerId, isActive: true, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    const jiraConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-Jira`, type: 'jira', mode: 'mock', baseUrl: 'mock://jira-r', customer: customerId, isActive: false, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    track.connections.push(String(confConn.id), String(odooConn.id), String(jiraConn.id))

    const acceptRes = await postV1ConvertAsync(
      new Request('http://localhost/api/v1/convert/async', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fullKeyPlain}`, 'Content-Type': 'application/json', 'Idempotency-Key': `${marker}-retry` },
        body: JSON.stringify({
          customerCode,
          versionLabel: `${marker}-Retry-V1`,
          rows: [{ rowNo: 1, refdes: 'C1', manufacturerPN: materialPN, description: '100nF 0603', qty: 1 }],
        }),
      }),
    )
    expect(acceptRes.status).toBe(202)
    const { data: accepted } = (await acceptRes.json()) as { data: { jobId: string } }
    track.jobs.push(accepted.jobId)

    const outbox = await getDbPool().query<{ job_id: string; payload_data: BomImportJobData }>(
      `SELECT job_id, payload_data FROM job_outbox WHERE job_name = 'bom-import' AND payload_data->>'importJobId' = $1 LIMIT 1`,
      [accepted.jobId],
    )
    const importRes = await processBomImport({
      data: outbox.rows[0].payload_data,
      attemptsMade: 0,
      opts: { attempts: 3 },
      id: outbox.rows[0].job_id,
    } as unknown as Job<BomImportJobData>)
    track.bomFiles.push(importRes.bomFileId)

    // 先人为跑出一份 1 成功（Confluence）+ 2 失败（Odoo 开启人停用，Jira 连接停用）的自动联动结果
    const first = await runAutoSyncForBom(payload, {
      bomFileId: importRes.bomFileId,
      importJobId: accepted.jobId,
      customerId,
      triggeredBy: adminUserId,
      targets: [
        { connectionId: String(confConn.id), source: 'push_back', actorId: adminUserId },
        { connectionId: String(odooConn.id), source: 'push_back', actorId: inactiveUserId },
        { connectionId: String(jiraConn.id), source: 'push_back', actorId: adminUserId },
      ],
    })
    expect(first.summary?.status).toBe('partial')
    expect(first.summary?.succeeded).toBe(1)
    expect(first.summary?.failed).toBe(2)

    const callRetry = (key: string, body: Record<string, unknown>) =>
      postV1RetryAutoSync(
        new Request(`http://localhost/api/v1/jobs/${accepted.jobId}/retry-auto-sync`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: accepted.jobId }) },
      )

    // 1. 缺少 deliveries:write 作用域 → 403
    const forbidden = await callRetry(writeOnlyKeyPlain, {})
    expect(forbidden.status).toBe(403)

    // 2. 指定只重试已成功的 Confluence → 422（没有需要重试的失败记录）
    const wrongSubset = await callRetry(fullKeyPlain, { connectionIds: [String(confConn.id)] })
    expect(wrongSubset.status).toBe(422)

    // 3. 只重试失败的 Odoo（以当前有效管理员身份执行）→ 成功，Confluence 保留、Jira 仍失败
    const retryOdoo = await callRetry(fullKeyPlain, { connectionIds: [String(odooConn.id)] })
    expect(retryOdoo.status).toBe(200)
    const retryOdooBody = (await retryOdoo.json()) as { data: { retriedCount: number; summary: { status: string; succeeded: number; failed: number } } }
    expect(retryOdooBody.data.retriedCount).toBe(1)
    expect(retryOdooBody.data.summary.status).toBe('partial')
    expect(retryOdooBody.data.summary.succeeded).toBe(2)
    expect(retryOdooBody.data.summary.failed).toBe(1)

    // 4. 修复 Jira 连接（重新启用），不传 connectionIds 重试全部剩余失败项 → 3/3 全部完成
    await payload.update({
      collection: 'integration-connections',
      id: jiraConn.id,
      data: { isActive: true },
      user: adminActor,
      overrideAccess: false,
    })
    const retryRest = await callRetry(fullKeyPlain, {})
    expect(retryRest.status).toBe(200)
    const retryRestBody = (await retryRest.json()) as { data: { retriedCount: number; summary: { status: string; succeeded: number; failed: number } } }
    expect(retryRestBody.data.retriedCount).toBe(1)
    expect(retryRestBody.data.summary.status).toBe('completed')
    expect(retryRestBody.data.summary.succeeded).toBe(3)
    expect(retryRestBody.data.summary.failed).toBe(0)

    // 5. GET /api/v1/jobs/{id} 反映最终 completed，且写入审计 retry_external_auto_sync
    const jobRes = await getV1Job(
      new Request(`http://localhost/api/v1/jobs/${accepted.jobId}`, { headers: { Authorization: `Bearer ${fullKeyPlain}` } }),
      { params: Promise.resolve({ id: accepted.jobId }) },
    )
    const jobJson = (await jobRes.json()) as { data: { autoSync: { status: string; succeeded: number } } }
    expect(jobJson.data.autoSync.status).toBe('completed')
    expect(jobJson.data.autoSync.succeeded).toBe(3)

    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'retry_external_auto_sync' } }, { targetId: { equals: importRes.bomFileId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(2)

    // 6. 全部成功后再次调用重试 → 422
    const nothingLeft = await callRetry(fullKeyPlain, {})
    expect(nothingLeft.status).toBe(422)
  }, 120_000)

  it('Webhook 超时待发自愈与批量重放失败投递 + 集成运维可观测指标', async () => {
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: `${marker}-resilience-hook`,
        url: 'mock://local/resilience-hook',
        signingSecret: 'wh-secret-resilience',
        events: ['integration.sync.completed'],
        customer: customerId,
        isActive: true,
        maxRetries: 1,
        timeoutMs: 3000,
      },
      overrideAccess: true,
    })
    const webhookId = String(hook.id)
    track.webhooks.push(webhookId)

    // 造一条 5 分钟前的超时 pending 投递 + 一条刚创建的 fresh pending 投递
    const stalePending = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: webhookId,
        event: 'integration.sync.completed',
        deliveryKey: `${marker}-stale-pending`,
        targetUrl: 'mock://local/resilience-hook',
        status: 'pending',
        attempts: 0,
        requestBody: { id: `${marker}-stale-pending`, event: 'integration.sync.completed', data: { test: true } },
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })
    const freshPending = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: webhookId,
        event: 'integration.sync.completed',
        deliveryKey: `${marker}-fresh-pending`,
        targetUrl: 'mock://local/resilience-hook',
        status: 'pending',
        attempts: 0,
        requestBody: { id: `${marker}-fresh-pending`, event: 'integration.sync.completed', data: { test: true } },
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })
    track.deliveries.push(String(stalePending.id), String(freshPending.id))

    await getDbPool().query(`UPDATE webhook_deliveries SET updated_at = now() - interval '5 minutes' WHERE id = $1`, [stalePending.id])

    // 1. 自愈只捞超时那条，不动刚创建的那条
    const recovered = await recoverStaleWebhookDeliveries(payload, { staleAfterMs: 120_000, limit: 20 })
    expect(recovered.scanned).toBeGreaterThanOrEqual(1)
    expect(recovered.delivered).toBeGreaterThanOrEqual(1)

    const staleAfter = await payload.findByID({ collection: 'webhook-deliveries', id: stalePending.id, depth: 0, overrideAccess: true })
    const freshAfter = await payload.findByID({ collection: 'webhook-deliveries', id: freshPending.id, depth: 0, overrideAccess: true })
    expect(staleAfter.status).toBe('delivered')
    expect(freshAfter.status).toBe('pending')

    // 2. 造两条失败投递，验证批量重放权限门禁与重放结果
    const failed1 = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: webhookId,
        event: 'integration.sync.completed',
        deliveryKey: `${marker}-failed-1`,
        targetUrl: 'mock://local/resilience-hook',
        status: 'failed',
        attempts: 2,
        errorMessage: '模拟上游 503',
        requestBody: { id: `${marker}-failed-1`, event: 'integration.sync.completed', data: { idx: 1 } },
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })
    const failed2 = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: webhookId,
        event: 'integration.sync.completed',
        deliveryKey: `${marker}-failed-2`,
        targetUrl: 'mock://local/resilience-hook',
        status: 'failed',
        attempts: 2,
        errorMessage: '模拟上游超时',
        requestBody: { id: `${marker}-failed-2`, event: 'integration.sync.completed', data: { idx: 2 } },
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })
    track.deliveries.push(String(failed1.id), String(failed2.id))

    // 普通用户无 roles.manage → 403
    await expect(
      replayFailedWebhookDeliveries(payload, { actor: plainUserActor as never, webhookId }),
    ).rejects.toMatchObject({ status: 403 })

    // 管理员按 webhookId 批量重放 → 2 条均变为 delivered 并写审计
    const replayed = await replayFailedWebhookDeliveries(payload, {
      actor: adminActor as never,
      webhookId,
      sinceHours: 24,
      includeStalePending: false,
    })
    expect(replayed.total).toBe(2)
    expect(replayed.succeeded).toBe(2)
    expect(replayed.failed).toBe(0)

    const f1After = await payload.findByID({ collection: 'webhook-deliveries', id: failed1.id, depth: 0, overrideAccess: true })
    const f2After = await payload.findByID({ collection: 'webhook-deliveries', id: failed2.id, depth: 0, overrideAccess: true })
    expect(f1After.status).toBe('delivered')
    expect(f2After.status).toBe('delivered')

    const replayAudits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'replay_failed_webhook_deliveries' } }, { targetId: { equals: webhookId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(replayAudits.totalDocs).toBe(1)

    // 3. 运维可观测指标聚合
    const metrics = await getIntegrationHealthMetrics(24)
    expect(metrics.windowHours).toBe(24)
    expect(metrics.conversions.total).toBeGreaterThanOrEqual(1)
    expect(metrics.autoSync.completedJobs).toBeGreaterThanOrEqual(1)
    expect(metrics.externalLinks.autoCount).toBeGreaterThanOrEqual(3)
    expect(metrics.webhooks.delivered).toBeGreaterThanOrEqual(3)
    expect(metrics.webhooks.successRate).toBeGreaterThan(0)
    expect(metrics.apiKeys.active).toBeGreaterThanOrEqual(2)
  }, 60_000)
})
